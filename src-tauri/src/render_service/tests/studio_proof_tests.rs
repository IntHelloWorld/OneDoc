use super::*;

#[tokio::test]
async fn direct_proofs_retire_edit_authority_even_when_the_print_is_identical() {
    let f = setup(vec![], false).await;
    let mut request = direct(f.request);
    let first = f
        .studio
        .render_pages(&f.render, request.clone())
        .await
        .unwrap();
    let content = first.direct_content.unwrap();
    let target = serde_json::from_value(serde_json::json!({"sessionId":request.session_id,"target":{
        "kind":"direct","index":0,"id":content.blocks[0].id(),"childIdx":0,
        "baseHash":content.base_hash,"inputSha256":first.input_sha256,"draft":request.direct_draft
    }})).unwrap();
    let inspect = || {
        f.studio
            .inspect_direct_format(&target, |bytes, normalized| {
                Ok(crate::template_pkg::inspect_source_location(bytes, normalized)?.report)
            })
    };
    inspect().unwrap();
    let mut generations = vec![first.generation];
    for mode in [StudioPageMode::Complete, StudioPageMode::Starting] {
        request.mode = mode;
        request.map_pages = Some(vec![1]);
        assert!(f
            .studio
            .render_pages(&f.render, request.clone())
            .await
            .is_err());
        if mode == StudioPageMode::Complete {
            inspect().unwrap();
        }
        request.map_pages = None;
        let proof = f
            .studio
            .render_pages(&f.render, request.clone())
            .await
            .unwrap();
        assert_eq!(proof.mode, mode);
        assert_eq!(proof.document_id, request.document_id);
        assert!(!generations.contains(&proof.generation));
        generations.push(proof.generation.clone());
        if mode == StudioPageMode::Complete {
            assert_eq!(proof.input_sha256, first.input_sha256);
        }
        assert!(inspect().unwrap_err().contains("STALE"));
        let wire = serde_json::to_value(proof).unwrap();
        for key in ["directContent", "layout"] {
            assert!(wire.get(key).is_none());
        }
    }
    request.mode = StudioPageMode::Authoring;
    let restored = f.studio.render_pages(&f.render, request).await.unwrap();
    assert_eq!(restored.direct_content, Some(content));
    inspect().unwrap();
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 4);
}

#[tokio::test]
async fn direct_proof_cancellation_retires_only_the_requested_revision() {
    let f = setup(
        vec![Behavior::Success {
            delay_ms: 2000,
            pages: 1,
            office_pids: vec![932],
        }],
        false,
    )
    .await;
    let mut request = direct(f.request);
    request.mode = StudioPageMode::Starting;
    let key = format!("studio-pages:{}", request.session_id);
    let render = f.render.clone();
    let studio = f.studio.clone();
    let pending = request.clone();
    let job = tokio::spawn(async move { studio.render_pages(&render, pending).await });
    tokio::time::timeout(Duration::from_secs(5), async {
        while f.stats.executed_requests.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    assert!(
        !f.studio
            .cancel_render(&f.render, &key, Some(request.revision - 1))
            .unwrap()
            .cancelled_active
    );
    assert!(
        f.studio
            .cancel_render(&f.render, &key, Some(request.revision))
            .unwrap()
            .cancelled_active
    );
    assert!(job.await.unwrap().unwrap_err().contains("STALE"));
    request.revision -= 1;
    assert!(f
        .studio
        .render_pages(&f.render, request.clone())
        .await
        .unwrap_err()
        .contains("STALE"));
    request.revision += 2;
    request.mode = StudioPageMode::Complete;
    assert_eq!(
        f.studio
            .render_pages(&f.render, request)
            .await
            .unwrap()
            .mode,
        StudioPageMode::Complete
    );
}
