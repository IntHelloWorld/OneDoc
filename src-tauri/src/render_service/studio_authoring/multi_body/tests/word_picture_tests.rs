//! Read the packaged host paragraphs and image relationships independently
//! for each output mode. Use different rasters to detect reversed bindings.
use super::*;

fn pictures(chart_vml: bool, logo_vml: bool) -> CheckedDocument {
    let mut body = synthetic(true);
    for (index, legacy) in [(1, chart_vml), (2, logo_vml)] {
        let DocBlock::Image { layout, src, .. } = &mut body.owners[index].blocks[1] else {
            panic!("missing chart or logo")
        };
        let mut spec = json!({"widthEmu":400, "heightEmu":300});
        if legacy {
            spec["legacyVml"] = json!(true);
        }
        if index == 2 {
            *src = asset_bytes_to_data_uri("logo.png", &png(68));
            spec["anchor"] = json!({
                "xEmu":1,"yEmu":2,"horizontal":"column","vertical":"paragraph",
                "wrap":"topAndBottom","zIndex":5
            });
        }
        *layout = Some(serde_json::from_value(spec).unwrap());
    }
    source(&body)
}

fn reference(host: &str, legacy: bool, floating: bool) -> String {
    if legacy {
        assert!(host.contains("<w:pict ") && host.contains("<v:shape "));
        assert!(!host.contains("<w:drawing") && !host.contains("r:embed="));
        assert!(host.contains("width:0.031496pt;height:0.023622pt"));
        assert_eq!(host.contains("position:absolute"), floating);
        assert_eq!(host.contains("<w10:wrap"), floating);
        if floating {
            assert!(host.contains(r#"<w10:wrap type="topAndBottom""#));
            assert!(host.contains("margin-left:0.000079pt;margin-top:0.000157pt"));
            assert!(host.contains("z-index:5"));
        }
        attribute(host.split_once("<v:imagedata ").unwrap().1, "r:id")
    } else {
        assert!(host.contains("<w:drawing") && !host.contains("<w:pict"));
        assert_eq!(host.contains("<wp:anchor"), floating);
        assert_eq!(host.contains("<wp:inline"), !floating);
        if floating {
            assert!(host.contains(r#"relativeHeight="5""#));
            assert!(host.contains("<wp:wrapTopAndBottom"));
            assert!(host.contains(r#"<wp:positionH relativeFrom="column"><wp:posOffset>1"#));
            assert!(host.contains(r#"<wp:positionV relativeFrom="paragraph"><wp:posOffset>2"#));
        }
        attribute(host.split_once("<a:blip ").unwrap().1, "r:embed")
    }
}

#[test]
fn inline_and_floating_hosts_preserve_their_own_representation_and_raster_in_both_outputs() {
    for (chart, logo) in [(true, true), (false, true), (true, false), (false, false)] {
        let file = pictures(chart, logo);
        let projection = project(&file);
        for mode in [Preview, Disabled] {
            let output = projection.finish(mode).unwrap();
            assert_eq!(output.placement, projection.measurement().1.placement);
            let entries = parts(&output.docx);
            let children = body_children(&string(&entries, "word/document.xml"));
            let rels = string(&entries, "word/_rels/document.xml.rels");
            let mut ids = HashSet::new();
            for (index, vml, pixel) in [(2, chart, 17), (4, logo, 68)] {
                let host = &children[index];
                let placement = &output.placement.blocks[index];
                assert_eq!(placement.children, index..index + 1);
                assert_eq!(placement.anchor_child, Some(index));
                assert_eq!(
                    host.contains(&block_bookmark_name(&placement.block_id)),
                    mode == Preview
                );
                let rid = reference(host, vml, index == 4);
                assert!(ids.insert(rid.clone()));
                let links = rels
                    .split("<Relationship ")
                    .filter(|r| r.contains(&format!("Id=\"{rid}\"")))
                    .collect::<Vec<_>>();
                assert_eq!(links.len(), 1);
                let rel = links[0].split_once("/>").unwrap().0;
                assert_eq!(attribute(rel, "Type"), crate::ooxml::spec::REL_IMAGE);
                assert!(!rel.contains("TargetMode"));
                let target = attribute(rel, "Target");
                assert!(target.starts_with("media/"));
                assert_eq!(entries[&format!("word/{target}")], png(pixel));
            }
        }
    }
}
