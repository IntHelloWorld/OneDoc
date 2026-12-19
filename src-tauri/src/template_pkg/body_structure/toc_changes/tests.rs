use super::*;

#[test]
fn review_uses_real_targets_not_duplicate_labels_or_missing_bookmarks() {
    let bookmarks = HashMap::from([
        ("a".to_owned(), Some(3)),
        ("b".into(), Some(2)),
        ("c".into(), Some(8)),
        ("double".into(), None),
    ]);
    let headings = BTreeMap::from([
        (
            2,
            Destination {
                child_idx: 2,
                level: 1,
                text: "Repeat",
            },
        ),
        (
            3,
            Destination {
                child_idx: 3,
                level: 1,
                text: "Repeat",
            },
        ),
        (
            7,
            Destination {
                child_idx: 7,
                level: 2,
                text: "New",
            },
        ),
    ]);
    let rows = [
        Cached {
            child_idx: 10,
            title: "Repeat",
            level: 1,
            anchor: "A",
            has_page_ref: true,
        },
        Cached {
            child_idx: 11,
            title: "Old",
            level: 2,
            anchor: "b",
            has_page_ref: true,
        },
        Cached {
            child_idx: 12,
            title: "Repeat",
            level: 1,
            anchor: "missing",
            has_page_ref: false,
        },
        Cached {
            child_idx: 13,
            title: "Removed",
            level: 1,
            anchor: "c",
            has_page_ref: true,
        },
        Cached {
            child_idx: 14,
            title: "Uncertain",
            level: 1,
            anchor: "double",
            has_page_ref: true,
        },
        Cached {
            child_idx: 15,
            title: "Repeat",
            level: 1,
            anchor: "b",
            has_page_ref: true,
        },
    ];
    let changes = compare(rows.into_iter(), &bookmarks, &headings);
    assert_eq!(changes.len(), 6);
    for phrase in ["第 2 条", "Old", "正文顺序", "标题已更改", "H2 改为 H1"] {
        assert!(changes[0].contains(phrase));
    }
    assert!(changes[1].contains("找不到原书签") && changes[1].contains("静态"));
    assert!(changes[2].contains("不在当前大纲"));
    assert!(changes[3].contains("重名"));
    assert!(changes[4].contains("重复引用"));
    assert!(changes[5].contains("第 8 块"));
}

#[test]
fn direct_outline_override_and_style_inheritance_are_reviewed_without_guessing_a_target() {
    let map = styles(r#"<w:styles>
    <w:style w:type="paragraph" w:styleId="s1"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="s2"><w:basedOn w:val="s1"/><w:rPr><w:vanish w:val="0"/><w:specVanish w:val="off"/><w:webHidden w:val="false"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="hidden"><w:basedOn w:val="s2"/><w:rPr><w:vanish/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="cycle"><w:basedOn w:val="cycle"/></w:style>
    </w:styles>"#).unwrap();
    let mut meta = ChildMeta {
        local: "p".into(),
        paragraph_style: Some("s2".into()),
        direct_outline: None,
        text: "Heading".into(),
        heading_level: None,
        is_title: false,
        contains_toc: false,
        is_existing_slot: false,
        anchor_block_id: None,
    };
    assert_eq!(outline_level(&meta, &map), Some(2));
    meta.direct_outline = Some(9);
    assert_eq!(outline_level(&meta, &map), None);
    meta.direct_outline = Some(0);
    assert_eq!(outline_level(&meta, &map), Some(1));
    for id in ["hidden", "cycle", "absent"] {
        meta.paragraph_style = Some(id.into());
        assert_eq!(outline_level(&meta, &map), None);
    }
}

#[test]
fn bookmark_starts_on_an_empty_page_break_can_span_one_heading_only() {
    let headings = BTreeMap::from([(
        4,
        Destination {
            child_idx: 4,
            level: 2,
            text: "Section",
        },
    )]);
    let mut nonempty = std::collections::BTreeSet::from([4, 5]);
    assert_eq!(span_target(2, Some(4), &headings, &nonempty), Some(4));
    assert_eq!(span_target(4, Some(4), &headings, &nonempty), Some(4));
    for end in [None, Some(1)] {
        assert_eq!(span_target(4, end, &headings, &nonempty), None);
    }
    for end in [Some(3), Some(5)] {
        assert_eq!(span_target(2, end, &headings, &nonempty), Some(2));
    }
    nonempty.insert(3);
    assert_eq!(span_target(2, Some(4), &headings, &nonempty), Some(2));
}
