use super::bookmarks_staging_tests::inspecting_renderer;
use super::helpers::{sample_doc, word_prober, Behavior, ScriptedSpawner, SharedScriptedSpawner};
use crate::models::{
    OpenStudioLibrarySessionRequest, RenderStudioDraftPdfRequest, StudioZoneSelection,
};
use crate::render_service::{RenderServiceManager, TemplateStudioSessionManager};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg;
use crate::test_support::TempTestDir;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn open_library(root: &Path) -> (TemplateStudioSessionManager, RenderStudioDraftPdfRequest) {
    let mut profile = preset_modern_report();
    profile.id = "tpl-studio-preview".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let bytes = template_pkg::build_builtin_dotx_from_parts(seed, "external_dotx", None).unwrap();
    let mut shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    shell.prefix_xml = "<w:p><w:r><w:t>Contract</w:t></w:r></w:p>".into();
    let bytes =
        template_pkg::write_sanitized_dotx_bytes(&shell, shell.existing_meta.as_ref().unwrap())
            .unwrap();
    template_pkg::save_dotx_template(root, &profile.id, &bytes).unwrap();
    let entry = template_pkg::read_dotx_entry_from_bytes(&bytes).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let opened = manager
        .open_library_session(
            root.into(),
            OpenStudioLibrarySessionRequest {
                template_id: profile.id.clone(),
                expected_revision: entry.template_revision.unwrap(),
                expected_shell_hash: entry.shell_hash,
            },
        )
        .unwrap();
    assert!(manager.session_dir_of(&opened.session_id).is_none());
    assert!(manager.get_source_bytes(&opened.session_id).is_err());

    let mut doc = sample_doc("studio-library", "body");
    doc.fields = Some([("client".into(), "Filed Client".into())].into());
    let request = RenderStudioDraftPdfRequest {
        session_id: opened.session_id,
        expected_field_revision: 0,
        revision: 1,
        effective_profile: profile,
        role_map: None,
        heading_numbering_mode: None,
        doc,
        zone_selection: None,
        engine: Some("word".into()),
        timeout_ms: Some(3_000),
    };
    (manager, request)
}

#[tokio::test]
async fn library_render_compiles_only_the_current_projection_and_never_writes_the_template() {
    let dir = TempTestDir::new("studio-library-render");
    let (manager, mut request) = open_library(dir.path());
    let path = dir.path().join("tpl-studio-preview.dotx");
    let bytes = std::fs::read(&path).unwrap();
    let (renderer, inputs) = inspecting_renderer(dir.path().join("render-cache"));
    manager
        .with_fields(&request.session_id, 0, |fields| {
            let mut shell = fields.original(None)?;
            shell.prefix_xml = shell.prefix_xml.replace("Contract", "{{client}}");
            manager.publish_fields(fields, None, Some(shell), true)
        })
        .unwrap();
    assert!(manager
        .render_draft_pdf(&renderer, request.clone())
        .await
        .unwrap_err()
        .contains("FIELD_REVISION_CONFLICT"));
    request.expected_field_revision = 1;
    request.zone_selection = Some(StudioZoneSelection::StyleOnly);
    assert!(manager
        .render_draft_pdf(&renderer, request.clone())
        .await
        .is_err());
    assert!(inputs().is_empty());
    request.zone_selection = None;
    let result = manager
        .render_draft_pdf(&renderer, request.clone())
        .await
        .unwrap();
    assert!(result.ok);
    assert_eq!(result.field_revision, 1);
    assert!(inputs()[0].contains("DOCPROPERTY client"));
    assert!(inputs()[0].contains("Filed Client"));
    assert!(!inputs()[0].contains("Contract"));
    manager
        .with_fields(&request.session_id, 1, |fields| {
            manager.publish_fields(fields, None, None, false)
        })
        .unwrap();
    request.expected_field_revision = 2;
    request.revision = 2;
    let result = manager
        .render_draft_pdf(&renderer, request.clone())
        .await
        .unwrap();
    assert!(result.ok);
    assert!(inputs()[1].contains("Contract"));
    assert!(!inputs()[1].contains("DOCPROPERTY client"));
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    std::fs::write(&path, b"changed outside").unwrap();
    request.revision = 3;
    assert!(manager
        .render_draft_pdf(&renderer, request)
        .await
        .unwrap_err()
        .contains("TEMPLATE_CAS_CONFLICT"));
    assert_eq!(inputs().len(), 2);
    manager.stop_sync();
    assert_eq!(std::fs::read(&path).unwrap(), b"changed outside");
}

#[tokio::test]
async fn edit_during_library_render_supersedes_the_in_flight_pdf() {
    let dir = TempTestDir::new("studio-library-pending");
    let (manager, request) = open_library(dir.path());
    let (spawner, stats) = ScriptedSpawner::new(vec![Behavior::Success {
        delay_ms: 250,
        pages: 1,
        office_pids: vec![],
    }]);
    let renderer = RenderServiceManager::with_deps(
        Some((dir.path().join("render-cache"), 4 * 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        Default::default(),
    );
    let worker = manager.clone();
    let sid = request.session_id.clone();
    let job =
        tokio::spawn(async move { worker.render_draft_pdf(&renderer, request).await.unwrap() });
    tokio::time::timeout(Duration::from_secs(3), async {
        while stats.executed_requests.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    manager
        .with_fields(&sid, 0, |fields| {
            manager.publish_fields(fields, None, None, false)
        })
        .unwrap();
    let result = job.await.unwrap();
    assert_eq!(result.superseded, Some(true));
    assert!(!result.ok);
    assert!(result.pdf_path.is_none());
}
