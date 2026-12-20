use super::super::protocol::{WorkerOp, WorkerPidsEvent, WorkerRequest, WorkerResponse};
use super::super::state::RenderServiceConfig;
use super::super::toc_converge::compute_printed_heading_pages_with_origin;
use super::super::transport::{BoxFuture, ShutdownHandler, WorkerSession, WorkerSpawner};
use super::super::*;
use super::helpers::{word_prober, FakeProber};
use crate::docx_compiler::{block_bookmark_name, collect_toc_heading_estimates, NativeTocOrigin};
use crate::models::{
    DocBlock, DocDocument, DotxMetadata, DotxRoleMap, StyleProfile, TemplateSlotFlowMode, TextRun,
};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{
    compute_shell_hash, extract_and_sanitize_dotx_bytes, save_dotx_template,
    write_sanitized_dotx_bytes, SlotExtractionRequest, ONEDOC_META_VERSION,
};
use crate::test_support::TempTestDir;
use lopdf::dictionary;
use lopdf::{Document as PdfDocument, Object, StringFormat};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn run(text: &str) -> Vec<TextRun> {
    vec![TextRun {
        field_ref: None,
        math: None,
        text: text.to_string(),
        bold: None,
        italic: None,
        underline: None,
        superscript: None,
        typography: None,
        code: None,
        color: None,
    }]
}

fn toc_doc(headings: &[(&str, &str, u8)]) -> DocDocument {
    let mut blocks = vec![DocBlock::Toc {
        id: "toc-1".to_string(),
        title: Some("目录".to_string()),
        max_level: Some(3),
    }];
    for (id, title, level) in headings {
        blocks.push(DocBlock::Heading {
            id: (*id).to_string(),
            level: *level,
            text: (*title).to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        });
        blocks.push(DocBlock::Paragraph {
            artwork: None,
            id: format!("p-{id}"),
            layout_ref: None,
            runs: run("正文内容段落"),
            align: None,
            indent: None,
        });
    }
    DocDocument {
        id: "doc-toc-test".to_string(),
        title: "TOC 测试文档".to_string(),
        style_profile_id: "modern_report".to_string(),
        blocks,
        fields: None,
        updated_at: "2026-04-01T00:00:00Z".to_string(),
    }
}

fn make_section_break(id: &str, page_number_start: Option<u32>) -> DocBlock {
    DocBlock::SectionBreak {
        id: id.to_string(),
        break_type: Some("nextPage".to_string()),
        orientation: None,
        page_number_style: None,
        page_number_start,
        different_first_page: None,
        header_text: None,
        footer_text: None,
        label: None,
    }
}

fn build_pdf_with_outlines(total_pages: usize, outlines: &[(&str, usize)]) -> Vec<u8> {
    let mut doc = PdfDocument::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut page_ids = Vec::with_capacity(total_pages.max(1));
    for _ in 0..total_pages.max(1) {
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        page_ids.push(page_id);
    }
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Count" => page_ids.len() as i64,
            "Kids" => page_ids.iter().map(|&id| Object::Reference(id)).collect::<Vec<_>>(),
        }),
    );

    let outlines_root_id = doc.new_object_id();
    let mut item_ids = Vec::with_capacity(outlines.len());
    for _ in outlines {
        item_ids.push(doc.new_object_id());
    }
    for (idx, &(title, page_1based)) in outlines.iter().enumerate() {
        let page_idx = page_1based.saturating_sub(1).min(page_ids.len() - 1);
        let mut dict = dictionary! {
            "Title" => Object::String(title.as_bytes().to_vec(), StringFormat::Literal),
            "Parent" => outlines_root_id,
            "Dest" => vec![
                Object::Reference(page_ids[page_idx]),
                Object::Name(b"XYZ".to_vec()),
                Object::Integer(0),
                Object::Integer(800),
                Object::Null,
            ],
        };
        if idx + 1 < item_ids.len() {
            dict.set("Next", item_ids[idx + 1]);
        }
        if idx > 0 {
            dict.set("Prev", item_ids[idx - 1]);
        }
        doc.objects.insert(item_ids[idx], Object::Dictionary(dict));
    }

    let mut outlines_dict = dictionary! {
        "Type" => "Outlines",
        "Count" => item_ids.len() as i64,
    };
    if let (Some(&first), Some(&last)) = (item_ids.first(), item_ids.last()) {
        outlines_dict.set("First", first);
        outlines_dict.set("Last", last);
    }
    doc.objects
        .insert(outlines_root_id, Object::Dictionary(outlines_dict));

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
        "Outlines" => outlines_root_id,
    });
    doc.trailer.set("Root", catalog_id);

    let mut out = Vec::new();
    doc.save_to(&mut out).expect("save scripted pdf");
    out
}

#[derive(Clone)]
struct RoundPdfScript {
    total_pages: usize,
    outlines: Vec<(String, usize)>,
}

struct CapturedRoundInput {
    document_xml: String,
    fields: Option<RenderFieldsMode>,
    markup: Option<RenderMarkupMode>,
}

struct TocScriptedSpawner {
    scripts: Mutex<Vec<RoundPdfScript>>,
    call_count: AtomicUsize,
    captured: Mutex<Vec<CapturedRoundInput>>,
}

impl TocScriptedSpawner {
    fn new(scripts: Vec<RoundPdfScript>) -> Arc<Self> {
        Arc::new(Self {
            scripts: Mutex::new(scripts),
            call_count: AtomicUsize::new(0),
            captured: Mutex::new(Vec::new()),
        })
    }

    fn calls(&self) -> usize {
        self.call_count.load(Ordering::SeqCst)
    }

    fn captured_inputs(&self) -> Vec<CapturedRoundInput> {
        self.captured
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain(..)
            .collect()
    }
}

struct TocScriptedSession {
    spawner: Arc<TocScriptedSpawner>,
}

struct SharedTocSpawner(Arc<TocScriptedSpawner>);

impl WorkerSpawner for SharedTocSpawner {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
        Ok(Box::new(TocScriptedSession {
            spawner: self.0.clone(),
        }))
    }
}

impl WorkerSession for TocScriptedSession {
    fn worker_pid(&self) -> Option<u32> {
        None
    }

    fn shutdown_handler(&self) -> Option<ShutdownHandler> {
        None
    }

    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
        let spawner = self.spawner.clone();
        Box::pin(async move {
            let _ = on_pids;
            if matches!(req.op, WorkerOp::Shutdown) {
                return Ok(WorkerResponse {
                    layout: None,
                    environment_sha256: None,
                    id: req.id,
                    ok: true,
                    pages: None,
                    ms: 1,
                    engine: RenderEngineKind::Word,
                    engine_version: Some("16.0".to_string()),
                    word_pid: None,
                    error: None,
                });
            }

            let idx = spawner.call_count.fetch_add(1, Ordering::SeqCst);
            let docx_bytes = fs::read(req.docx_path.as_deref().expect("worker input docx_path"))
                .expect("read staged worker docx");
            let mut zip = ZipArchive::new(Cursor::new(&docx_bytes)).expect("valid staged docx zip");
            let mut doc_xml = String::new();
            zip.by_name("word/document.xml")
                .expect("document.xml inside staged docx")
                .read_to_string(&mut doc_xml)
                .expect("read document.xml");
            spawner
                .captured
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(CapturedRoundInput {
                    document_xml: doc_xml,
                    fields: req.fields,
                    markup: req.markup,
                });

            let script = {
                let scripts = spawner.scripts.lock().unwrap_or_else(|e| e.into_inner());
                scripts
                    .get(idx)
                    .cloned()
                    .unwrap_or_else(|| scripts.last().expect("at least 1 script").clone())
            };
            let pairs: Vec<(&str, usize)> = script
                .outlines
                .iter()
                .map(|(k, p)| (k.as_str(), *p))
                .collect();
            let pdf_bytes = build_pdf_with_outlines(script.total_pages, &pairs);
            let out_pdf = req.pdf_path.as_deref().expect("worker pdf_path");
            if let Some(parent) = Path::new(out_pdf).parent() {
                fs::create_dir_all(parent).expect("create staging parent");
            }
            fs::write(out_pdf, pdf_bytes).expect("write scripted pdf");

            Ok(WorkerResponse {
                layout: None,
                environment_sha256: None,
                id: req.id,
                ok: true,
                pages: Some(script.total_pages as u32),
                ms: 5,
                engine: RenderEngineKind::Word,
                engine_version: Some("16.0".to_string()),
                word_pid: None,
                error: None,
            })
        })
    }

    fn kill_session(&mut self, _tracked_office_pids: &[u32]) {}
}

fn assert_cache_dir_clean(cache_dir: &Path) {
    let tmp_dir = cache_dir.join("tmp");
    if tmp_dir.is_dir() {
        let tmp_entries: Vec<PathBuf> = fs::read_dir(&tmp_dir)
            .expect("read cache tmp dir")
            .filter_map(|e| e.ok().map(|x| x.path()))
            .collect();
        assert!(
            tmp_entries.is_empty(),
            "cache tmp/ must be empty after convergence, found: {tmp_entries:?}"
        );
    }
    if cache_dir.is_dir() {
        let leftover: Vec<String> = fs::read_dir(cache_dir)
            .expect("read cache dir")
            .filter_map(|e| {
                let p = e.ok()?.path();
                let name = p.file_name()?.to_string_lossy().to_string();
                if name.ends_with(".pdf") || name.ends_with(".meta.json") {
                    Some(name)
                } else {
                    None
                }
            })
            .collect();
        assert!(
            leftover.is_empty(),
            "one-shot export-toc artifacts must be removed from cache dir, found: {leftover:?}"
        );
    }
}

fn make_cover_template(
    templates_dir: &Path,
    template_id: &str,
    retained: &[&str],
    restart: bool,
) -> StyleProfile {
    let (body, request) = if retained.is_empty() {
        (
            r#"<w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>示例正文</w:t></w:r></w:p></w:sdtContent></w:sdt>"#,
            SlotExtractionRequest::AutoCompat,
        )
    } else {
        let first = 2 + retained.len();
        (
            "<w:p><w:r><w:t>Replace</w:t></w:r></w:p>",
            SlotExtractionRequest::user_range(first, first + 1),
        )
    };
    let doc_xml = format!(
        concat!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
            r#"<w:body>"#,
            r#"<w:p><w:r><w:t>独立封面标题</w:t></w:r></w:p>"#,
            r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>"#,
            "{}{}",
            r#"<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/>{}</w:sectPr>"#,
            r#"</w:body></w:document>"#
        ),
        retained.concat(),
        body,
        if restart {
            r#"<w:pgNumType w:start="1"/>"#
        } else {
            ""
        }
    );
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#;

    let mut cur = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("word/document.xml", opts).unwrap();
        zw.write_all(doc_xml.as_bytes()).unwrap();
        zw.start_file("word/styles.xml", opts).unwrap();
        zw.write_all(styles_xml).unwrap();
        zw.finish().unwrap();
    }
    let shell =
        extract_and_sanitize_dotx_bytes(&cur.into_inner(), request).expect("sanitize cover shell");
    if retained.is_empty() {
        assert_eq!(
            shell.slot_meta.prefix_flow,
            Some(TemplateSlotFlowMode::IndependentPage)
        );
    }
    let mut style = preset_modern_report();
    style.id = template_id.to_string();
    let meta = DotxMetadata {
        template_id: template_id.to_string(),
        shell_hash: compute_shell_hash(&shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: style.clone(),
        role_map: DotxRoleMap {
            body: Some("Normal".to_string()),
            ..Default::default()
        },
        fonts: vec!["宋体".to_string()],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: Some(shell.fields.clone()),
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let clean = write_sanitized_dotx_bytes(&shell, &meta).expect("write managed dotx");
    save_dotx_template(templates_dir, template_id, &clean).expect("save native dotx");
    style
}

#[test]
fn compute_printed_pages_handles_cover_offset_and_section_resets() {
    let doc = DocDocument {
        id: "doc-sections".to_string(),
        title: "分节页码".to_string(),
        style_profile_id: "modern_report".to_string(),
        fields: None,
        updated_at: "2026-04-01T00:00:00Z".to_string(),
        blocks: vec![
            make_section_break("sec0", None),
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: None,
                max_level: Some(3),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "第一章".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            make_section_break("sec1", None),
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 1,
                text: "第二章（延续页码）".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            make_section_break("sec2", Some(1)),
            DocBlock::Heading {
                id: "h3".to_string(),
                level: 1,
                text: "附录（重新从 1 编号）".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
        ],
    };

    // Physical page 1 is an IndependentPage cover; Section 0 starts on physical page 2 -> printed 1.
    let mut phys = BTreeMap::new();
    phys.insert(block_bookmark_name("sec0"), 2);
    phys.insert(block_bookmark_name("toc1"), 2);
    phys.insert(block_bookmark_name("h1"), 3);
    phys.insert(block_bookmark_name("sec1"), 5);
    phys.insert(block_bookmark_name("h2"), 5);
    phys.insert(block_bookmark_name("sec2"), 7);
    phys.insert(block_bookmark_name("h3"), 7);

    let printed =
        compute_printed_heading_pages_with_origin(&doc, &phys, Some(&NativeTocOrigin::Editable(1)));
    assert_eq!(printed.get("h1"), Some(&2)); // 3 - 1 = 2
    assert_eq!(printed.get("h2"), Some(&4)); // sec1 has page_number_start=None -> keeps -1 offset (5 - 1 = 4)
    assert_eq!(printed.get("h3"), Some(&1)); // sec2 resets page_number_start=Some(1) at phys 7 -> printed 1

    // Without cover offset (no IndependentPage and no w:start), physical == printed until sec2 resets.
    let no_cover = compute_printed_heading_pages(&doc, &phys);
    assert_eq!(no_cover.get("h1"), Some(&3));
    assert_eq!(no_cover.get("h2"), Some(&5));
    assert_eq!(no_cover.get("h3"), Some(&1));
}

#[tokio::test]
async fn converge_fast_exits_when_no_toc_or_no_engine_or_circuit_broken() {
    let style = preset_modern_report();
    let no_toc_doc = DocDocument {
        id: "doc-no-toc".to_string(),
        title: "无目录文档".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-04-01T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "无目录标题".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        }],
    };
    let toc_only = toc_doc(&[("h1", "第一章", 1)]);

    let tmp = TempTestDir::new("onedoc_toc_fast_exit");
    let cache_dir = tmp.path().join("cache");
    let spawner = TocScriptedSpawner::new(vec![]);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    assert!(mgr
        .converge_toc_hints_for_export(&no_toc_doc, &style, TocConvergenceSource::default())
        .await
        .is_none());
    assert_eq!(spawner.calls(), 0);
    mgr.stop_sync();

    let empty_mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        Arc::new(FakeProber { engines: vec![] }),
        None,
        RenderServiceConfig::default(),
    );
    assert!(empty_mgr
        .converge_toc_hints_for_export(&toc_only, &style, TocConvergenceSource::default())
        .await
        .is_none());
    assert_eq!(spawner.calls(), 0);
    empty_mgr.stop_sync();

    let (fail_spawner, fail_stats) =
        super::helpers::ScriptedSpawner::new(vec![super::helpers::Behavior::Fail(
            "boom".to_string(),
        )]);
    let broken_mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(super::helpers::SharedScriptedSpawner(fail_spawner)),
        word_prober(),
        None,
        RenderServiceConfig {
            max_consecutive_failures: 1,
        },
    );
    let _ = broken_mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "trip-breaker".to_string(),
            request_id: Some(1),
            docx_path: None,
            doc: Some(no_toc_doc),
            style: Some(style.clone()),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: None,
        })
        .await;
    let calls_before = fail_stats.spawn_count.load(Ordering::SeqCst);
    assert!(broken_mgr
        .converge_toc_hints_for_export(&toc_only, &style, TocConvergenceSource::default())
        .await
        .is_none());
    assert_eq!(fail_stats.spawn_count.load(Ordering::SeqCst), calls_before);
    broken_mgr.stop_sync();
}

#[tokio::test]
async fn converge_exits_after_one_round_when_estimates_already_match() {
    let style = preset_modern_report();
    let doc = toc_doc(&[("h1", "引言", 1), ("h2", "方法", 2)]);
    let est = collect_toc_heading_estimates(&doc, &style);
    assert_eq!(est.get("h1"), Some(&1));
    assert_eq!(est.get("h2"), Some(&1));

    let tmp = TempTestDir::new("onedoc_toc_1round");
    let cache_dir = tmp.path().join("cache");
    let spawner = TocScriptedSpawner::new(vec![RoundPdfScript {
        total_pages: 1,
        outlines: vec![
            (block_bookmark_name("h1"), 1),
            (block_bookmark_name("h2"), 1),
        ],
    }]);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let hints = mgr
        .converge_toc_hints_for_export(&doc, &style, TocConvergenceSource::default())
        .await
        .expect("1-round converged hints");

    assert_eq!(spawner.calls(), 1);
    assert!(hints.converged);
    assert_eq!(hints.total_pages, Some(1));
    assert_eq!(hints.heading_pages.get("h1"), Some(&1));
    assert_eq!(hints.heading_pages.get("h2"), Some(&1));

    let inputs = spawner.captured_inputs();
    assert_eq!(inputs.len(), 1);
    assert_eq!(inputs[0].markup, Some(RenderMarkupMode::Final));
    assert_eq!(inputs[0].fields, Some(RenderFieldsMode::None));
    assert!(inputs[0].document_xml.contains(&block_bookmark_name("h1")));
    mgr.stop_sync();
    assert_cache_dir_clean(&cache_dir);
}

#[tokio::test]
async fn converge_runs_two_rounds_when_r1_shifts_then_stabilizes() {
    let style = preset_modern_report();
    let doc = toc_doc(&[("h1", "绪论", 1), ("h2", "实验设计", 2)]);

    let tmp = TempTestDir::new("onedoc_toc_2round_ok");
    let cache_dir = tmp.path().join("cache");
    let spawner = TocScriptedSpawner::new(vec![
        RoundPdfScript {
            total_pages: 5,
            outlines: vec![
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 5),
            ],
        },
        RoundPdfScript {
            total_pages: 5,
            outlines: vec![
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 5),
            ],
        },
    ]);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let hints = mgr
        .converge_toc_hints_for_export(&doc, &style, TocConvergenceSource::default())
        .await
        .expect("2-round converged hints");

    assert_eq!(spawner.calls(), 2);
    assert!(hints.converged);
    assert_eq!(hints.total_pages, Some(5));
    assert_eq!(hints.heading_pages.get("h1"), Some(&2));
    assert_eq!(hints.heading_pages.get("h2"), Some(&5));

    let inputs = spawner.captured_inputs();
    assert_eq!(inputs.len(), 2);
    // Round 2 receives Round 1 page numbers (2 and 5) baked into its TOC runs.
    assert!(inputs[1].document_xml.contains(">2<"));
    assert!(inputs[1].document_xml.contains(">5<"));
    mgr.stop_sync();
    assert_cache_dir_clean(&cache_dir);
}

#[tokio::test]
async fn converge_returns_converged_false_when_r2_pages_still_oscillate() {
    let style = preset_modern_report();
    let doc = toc_doc(&[("h1", "总览", 1), ("h2", "结论", 2)]);

    let tmp = TempTestDir::new("onedoc_toc_oscillate");
    let cache_dir = tmp.path().join("cache");
    let spawner = TocScriptedSpawner::new(vec![
        RoundPdfScript {
            total_pages: 9,
            outlines: vec![
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 9),
            ],
        },
        RoundPdfScript {
            total_pages: 10,
            outlines: vec![
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 10),
            ],
        },
    ]);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let hints = mgr
        .converge_toc_hints_for_export(&doc, &style, TocConvergenceSource::default())
        .await
        .expect("oscillating 2-round hints");

    assert_eq!(spawner.calls(), 2);
    assert!(!hints.converged);
    assert_eq!(hints.total_pages, Some(10));
    assert_eq!(hints.heading_pages.get("h1"), Some(&2));
    assert_eq!(hints.heading_pages.get("h2"), Some(&10));
    mgr.stop_sync();
    assert_cache_dir_clean(&cache_dir);
}

#[tokio::test]
async fn converge_native_shell_independent_cover_maps_printed_pages() {
    let tmp = TempTestDir::new("onedoc_toc_native_cover");
    let tpl_dir = tmp.path().join("templates");
    let cache_dir = tmp.path().join("cache");
    fs::create_dir_all(&tpl_dir).unwrap();
    let style = make_cover_template(&tpl_dir, "cover_tpl", &[], false);

    let doc = toc_doc(&[("h1", "正文一", 1), ("h2", "正文二", 2)]);
    let spawner = TocScriptedSpawner::new(vec![
        RoundPdfScript {
            total_pages: 5,
            outlines: vec![
                (block_bookmark_name("toc-1"), 2),
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 4),
            ],
        },
        RoundPdfScript {
            total_pages: 5,
            outlines: vec![
                (block_bookmark_name("toc-1"), 2),
                (block_bookmark_name("h1"), 2),
                (block_bookmark_name("h2"), 4),
            ],
        },
    ]);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(spawner.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    mgr.set_templates_dir(tpl_dir);

    let hints = mgr
        .converge_toc_hints_for_export(
            &doc,
            &style,
            TocConvergenceSource {
                native_template_id: Some("cover_tpl"),
                ..TocConvergenceSource::default()
            },
        )
        .await
        .expect("native cover converged hints");

    assert!(hints.converged);
    assert_eq!(hints.heading_pages.get("h1"), Some(&1)); // physical 2 - cover 1 = printed 1
    assert_eq!(hints.heading_pages.get("h2"), Some(&3)); // physical 4 - cover 1 = printed 3
    mgr.stop_sync();
    assert_cache_dir_clean(&cache_dir);
}

#[path = "toc_origin_tests.rs"]
mod toc_origin_tests;
