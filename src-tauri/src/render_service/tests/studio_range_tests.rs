//! Exercise the real Studio renderer ticket, native review and package codecs
//! with a scripted Word process. No test-only review authority is issued.
use super::*;
use crate::models::{StudioDirectChanges, StudioPagination};
use crate::template_pkg::{self, authoring};
use serde_json::{json, Value};

async fn library() -> (Fixture, RenderStudioPagesRequest) {
    let f = setup(vec![], false).await;
    let mut profile = preset_modern_report();
    profile.id = "tpl-directions".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, None).unwrap();
    let para = |id: &str, text: &str| json!({"type":"paragraph","id":id,"runs":[{"text":text}]});
    let blocks = serde_json::from_value(json!([
        para("before", "Narrative"),
        para("blank1", ""),
        para("blank2", ""),
        para("directions", "1. Complete all entries."),
        para("first", "First"),
        para("last", "Last"),
    ]))
    .unwrap();
    let bytes = authoring::encode_master(&shell, blocks, None, None, vec![]).unwrap();
    let entry = authoring::open(&bytes).unwrap().entry;
    fs::write(f.tmp.path().join(format!("{}.dotx", entry.id)), bytes).unwrap();
    let info = f
        .studio
        .open_library_session(
            f.tmp.path().into(),
            OpenStudioLibrarySessionRequest {
                template_id: entry.id,
                expected_revision: entry.template_revision.unwrap(),
                expected_shell_hash: entry.shell_hash,
            },
        )
        .unwrap();
    let mut req = direct(RenderStudioPagesRequest {
        session_id: info.session_id,
        ..f.request.clone()
    });
    req.direct_draft.as_mut().unwrap().effective_profile = entry.profile;
    (f, req)
}

fn request(req: &RenderStudioPagesRequest, page: &StudioPagination, action: Value) -> Value {
    json!({
        "sessionId":req.session_id,"revision":page.revision, "generation":page.generation,
        "inputSha256":page.input_sha256, "directDraft":req.direct_draft, "action":action
    })
}

fn send(f: &Fixture, request: Value) -> Result<Value, String> {
    let wire = serde_json::from_value(request).map_err(|e| e.to_string())?;
    f.studio
        .review_studio_range(wire)
        .map(|result| serde_json::to_value(result).unwrap())
}

fn approve(f: &Fixture, mut request: Value) -> Value {
    let review = send(f, request.clone()).unwrap();
    assert_eq!(review["type"], "review");
    request["action"] =
        json!({"type":"confirm","reviewId":review["reviewId"],"impact":review["impact"]});
    request
}

fn replay(req: &mut RenderStudioPagesRequest, page: &StudioPagination, op: Value) {
    let draft = req.direct_draft.as_mut().unwrap();
    let changes = draft.changes.get_or_insert_with(|| StudioDirectChanges {
        source_range: None,
        source_region_count: None,
        base_hash: page.direct_content.as_ref().unwrap().base_hash.clone(),
        operations: Vec::new(),
    });
    changes.operations.push(serde_json::from_value(op).unwrap());
    req.revision += 1;
}

fn apply(
    f: &Fixture,
    req: &mut RenderStudioPagesRequest,
    page: &StudioPagination,
    action: Value,
    single: bool,
) {
    let confirm = approve(f, request(req, page, action));
    let impact = &confirm["action"]["impact"];
    assert_eq!(impact["singleWritableSpan"], single);
    assert_eq!(impact["revision"]["generation"], req.revision);
    assert!(!impact["moves"].as_array().unwrap().is_empty());
    let result = send(f, confirm.clone()).unwrap();
    assert_eq!(result["type"], "confirmed");
    assert!(send(f, confirm).unwrap_err().contains("STUDIO_PAGE_STALE"));
    replay(
        req,
        page,
        json!({"type":"applyRange","receipt":result["receipt"]}),
    );
}

fn fix() -> Value {
    json!({"type":"fix","ids":["directions"]})
}

#[tokio::test]
async fn word_source_receipts_allow_save_as_but_never_transfer_between_sessions() {
    let f = setup(vec![], false).await;
    let mut req = direct(f.request.clone());
    let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let id = page.direct_content.as_ref().unwrap().blocks[0].id();
    for (i, side) in ["after", "before"].iter().enumerate() {
        replay(
            &mut req,
            &page,
            json!({
                "type":"insert","index":0,"id":id,"side":side,
                "block":{"type":"paragraph","id":format!("b-{i:032x}"),"runs":[{"text":""}]}
            }),
        );
    }
    let printed = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    apply(
        &f,
        &mut req,
        &printed,
        json!({"type":"fix","ids":[id]}),
        false,
    );
    let draft = req.direct_draft.as_ref().unwrap();
    let mut profile = draft.effective_profile.clone();
    profile.id = "tpl-another".into();
    profile.name = "Edited directions".into();
    let saved = f
        .studio
        .with_fields(&req.session_id, 0, |fields| {
            studio_authoring::prepare(fields, profile, Some("suppress"), draft.changes.clone())
        })
        .unwrap();
    assert_eq!(saved.master.entry.source_kind, "multibody_master");
    let checked = multi_body::open_master(
        &saved.bytes,
        saved.master.entry.template_revision.as_deref().unwrap(),
    )
    .unwrap();
    assert_eq!(checked.body().owners[1].blocks[0].id(), id);
    let (other, mut foreign) = library().await;
    let prior = other
        .studio
        .render_pages(&other.render, foreign.clone())
        .await
        .unwrap();
    let receipt = draft.changes.as_ref().unwrap().operations.last().unwrap();
    replay(&mut foreign, &prior, serde_json::to_value(receipt).unwrap());
    assert!(other
        .studio
        .render_pages(&other.render, foreign)
        .await
        .unwrap_err()
        .contains("STUDIO_PAGE_STALE"));
}

#[tokio::test]
async fn sections_grant_no_authority_and_fields_prevent_an_unrepresentable_final_release() {
    let (f, mut req) = library().await;
    let first = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let section = "b-11111111111111111111111111111111";
    replay(
        &mut req,
        &first,
        json!({
            "type":"layout","index":4,"id":"first","insert":true,
            "block":{"type":"section_break","id":section,"breakType":"nextPage"}
        }),
    );
    let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert!(page.direct_content.as_ref().unwrap().owners.is_none());
    let confirm = approve(&f, request(&req, &page, fix()));
    assert_eq!(confirm["action"]["impact"]["sectionIds"], json!([section]));
    let reply = send(&f, confirm).unwrap();
    replay(
        &mut req,
        &page,
        json!({"type":"applyRange","receipt":reply["receipt"]}),
    );
    let key = "f_22222222222222222222222222222222";
    replay(
        &mut req,
        &page,
        json!({
            "type":"bind","index":0,"id":"before","expected":"Narrative",
            "definition":{"key":key,"label":"Name","initial":"Writer"},
            "occurrence":{"key":key,"occurrenceId":format!("o_{:032x}",1),"blockId":"before","start":0,"end":9}
        }),
    );
    let bound = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let view = bound.direct_content.as_ref().unwrap();
    let owner = &view.owners.as_ref().unwrap()[1];
    assert_eq!(view.form.as_ref().unwrap().occurrences.len(), 1);
    let release = json!({"type":"release","ids":["directions"],"ownerId":owner.id});
    let confirm = approve(&f, request(&req, &bound, release));
    assert_eq!(confirm["action"]["impact"]["singleWritableSpan"], true);
    assert!(send(&f, confirm).unwrap_err().contains("连续的正文区"));
    let unchanged = f.studio.render_pages(&f.render, req).await.unwrap();
    assert_eq!(unchanged.direct_content, bound.direct_content);
}

#[tokio::test]
async fn review_is_bound_to_one_exact_print_and_the_complete_native_impact() {
    let (f, req) = library().await;
    let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let wire = request(&req, &page, fix());
    for ids in [
        json!([]),
        json!(["blank1", "directions"]),
        json!(["directions", "directions"]),
        json!(["missing"]),
    ] {
        assert!(send(&f, request(&req, &page, json!({"type":"fix","ids":ids}))).is_err());
    }
    let mut forged = wire.clone();
    forged["action"]["blocks"] = json!([]);
    assert!(send(&f, forged).unwrap_err().contains("unknown field"));
    let confirm = approve(&f, wire.clone());
    for key in ["revision", "generation", "inputSha256", "sessionId"] {
        let mut forged = confirm.clone();
        forged[key] = if key == "revision" {
            json!(0)
        } else {
            json!("forged")
        };
        assert!(send(&f, forged).unwrap_err().contains("STUDIO_PAGE_STALE"));
    }
    let mut changed = confirm.clone();
    changed["directDraft"]["effectiveProfile"]["name"] = json!("changed");
    assert!(send(&f, changed).unwrap_err().contains("STUDIO_PAGE_STALE"));
    let mut tampered = confirm.clone();
    tampered["action"]["impact"]["moves"] = json!([]);
    assert!(send(&f, tampered).unwrap_err().contains("OD_PROTECTED"));
    assert!(send(&f, confirm).unwrap_err().contains("STUDIO_PAGE_STALE"));
    let again = approve(&f, wire.clone());
    let cancel = request(
        &req,
        &page,
        json!({"type":"cancel","reviewId":again["action"]["reviewId"]}),
    );
    assert_eq!(send(&f, cancel).unwrap(), json!({"type":"cancelled"}));
    assert!(send(&f, again).unwrap_err().contains("STUDIO_PAGE_STALE"));
    let old = approve(&f, wire);
    let reprint = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_ne!(reprint.generation, page.generation);
    assert!(send(&f, old).unwrap_err().contains("STUDIO_PAGE_STALE"));
    let confirm = approve(&f, request(&req, &reprint, fix()));
    f.studio.close_session(&f.render, &req.session_id).unwrap();
    assert!(send(&f, confirm).unwrap_err().contains("STUDIO_PAGE_STALE"));
}

#[tokio::test]
async fn split_resize_undo_and_release_only_change_reviewed_ownership() {
    let (f, mut req) = library().await;
    let before = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert!(before.direct_content.as_ref().unwrap().owners.is_none());
    apply(&f, &mut req, &before, fix(), false);
    let first = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let view = first.direct_content.as_ref().unwrap();
    let owners = view.owners.as_ref().unwrap();
    assert_eq!(owners.len(), 3);
    assert_eq!(owners[0].block_ids, ["before", "blank1", "blank2"]);
    assert_eq!(owners[1].block_ids, ["directions"]);
    assert!(owners[1].fixed);
    assert_eq!(owners[2].block_ids, ["first", "last"]);
    assert!(view.protection.is_none());
    let lock = owners[1].id.clone();
    let edited = json!({"type":"insert","index":0,"id":"before","side":"before","block":{
        "type":"paragraph","id":"b-1234567890abcdef1234567890abcdef","runs":[{"text":"New"}]
    }});
    let mut changed_prefix = req.clone();
    let ops = &mut changed_prefix
        .direct_draft
        .as_mut()
        .unwrap()
        .changes
        .as_mut()
        .unwrap()
        .operations;
    ops.insert(0, serde_json::from_value(edited.clone()).unwrap());
    assert!(f
        .studio
        .render_pages(&f.render, changed_prefix)
        .await
        .unwrap_err()
        .contains("STUDIO_PAGE_STALE"));
    for op in [
        json!({"type":"remove","id":"directions","index":3}),
        json!({"type":"applyRange","receipt":"fake"}),
        json!({"type":"setFixed","id":"before","index":0,"ids":["before"],"edge":"prefix"}),
    ] {
        let mut invalid = req.clone();
        replay(&mut invalid, &first, op);
        assert!(f.studio.render_pages(&f.render, invalid).await.is_err());
    }
    replay(&mut req, &first, edited);
    let changed = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_eq!(
        changed
            .direct_content
            .as_ref()
            .unwrap()
            .owners
            .as_ref()
            .unwrap()[1],
        owners[1]
    );
    apply(
        &f,
        &mut req,
        &changed,
        json!({"type":"resize","ownerId":lock,"ids":["directions","first"]}),
        false,
    );
    let resized = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let middle = &resized
        .direct_content
        .as_ref()
        .unwrap()
        .owners
        .as_ref()
        .unwrap()[1];
    assert_eq!(middle.id, lock);
    assert_eq!(middle.block_ids, ["directions", "first"]);
    let history = req.direct_draft.as_mut().unwrap().changes.take();
    req.revision += 1;
    let undo = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_eq!(undo.direct_content, before.direct_content);
    req.direct_draft.as_mut().unwrap().changes = history;
    req.revision += 1;
    let redo = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_eq!(redo.direct_content, resized.direct_content);
    for mode in [StudioPageMode::Complete, StudioPageMode::Starting] {
        req.revision += 1;
        let proof = f
            .studio
            .render_pages(
                &f.render,
                RenderStudioPagesRequest {
                    mode,
                    ..req.clone()
                },
            )
            .await
            .unwrap();
        assert!(proof.direct_content.is_none());
    }
    req.revision += 1;
    let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    apply(
        &f,
        &mut req,
        &page,
        json!({"type":"release","ownerId":lock,"ids":["directions","first"]}),
        true,
    );
    let released = f
        .studio
        .render_pages(&f.render, req)
        .await
        .unwrap()
        .direct_content
        .unwrap();
    assert!(released.owners.is_none());
    assert_eq!(released.blocks, page.direct_content.unwrap().blocks);
}
