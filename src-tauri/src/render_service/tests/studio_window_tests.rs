use super::*;
use crate::models::{StudioPageWindow, StudioPageWindowRequest, StudioWordLayout};
use std::path::PathBuf;
use std::sync::atomic::Ordering;

fn window(start_page: u32, count: u32, map: bool) -> StudioPageWindowRequest {
    StudioPageWindowRequest {
        start_page,
        count,
        map,
        refresh: None,
    }
}

fn pages() -> Behavior {
    Behavior::Success {
        delay_ms: 0,
        pages: 75,
        office_pids: vec![91_123],
    }
}

fn input(f: &Fixture, n: usize) -> PathBuf {
    let log = f.stats.executed_requests.lock().unwrap();
    PathBuf::from(log[n].docx_path.as_ref().unwrap())
}

#[tokio::test]
async fn retired_generation_cannot_enqueue_after_close_or_displace_same_revision_replacement() {
    use crate::render_service::{studio_window::WindowJob, transport::RenderSourceInput};
    use std::sync::OnceLock;
    use uuid::Uuid;

    let f = setup(vec![pages()], false).await;
    let key = format!("studio-pages:{}", f.request.session_id);
    // Model the interval between the final session check and locking the queue.
    let old = Arc::new(Uuid::new_v4());
    let ticket = Arc::downgrade(&old);
    let late = |probe: bool| {
        let bytes = minimal_docx_bytes("late");
        let output = Arc::new(OnceLock::new());
        let source = if probe {
            RenderSourceInput::PrebuiltDocxBytes {
                bytes,
                writing_pages: Some(output),
                page_ticket: Some(ticket.clone()),
            }
        } else {
            RenderSourceInput::StudioPages {
                bytes,
                output,
                page_ticket: ticket.clone(),
                map_pages: None,
                window: Some(WindowJob {
                    scope: Uuid::new_v4(),
                    request: window(1, 1, false),
                }),
            }
        };
        f.render.enqueue_render_job(
            key.clone(),
            Some(f.request.revision),
            source,
            Some(RenderEngineKind::Word),
            RenderMarkupMode::Final,
            RenderFieldsMode::None,
            5000,
        )
    };
    let suspended = late(false);
    drop(old);
    assert_eq!(suspended.await.unwrap().cancelled, Some(true));
    assert!(f.stats.executed_requests.lock().unwrap().is_empty());

    let mut current = f.request.clone();
    current.window = Some(window(5, 1, false));
    f.studio.render_pages(&f.render, current).await.unwrap();
    let file = input(&f, 0);
    for probe in [true, false] {
        assert_eq!(late(probe).await.unwrap().cancelled, Some(true));
        assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 1);
        assert!(file.exists());
    }
    f.studio
        .close_session(&f.render, &f.request.session_id)
        .unwrap();
    assert_eq!(late(false).await.unwrap().cancelled, Some(true));
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn window_keeps_a_single_pinned_input_across_paint_map_and_navigation() {
    let f = setup((0..5).map(|_| pages()).collect(), false).await;
    let mut r = f.request.clone();
    r.window = Some(window(37, 1, false));
    let paint = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    let file = input(&f, 0);
    assert_eq!(sha256_hex(&fs::read(&file).unwrap()), paint.input_sha256);
    assert!(paint.layout.is_none());
    assert_eq!(
        paint.window,
        Some(StudioPageWindow {
            start_page: 37,
            page_count: 75
        })
    );
    r.revision += 1;
    r.window = Some(window(37, 1, true));
    let mapped = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_ne!(paint.generation, mapped.generation);
    assert_eq!(file, input(&f, 1));
    assert_eq!(paint.pdf_sha256, mapped.pdf_sha256);
    assert_eq!(mapped.layout.unwrap().pages[0].page_number, 37);
    r.window = Some(window(73, 5, true));
    let end = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    let layout = end.layout.unwrap();
    assert_eq!(layout.page_count, 75);
    assert_eq!(
        layout
            .pages
            .iter()
            .map(|p| p.page_number)
            .collect::<Vec<_>>(),
        [73, 74, 75]
    );
    assert_eq!(file, input(&f, 2));
    r.window = Some(window(78, 1, false));
    let last = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_eq!(last.window.unwrap().start_page, 75);
    assert_eq!(file, input(&f, 3));

    r.window.as_mut().unwrap().refresh = Some(true);
    let fresh = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_eq!(fresh.input_sha256, paint.input_sha256);
    let next = input(&f, 4);
    assert_ne!(next, file);
    assert!(!file.exists());
    assert!(next.exists());
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 5);
    assert_eq!(f.stats.spawn_count.load(Ordering::SeqCst), 1);
    f.stats
        .graceful_shutdown_succeeds
        .store(true, Ordering::SeqCst);
    assert!(f.studio.close_session(&f.render, &r.session_id).unwrap());
    tokio::time::timeout(Duration::from_secs(3), async {
        while next.exists() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(f.stats.graceful_shutdown_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn rejects_lost_or_inconsistent_window_evidence() {
    let p = window(4, 3, false);
    let layout = StudioWordLayout {
        page_count: 5,
        pages: vec![],
    };
    let pdf = build_pdf_with_outlines(2, &[]);
    assert!(p.verify(Some(&layout), &pdf).is_ok());
    assert!(p.verify(None, &pdf).is_err());
    assert!(p
        .verify(Some(&layout), &build_pdf_with_outlines(3, &[]))
        .is_err());
    assert!(p
        .verify(Some(&layout), &minimal_pdf_bytes("broken"))
        .is_err());
    assert!(p.range(0).is_err());
    assert!(p.range(u32::MAX).is_err());
}

#[tokio::test]
async fn same_length_window_from_another_print_cannot_supply_the_mapping() {
    let f = setup(vec![pages()], false).await;
    let stats = f.stats.clone();
    *f.stats.before_reply.lock().unwrap() = Some(Box::new(move || {
        let request = stats.executed_requests.lock().unwrap();
        let path = request[0].pdf_path.as_ref().unwrap();
        fs::write(path, build_pdf_with_outlines(1, &[("Other", 1)])).unwrap();
    }));
    let mut r = f.request.clone();
    r.window = Some(window(38, 1, true));
    let error = f.studio.render_pages(&f.render, r).await.unwrap_err();
    assert!(error.contains("当前映射"), "{error}");
}

#[tokio::test]
async fn a_window_never_grants_authority_to_an_explicit_projection_or_proof() {
    let f = setup(vec![], false).await;
    let mut r = f.request.clone();
    for (start, count) in [(0, 1), (u32::MAX, 1), (1, 0), (1, 6)] {
        r.window = Some(window(start, count, true));
        assert!(f.studio.render_pages(&f.render, r.clone()).await.is_err());
    }
    r.window = Some(window(1, 1, true));
    r.map_pages = Some(vec![1]);
    assert!(f.studio.render_pages(&f.render, r.clone()).await.is_err());
    r.map_pages = None;
    for mode in [StudioPageMode::Starting, StudioPageMode::Complete] {
        let mut proof = direct(r.clone());
        proof.mode = mode;
        assert!(f.studio.render_pages(&f.render, proof).await.is_err());
    }
    r.document_id = "external".into();
    r.mode = StudioPageMode::Authoring;
    r.draft = Some(Box::new(StudioPageDraft {
        doc: sample_doc("external", "sample"),
        effective_profile: preset_modern_report(),
        role_map: None,
        heading_numbering_mode: None,
        zone_selection: Some(StudioZoneSelection::StyleOnly),
    }));
    assert!(f.studio.render_pages(&f.render, r).await.is_err());
    assert!(f.stats.executed_requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn direct_authoring_reuses_only_an_exact_draft_then_retires_old_evidence() {
    let f = setup(vec![], false).await;
    let mut r = direct(f.request.clone());
    r.window = Some(window(1, 1, false));
    let paint = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert!(paint.direct_content.is_some());
    r.revision += 1;
    r.window = Some(window(1, 1, true));
    let mapped = f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_eq!(paint.direct_content, mapped.direct_content);
    assert_eq!(input(&f, 0), input(&f, 1));
    r.direct_draft.as_mut().unwrap().heading_numbering_mode = None;
    f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_ne!(input(&f, 1), input(&f, 2));
    assert!(!input(&f, 1).exists());
    let key = format!("studio-pages:{}", r.session_id);
    f.studio
        .cancel_render(&f.render, &key, Some(r.revision - 1))
        .unwrap();
    f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_eq!(input(&f, 2), input(&f, 3));
    f.studio
        .cancel_render(&f.render, &key, Some(r.revision))
        .unwrap();
    r.revision += 1;
    f.studio.render_pages(&f.render, r.clone()).await.unwrap();
    assert_ne!(input(&f, 3), input(&f, 4));
    r.window = None;
    let full = f.studio.render_pages(&f.render, r).await.unwrap();
    assert!(full.window.is_none());
    assert!(!input(&f, 4).exists());
    assert!(!input(&f, 5).exists());
}

#[tokio::test]
async fn close_while_measuring_a_window_drops_the_staged_input_and_late_result() {
    let f = setup(
        vec![Behavior::Success {
            delay_ms: 3000,
            pages: 5,
            office_pids: vec![91_331],
        }],
        false,
    )
    .await;
    let mut r = f.request.clone();
    r.window = Some(window(2, 2, true));
    let (studio, render) = (f.studio.clone(), f.render.clone());
    let pending = tokio::spawn(async move { studio.render_pages(&render, r).await });
    tokio::time::timeout(Duration::from_secs(3), async {
        while f.stats.executed_requests.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    f.studio
        .close_session(&f.render, &f.request.session_id)
        .unwrap();
    assert!(pending.await.unwrap().unwrap_err().contains("STALE"));
    tokio::time::timeout(Duration::from_secs(3), async {
        while input(&f, 0).exists() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 1);
}
