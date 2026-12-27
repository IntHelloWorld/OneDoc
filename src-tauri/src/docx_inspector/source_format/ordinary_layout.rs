//! Resolve inherited formatting once per immutable draft. Store physical
//! paragraph deltas and run properties, never source XML or role guesses.
use super::{attr, known, scan, Layer, Paragraph, Parts, Styles, Values};
use crate::models::{
    HeadingLayout, ParagraphAlign, ParagraphLayout, ParagraphLine, ParagraphLineRule,
    RunTypography, StyleProfile, TextRun, MAX_PARAGRAPH_LAYOUTS,
};
use std::collections::{HashMap, HashSet};
use std::str::FromStr;

mod border;

pub(in super::super) struct OrdinaryFormats {
    styles: Styles,
    parts: Parts,
    defaults: Values,
    // Only roles actually emitted by this draft need an inheritance check.
    output_lines: Option<HashMap<String, (bool, bool)>>,
    // Exactly one working profile per source. Index settings independently
    // of display names and IDs, including explicit zeroes and false values.
    layouts: Option<LayoutIndex>,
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
    t.highlight = value(values, "highlight")?.or(t.highlight);
    if t.is_empty() {
        return Ok(None);
    }
    t.validate()?;
    Ok(Some(t))
}

fn inherited_border(v: &Values) -> bool {
    v.contains_key("inheritedBorders")
        || v.contains_key("unsupportedBorders")
        || known(v, "inheritedBottom") == Some("true")
        || known(v, "inheritedLeft") == Some("true")
}

fn check_spacing(v: &Values) -> Result<(), String> {
    if v.contains_key("invalidSpacing") {
        return Err("段距属性重复、无效或无法保留".into());
    }
    if known(v, "autoBefore") == Some("true") || known(v, "autoAfter") == Some("true") {
        return Err("无法无损转换自动段距".into());
    }
    if v.contains_key("lineSpacingRule")
        && (known(v, "lineSpacingRule").is_none() || !v.contains_key("lineSpacingValue"))
    {
        return Err("无法保留无效或缺少行距值的行距规则".into());
    }
    Ok(())
}

fn layout(v: &Values, marked: &Values) -> Result<ParagraphLayout, String> {
    if v.contains_key("backgroundColor") && known(v, "backgroundColor").is_none() {
        return Err("无法保留段落底纹，请检查填充色和主题".into());
    }
    if v.contains_key("inheritedTabs") {
        return Err("无法保留样式中继承的制表位".into());
    }
    if known(v, "numId").is_some_and(|n| n != "0") || known(v, "pageBreakBefore") == Some("true") {
        return Err("无法无损转换自动编号或段前分页".into());
    }
    check_spacing(v)?;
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
    let layout = ParagraphLayout {
        fill: known(v, "backgroundColor").map(String::from),
        before_twips: value(v, "spaceBeforePt")?,
        after_twips: value(v, "spaceAfterPt")?,
        before_lines: value(v, "spaceBeforeLines")?,
        after_lines: value(v, "spaceAfterLines")?,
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
    };
    layout.validate_spacing()?;
    Ok(layout)
}

struct LayoutIndex {
    settings: HashMap<ParagraphLayout, String>,
    ids: HashSet<String>,
    next: usize,
}

fn assign_layout(
    index: &mut Option<LayoutIndex>,
    mut props: ParagraphLayout,
    profile: &mut StyleProfile,
    level: Option<u8>,
) -> Result<Option<String>, String> {
    if props == ParagraphLayout::default() {
        return Ok(None);
    }
    let paragraphs = profile.paragraph_layouts.get_or_insert_with(Vec::new);
    let index = index.get_or_insert_with(|| {
        let mut entries = HashMap::new();
        for layout in paragraphs.iter() {
            let mut key = layout.clone();
            key.name.clear();
            let id = std::mem::take(&mut key.id);
            entries.entry(key).or_insert(id);
        }
        LayoutIndex {
            settings: entries,
            ids: paragraphs.iter().map(|p| p.id.clone()).collect(),
            next: paragraphs.len() + 1,
        }
    });
    let id = if let Some(existing) = index.settings.get(&props) {
        existing.clone()
    } else {
        let n = paragraphs.len() + 1;
        if n > MAX_PARAGRAPH_LAYOUTS {
            return Err(format!("段落版式超过 {MAX_PARAGRAPH_LAYOUTS} 种"));
        }
        let id = loop {
            let candidate = format!("paragraph-{}", index.next);
            index.next += 1;
            if index.ids.insert(candidate.clone()) {
                break candidate;
            }
        };
        index.settings.insert(props.clone(), id.clone());
        props.id.clone_from(&id);
        props.name = format!("原文段落 {n}");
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

/// Read the same inherited values as an ordinary unstyled paragraph.
/// Only the reusable body role crosses the session boundary. Physical
/// overrides on individual runs and paragraphs stay with those objects.
pub(crate) fn direct_body_style(bytes: &[u8]) -> Result<crate::models::TextStyleSpec, String> {
    let values = OrdinaryFormats::load(bytes)?.defaults;
    for key in [
        "fontEn",
        "hAnsi",
        "fontZh",
        "color",
        "align",
        "lineSpacingRule",
    ] {
        if values.contains_key(key) && known(&values, key).is_none() {
            return Err(format!("无法解析默认正文格式 {key}"));
        }
    }
    let props = layout(&values, &values)?;
    let mut body = super::super::outline::default_fallback_spec();
    if let Some(mark) = props.mark {
        if let Some(name) = mark.ascii.or(mark.h_ansi) {
            body.font_en = name;
        }
        if let Some(name) = mark.east_asia {
            body.font_zh = name;
        }
        if let Some(size) = mark.size_half_pt {
            body.size_pt = f64::from(size) / 2.;
        }
    }
    body.bold = props.end_mark_bold.unwrap_or(false);
    body.italic = value(&values, "italic")?.unwrap_or(false);
    body.background_color = props.fill.filter(|c| c != "none");
    body.color = match known(&values, "color") {
        Some("auto") | None => {
            crate::ooxml::color::resolve_auto_color_for_bg(body.background_color.as_deref())
        }
        Some(color) => color.into(),
    };
    if let Some(align) = props.align {
        body.align = align.as_str().into();
    }
    if let Some(line) = props.line {
        let (keyword, units) = match line.rule {
            ParagraphLineRule::Auto => ("multiple", 240.),
            other => (other.as_str(), 20.),
        };
        body.line_spacing_rule = keyword.into();
        body.line_spacing_value = f64::from(line.value) / units;
    }
    body.space_before_pt = f64::from(props.before_twips.unwrap_or(0)) / 20.;
    body.space_after_pt = f64::from(props.after_twips.unwrap_or(0)) / 20.;
    body.keep_with_next = props.keep_next;
    if props.hanging_twips.is_none() && props.hanging_chars.is_none() {
        body.first_line_indent_chars = match props.first_line_chars {
            Some(chars) => f64::from(chars) / 100.,
            None => f64::from(props.first_line_twips.unwrap_or(0)) / (20. * body.size_pt),
        };
    }
    Ok(body)
}

impl OrdinaryFormats {
    pub(in super::super) fn load(bytes: &[u8]) -> Result<Self, String> {
        let parts = Parts::load(bytes)?;
        let styles = Styles::parse(parts.styles.as_deref(), &parts.theme)?;
        let mut warnings = Vec::new();
        let defaults = Paragraph::default().resolve(
            &styles,
            None,
            false,
            parts.numbering.as_deref(),
            &mut warnings,
        )?;
        if let Some(reason) = warnings.into_iter().next() {
            return Err(reason);
        }
        let output_lines = styles.has_spacing_units().then(HashMap::new);
        Ok(Self {
            styles,
            parts,
            defaults,
            output_lines,
            layouts: None,
        })
    }

    pub(in super::super) fn checks_output_spacing(&self) -> bool {
        self.output_lines.is_some()
    }

    /// A twip-only override cannot displace a nonzero line count supplied
    /// by the output style. Adding a direct zero would change the meaning.
    fn check_output_spacing(&mut self, id: &str, props: &ParagraphLayout) -> Result<(), String> {
        let Some(output_lines) = &mut self.output_lines else {
            return Ok(());
        };
        let (before, after) = if let Some(&counts) = output_lines.get(id) {
            counts
        } else {
            let mut values = Values::new();
            self.styles.defaults.apply(&mut values);
            let mut warnings = Vec::new();
            let selected = self.styles.has_paragraph_style(id).then_some(id);
            self.styles
                .apply("paragraphStyle", selected, &mut values, &mut warnings);
            if let Some(reason) = warnings.into_iter().next() {
                return Err(reason);
            }
            check_spacing(&values)?;
            let counts = (
                value::<u16>(&values, "spaceBeforeLines")?.is_some_and(|v| v > 0),
                value::<u16>(&values, "spaceAfterLines")?.is_some_and(|v| v > 0),
            );
            output_lines.insert(id.into(), counts);
            counts
        };
        if before && props.before_lines.is_none() || after && props.after_lines.is_none() {
            return Err("导出样式会引入原段落没有的按行段距，无法无损转换".into());
        }
        Ok(())
    }

    pub(in super::super) fn apply(
        &mut self,
        xml: &str,
        fragments: &[&str],
        runs: &mut [TextRun],
        (level, output_styles): (Option<u8>, &[String]),
        profile: &mut StyleProfile,
        break_highlight: Option<crate::models::RunHighlight>,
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
        if inherited_border(&base) {
            return Err("无法保留样式中继承的段落边框".into());
        }
        let mut marked = base.clone();
        paragraph.mark.apply(&mut marked);
        let mut props = layout(&base, &marked)?;
        for style_id in output_styles {
            self.check_output_spacing(style_id, &props)?;
        }
        props.break_highlight = break_highlight;
        // An unrelated paragraph style need not inherit the default style.
        // Preserve an unshaded paragraph above a shaded reusable body role.
        if props.fill.is_none()
            && known(&self.defaults, "backgroundColor").is_some_and(|c| c != "none")
        {
            props.fill = Some("none".into());
        }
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
            props.fill.as_deref(),
            warnings,
        )?;
        assign_layout(&mut self.layouts, props, profile, level)
    }

    pub(in super::super) fn table_runs<'a>(
        &self,
        selected: Option<&str>,
        fragments: &[&str],
        runs: impl Iterator<Item = &'a mut TextRun>,
    ) -> Result<Option<bool>, String> {
        let mut warnings = Vec::new();
        let mut base = Paragraph::default().resolve(
            &self.styles,
            selected,
            true,
            self.parts.numbering.as_deref(),
            &mut warnings,
        )?;
        if known(&base, "numId").is_some_and(|n| n != "0") {
            return Err("无法保留表内自动编号".into());
        }
        if inherited_border(&base) {
            return Err("无法保留表格样式中继承的段落边框".into());
        }
        check_spacing(&base)?;
        if base.contains_key("spaceBeforeLines") || base.contains_key("spaceAfterLines") {
            return Err("无法保留表内继承的按行段距".into());
        }
        // Empty cells have a paragraph end but no run to validate. An active
        // inherited color must not be mistaken for an omitted cell reset.
        value::<crate::models::RunHighlight>(&base, "highlight")?;
        // In a source table the first physical row need not be a header.
        // Prevent the preset header role from fabricating a bold weight
        // when the selected Word style and document have none.
        let mut weight = None;
        if selected.is_some() {
            if !base.contains_key("bold") {
                let mut regular = Layer::new("tableStyle", selected);
                regular.set("bold", Some("false".into()), Some("boolean"));
                base.extend(regular.values);
            }
            weight = value(&base, "bold")?;
        }
        self.apply_runs(fragments, runs, base, None, warnings)?;
        Ok(weight)
    }

    fn apply_runs<'a>(
        &self,
        fragments: &[&str],
        mut ordinary: impl Iterator<Item = &'a mut TextRun>,
        base: Values,
        paragraph_fill: Option<&str>,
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
            } else if paragraph_fill.is_some() {
                if values.contains_key("color") && known(&values, "color").is_none() {
                    return Err("无法确定底纹上的文字颜色".into());
                }
                run.color = Some(crate::ooxml::color::resolve_auto_color_for_bg(
                    paragraph_fill,
                ));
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
