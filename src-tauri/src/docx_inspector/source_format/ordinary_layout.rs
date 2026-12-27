//! Resolve inherited formatting once per immutable draft. Store physical
//! paragraph deltas and run properties, never source XML or role guesses.
use super::{attr, known, scan, Layer, Paragraph, Parts, Styles, Values};
use crate::models::{
    HeadingLayout, ParagraphAlign, ParagraphLayout, ParagraphLine, ParagraphLineRule,
    RunTypography, StyleProfile, TextRun,
};
use std::str::FromStr;

mod border;

pub(in super::super) struct OrdinaryFormats {
    styles: Styles,
    parts: Parts,
}

fn value<T: FromStr>(v: &Values, key: &str) -> Result<Option<T>, String> {
    v.get(key)
        .map(|p| {
            p.raw
                .as_deref()
                .and_then(|s| s.parse().ok())
                .ok_or_else(|| format!("无法保留格式 {key}"))
        })
        .transpose()
}

fn units<T: FromStr>(v: &Values, key: &str, unit: &str) -> Result<Option<T>, String> {
    if v.get(key).and_then(|p| p.unit.as_deref()) == Some(unit) {
        value(v, key)
    } else {
        Ok(None)
    }
}

fn typography(values: &Values, mut t: RunTypography) -> Result<Option<RunTypography>, String> {
    if let Some(font) = known(values, "fontEn") {
        t.ascii = Some(font.into());
    }
    if let Some(font) = known(values, "hAnsi") {
        t.h_ansi = Some(font.into());
    }
    if let Some(font) = known(values, "fontZh") {
        t.east_asia = Some(font.into());
    }
    t.size_half_pt = value(values, "sizePt")?.or(t.size_half_pt);
    t.snap_to_grid = value(values, "runGrid")?.or(t.snap_to_grid);
    if t.is_empty() {
        return Ok(None);
    }
    t.validate()?;
    Ok(Some(t))
}

fn layout(v: &Values, marked: &Values) -> Result<ParagraphLayout, String> {
    if v.contains_key("inheritedBorders") {
        return Err("无法保留样式中继承的段落边框".into());
    }
    if v.contains_key("inheritedTabs") {
        return Err("无法保留样式中继承的制表位".into());
    }
    if known(v, "numId").is_some_and(|n| n != "0") || known(v, "pageBreakBefore") == Some("true") {
        return Err("无法无损转换自动编号或段前分页".into());
    }
    if v.contains_key("spaceBeforeLines")
        || v.contains_key("spaceAfterLines")
        || known(v, "autoBefore") == Some("true")
        || known(v, "autoAfter") == Some("true")
    {
        return Err("无法无损转换按行或自动段距".into());
    }
    let align = match known(v, "align") {
        None => None,
        Some("left" | "start") => Some(ParagraphAlign::Left),
        Some("right" | "end") => Some(ParagraphAlign::Right),
        Some("center") => Some(ParagraphAlign::Center),
        Some("both") => Some(ParagraphAlign::Justify),
        Some(other) => return Err(format!("无法保留对齐方式 {other}")),
    };
    let rule = match known(v, "lineSpacingRule") {
        Some("exact") => ParagraphLineRule::Exact,
        Some("atLeast") => ParagraphLineRule::AtLeast,
        None | Some("auto") => ParagraphLineRule::Auto,
        Some(other) => return Err(format!("无法保留行距规则 {other}")),
    };
    Ok(ParagraphLayout {
        before_twips: value(v, "spaceBeforePt")?,
        after_twips: value(v, "spaceAfterPt")?,
        line: value(v, "lineSpacingValue")?.map(|value| ParagraphLine { rule, value }),
        left_twips: units(v, "leftIndent", "twip")?,
        right_twips: units(v, "rightIndent", "twip")?,
        left_chars: units(v, "leftIndent", "hundredthChar")?,
        right_chars: units(v, "rightIndent", "hundredthChar")?,
        first_line_twips: value(v, "firstLineIndent")?,
        first_line_chars: value(v, "firstLineIndentChars")?,
        hanging_twips: units(v, "hangingIndent", "twip")?,
        hanging_chars: units(v, "hangingIndent", "hundredthChar")?,
        align,
        keep_next: value(v, "keepWithNext")?,
        keep_lines: value(v, "keepLines")?,
        widow_control: value(v, "widowControl")?,
        snap_to_grid: value(v, "snapToGrid")?,
        end_mark_bold: value(marked, "bold")?,
        mark: typography(marked, RunTypography::default())?,
        ..Default::default()
    })
}

fn assign_layout(
    mut props: ParagraphLayout,
    profile: &mut StyleProfile,
    level: Option<u8>,
) -> Result<Option<String>, String> {
    if props == ParagraphLayout::default() {
        return Ok(None);
    }
    let paragraphs = profile.paragraph_layouts.get_or_insert_with(Vec::new);
    let id = if let Some(existing) = paragraphs.iter().find(|p| {
        props.id.clone_from(&p.id);
        props.name.clone_from(&p.name);
        **p == props
    }) {
        existing.id.clone()
    } else {
        let n = paragraphs.len() + 1;
        if n > 64 {
            return Err("段落版式超过 64 种".into());
        }
        props.id = format!("paragraph-{n}");
        props.name = format!("原文段落 {n}");
        let id = props.id.clone();
        paragraphs.push(props);
        id
    };
    let Some(level) = level else {
        return Ok(Some(id));
    };
    let headings = profile.heading_layouts.get_or_insert_with(Vec::new);
    if let Some(existing) = headings.iter().find(|h| {
        h.level == level
            && h.paragraph_layout_ref.as_ref() == Some(&id)
            && h.before_twips.is_none()
            && h.after_twips.is_none()
            && h.left_twips.is_none()
            && h.hanging_twips.is_none()
    }) {
        return Ok(Some(existing.id.clone()));
    }
    let n = headings.len() + 1;
    let heading = format!("heading-{n}");
    headings.push(HeadingLayout {
        id: heading.clone(),
        name: format!("原文标题 {n}"),
        level,
        paragraph_layout_ref: Some(id),
        before_twips: None,
        after_twips: None,
        left_twips: None,
        hanging_twips: None,
    });
    Ok(Some(heading))
}

impl OrdinaryFormats {
    pub(in super::super) fn load(bytes: &[u8]) -> Result<Self, String> {
        let parts = Parts::load(bytes)?;
        let styles = Styles::parse(parts.styles.as_deref(), &parts.theme)?;
        Ok(Self { styles, parts })
    }

    pub(in super::super) fn apply(
        &self,
        xml: &str,
        fragments: &[&str],
        runs: &mut [TextRun],
        level: Option<u8>,
        profile: &mut StyleProfile,
    ) -> Result<Option<String>, String> {
        let mut warnings = Vec::new();
        let paragraph = Paragraph::read(xml, &self.parts.theme)?;
        let base = paragraph.resolve(
            &self.styles,
            None,
            false,
            self.parts.numbering.as_deref(),
            &mut warnings,
        )?;
        let mut marked = base.clone();
        paragraph.mark.apply(&mut marked);
        let mut props = layout(&base, &marked)?;
        let mut tabs = Vec::new();
        let mut border = border::DirectBorder::default();
        let mut border_check = Ok(());
        scan(xml, "p", |parent, name, e| {
            if border_check.is_ok() {
                border_check = border.observe(parent, name, e);
            }
            if parent == "/p/pPr/tabs" && name == "tab" {
                let supported = attr(e, "val").as_deref() == Some("left")
                    && matches!(attr(e, "leader").as_deref(), None | Some("none"));
                tabs.push(if supported {
                    attr(e, "pos")
                        .and_then(|s| s.parse::<u16>().ok())
                        .ok_or("制表位位置无效")
                } else {
                    Err("无法保留非左对齐或带前导符的制表位")
                });
            }
        })?;
        border_check?;
        props.bottom_border = border.finish()?;
        if !tabs.is_empty() {
            props.tab_stops_twips = Some(tabs.into_iter().collect::<Result<_, _>>()?);
        }
        self.apply_runs(
            fragments,
            runs.iter_mut().filter(|run| run.math.is_none()),
            base,
            warnings,
        )?;
        assign_layout(props, profile, level)
    }

    pub(in super::super) fn table_runs<'a>(
        &self,
        fragments: &[&str],
        runs: impl Iterator<Item = &'a mut TextRun>,
    ) -> Result<(), String> {
        let mut warnings = Vec::new();
        let base = Paragraph::default().resolve(
            &self.styles,
            None,
            true,
            self.parts.numbering.as_deref(),
            &mut warnings,
        )?;
        if known(&base, "numId").is_some_and(|n| n != "0") {
            return Err("无法保留表内自动编号".into());
        }
        if base.contains_key("inheritedBorders") {
            return Err("无法保留表格样式中继承的段落边框".into());
        }
        self.apply_runs(fragments, runs, base, warnings)
    }

    fn apply_runs<'a>(
        &self,
        fragments: &[&str],
        mut ordinary: impl Iterator<Item = &'a mut TextRun>,
        base: Values,
        mut warnings: Vec<String>,
    ) -> Result<(), String> {
        for raw in fragments {
            let run = ordinary.next().ok_or("文字片段数量不一致")?;
            let mut style = None;
            let mut direct = Layer::new("run", None);
            let mut emphasis = std::collections::BTreeMap::new();
            let mut invalid = false;
            scan(raw, "r", |parent, name, e| {
                if parent == "/r/rPr" {
                    // A run exposes one bold and one italic override. Reject
                    // duplicate, malformed or independently styled CS slots.
                    if let Some(key) = ["b", "i", "bCs", "iCs"].into_iter().find(|k| *k == name) {
                        let state =
                            attr(e, "val").map_or(Some(true), |s| super::properties::on_off(&s));
                        invalid |= state.is_none() || emphasis.insert(key, state).is_some();
                    }
                    if name == "rStyle" {
                        style = attr(e, "val");
                    } else {
                        direct.run(name, e, &self.parts.theme);
                    }
                }
            })?;
            if invalid
                || [("bCs", "b"), ("iCs", "i")].into_iter().any(|(cs, key)| {
                    emphasis.contains_key(cs) && emphasis.get(cs) != emphasis.get(key)
                })
            {
                return Err("无法保留无效、重复或分文字系统的粗体和斜体".into());
            }
            let mut values = base.clone();
            self.styles.apply(
                "characterStyle",
                style.as_deref(),
                &mut values,
                &mut warnings,
            );
            direct.apply(&mut values);
            let t = run.typography.take().map(|b| *b).unwrap_or_default();
            run.typography = typography(&values, t)?.map(Box::new);
            run.bold = value(&values, "bold")?;
            run.italic = value(&values, "italic")?;
            if let Some(c) = known(&values, "color").filter(|c| *c != "auto") {
                run.color = Some(c.into());
            }
        }
        if ordinary.next().is_some() {
            return Err("无法核对全部文字片段".into());
        }
        if let Some(reason) = warnings.first() {
            return Err(reason.clone());
        }
        Ok(())
    }
}
