//! Read-only source observations. Profile inference intentionally rounds and
//! substitutes fonts, so it cannot serve as the evidence shown to an author.
mod ordinary_layout;
mod properties;
pub(super) use ordinary_layout::OrdinaryFormats;
mod styles;
mod xml;

use self::properties::{
    finalize_paragraph, known, missing, LatinSlots, Layer, Values, PARAGRAPH_KEYS, RUN_KEYS,
};
use self::styles::{numbering, Styles};
use self::xml::{attr, scan, scan_with_run_text, Parts};
use super::theme::ThemeInfo;
use crate::models::{SourceFormatProperty, SourceFormatReport};
pub(crate) use ordinary_layout::direct_body_style;

#[derive(Default)]
struct Paragraph {
    style: Option<String>,
    direct: Layer,
    mark: Layer,
}

impl Paragraph {
    fn read(xml: &str, theme: &ThemeInfo) -> Result<Self, String> {
        let mut paragraph = Self {
            direct: Layer::new("paragraph", None),
            mark: Layer::new("paragraph", None),
            ..Default::default()
        };
        scan(xml, "p", |parent, tag, e| match parent {
            "/p/pPr" if tag == "pStyle" => paragraph.style = attr(e, "val"),
            "/p/pPr" => styles::paragraph_property(&mut paragraph.direct, tag, e, theme),
            // A direct edge supersedes the corresponding inherited edge.
            // Ordinary conversion validates its own physical settings.
            "/p/pPr/pBdr" if matches!(tag, "bottom" | "left") => {
                let key = if tag == "bottom" {
                    "inheritedBottom"
                } else {
                    "inheritedLeft"
                };
                paragraph
                    .direct
                    .set(key, Some("false".into()), Some("boolean"));
            }
            "/p/pPr/numPr" => paragraph.direct.num_pr(tag, e),
            "/p/pPr/rPr" => paragraph.mark.run(tag, e, theme),
            _ => {}
        })?;
        Ok(paragraph)
    }

    fn resolve(
        &self,
        styles: &Styles,
        table_style: Option<&str>,
        in_table: bool,
        numbering_xml: Option<&str>,
        warnings: &mut Vec<String>,
    ) -> Result<Values, String> {
        let mut base = Values::new();
        styles.defaults.apply(&mut base);
        if in_table {
            styles.apply("tableStyle", table_style, &mut base, warnings);
        }
        let mut paragraph = base.clone();
        styles.apply(
            "paragraphStyle",
            self.style.as_deref(),
            &mut paragraph,
            warnings,
        );
        self.direct.apply(&mut paragraph);
        // Locate numPr in the final paragraph, then insert the referenced
        // level *under* the paragraph style and direct indentation.
        if known(&paragraph, "numId") == Some("0") {
            paragraph.remove("ilvl");
            if let Some(id) = paragraph.get_mut("numId") {
                id.reason = Some("此段明确取消了编号".into());
            }
        } else if known(&paragraph, "numId").is_some() {
            let level = numbering(
                numbering_xml,
                &paragraph,
                styles.paragraph_style(self.style.as_deref()),
                warnings,
            )?;
            level.apply(&mut base);
            styles.apply("paragraphStyle", self.style.as_deref(), &mut base, warnings);
            self.direct.apply(&mut base);
            paragraph = base;
        }
        finalize_paragraph(&mut paragraph);
        Ok(paragraph)
    }
}

fn apply_grid(section_xml: Option<&str>, values: &mut Values) -> Result<(), String> {
    let Some(section) = section_xml else {
        return Ok(());
    };
    let mut grid = Layer::new("section", None);
    scan(section, "sectPr", |parent, tag, e| {
        if parent == "/sectPr" && tag == "docGrid" {
            if let Some(kind) = attr(e, "type") {
                grid.set("gridType", Some(kind), None);
            }
            if let Some(pitch) = attr(e, "linePitch") {
                grid.set("gridLinePitch", Some(pitch), Some("twip"));
            }
        }
    })?;
    grid.apply(values);
    Ok(())
}

fn resolve_run(
    xml: &str,
    styles: &Styles,
    theme: &ThemeInfo,
    base: &Values,
    warnings: &mut Vec<String>,
) -> Result<Values, String> {
    let mut id = None;
    let mut direct = Layer::new("run", None);
    let mut latin = LatinSlots::default();
    scan_with_run_text(
        xml,
        "r",
        |parent, tag, e| {
            if parent == "/r/rPr" {
                if tag == "rStyle" {
                    id = attr(e, "val");
                } else {
                    direct.run(tag, e, theme);
                }
            }
        },
        |text| latin.observe(text),
    )?;
    let mut values = base.clone();
    styles.apply("characterStyle", id.as_deref(), &mut values, warnings);
    direct.apply(&mut values);
    latin.project(&mut values);
    Ok(values)
}

fn merge_run(values: &mut Values, next: &Values) {
    for key in RUN_KEYS.into_iter().chain(["runGrid"]) {
        let Some(first) = values.get_mut(key) else {
            if next.contains_key(key) {
                values.insert(
                    key,
                    missing(key, "部分文字缺少可确定的格式，请选择文字片段查看"),
                );
            }
            continue;
        };
        if first.status == "mixed" {
            continue;
        }
        let Some(current) = next.get(key) else {
            *first = missing(key, "部分文字缺少可确定的格式，请选择文字片段查看");
            continue;
        };
        if first.status == "unknown" || current.status == "unknown" {
            if first.reason != current.reason || first.status != current.status {
                *first = missing(key, "部分文字缺少可确定的格式，请选择文字片段查看");
            }
        } else if first.raw != current.raw || first.unit != current.unit {
            *first = missing(key, "文字片段的格式不同，请选择具体片段查看");
            first.status = "mixed".into();
        } else if first.origin != current.origin
            || first.style_id != current.style_id
            || first.theme_ref != current.theme_ref
        {
            first.origin = None;
            first.style_id = None;
            first.theme_ref = None;
            first.reason = Some("文字片段的值一致，格式来源不同".into());
        }
    }
}

fn property(values: &Values, key: &str) -> SourceFormatProperty {
    if let Some(value) = values.get(key) {
        return value.clone();
    }
    let reason = match key {
        "numId" => "未声明自动编号",
        "ilvl" | "numFormat" | "numText" if known(values, "numId") == Some("0") => "该段已取消编号",
        "ilvl" | "numFormat" | "numText" => "没有可用的编号定义",
        "gridType" | "gridLinePitch" => "当前节未明确指定此网格属性",
        _ => "范文及其继承链未明确指定此项",
    };
    missing(key, reason)
}

/// Resolve only the supplied paragraph in the immutable source snapshot.
/// Paragraph and run indices are validated by the source mapping layer.
pub fn resolve_source_format(
    bytes: &[u8],
    paragraph_xml: &str,
    run_xml: &[String],
    section_xml: Option<&str>,
    table_style: Option<&str>,
    report: &mut SourceFormatReport,
) -> Result<(), String> {
    let selected = match report.run_index {
        Some(index) => std::slice::from_ref(run_xml.get(index).ok_or("文字片段索引超出范围")?),
        None => run_xml,
    };
    let parts = Parts::load(bytes)?;
    let theme = parts.theme;
    let styles = Styles::parse(parts.styles.as_deref(), &theme)?;
    let paragraph = Paragraph::read(paragraph_xml, &theme)?;
    let in_table = table_style.is_some()
        || report
            .paragraphs
            .get(report.paragraph_index)
            .is_some_and(|p| !p.cell_path.is_empty());
    let mut values = paragraph.resolve(
        &styles,
        table_style,
        in_table,
        parts.numbering.as_deref(),
        &mut report.warnings,
    )?;
    apply_grid(section_xml, &mut values)?;

    let runs = if let Some((first, remaining)) = selected.split_first() {
        let mut combined = resolve_run(first, &styles, &theme, &values, &mut report.warnings)?;
        for xml in remaining {
            let next = resolve_run(xml, &styles, &theme, &values, &mut report.warnings)?;
            merge_run(&mut combined, &next);
        }
        combined
    } else {
        let mut mark = values.clone();
        paragraph.mark.apply(&mut mark);
        LatinSlots::default().project(&mut mark);
        report
            .warnings
            .push("此段没有文字片段，字符格式取自段落标记及其继承样式".into());
        mark
    };
    if let Some(grid) = runs.get("runGrid") {
        let mut grid = grid.clone();
        grid.key = "snapToGrid".into();
        if let Some(prior) = known(&values, "snapToGrid") {
            grid.reason = Some(format!(
                "文字片段的网格设置与段落分别保存，段落设置为 {prior}"
            ));
        }
        values.insert("snapToGrid", grid);
    }
    report.properties = RUN_KEYS
        .into_iter()
        .map(|key| property(&runs, key))
        .chain(PARAGRAPH_KEYS.into_iter().map(|key| property(&values, key)))
        .collect();
    Ok(())
}
