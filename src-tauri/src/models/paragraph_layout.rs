use super::heading_layout::{validate_layout_name, MAX_TWIPS};
use super::run_typography::present;
use super::{
    resolve_heading_layout, validate_heading_layouts, validate_layout_id, DocBlock, RunTypography,
    StyleProfile,
};
use serde::de::{value::MapAccessDeserializer, Error, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;

pub(crate) const MAX_PARAGRAPH_LAYOUTS: usize = 512;

// Each property has one string spelling. In particular serde's tagged-object
// representation of a unit variant is not a valid alignment or line rule.
macro_rules! layout_keyword {
    ($name:ident { $($variant:ident => $wire:literal),+ }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
        pub enum $name {
            $(#[serde(rename = $wire)] $variant),+
        }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $wire),+ }
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                match String::deserialize(d)?.as_str() {
                    $($wire => Ok(Self::$variant),)+
                    other => Err(D::Error::unknown_variant(other, &[$($wire),+])),
                }
            }
        }
    }
}

layout_keyword!(ParagraphLineRule { Auto => "auto", AtLeast => "atLeast", Exact => "exact" });
layout_keyword!(ParagraphBorderStyle { Single => "single" });
layout_keyword!(ParagraphAlign { Left => "left", Center => "center", Right => "right", Justify => "justify" });
layout_keyword!(ParagraphTextAlignment { Auto => "auto", Baseline => "baseline", Center => "center", Top => "top", Bottom => "bottom" });

// A positional array would let callers silently address the wrong inheritable
// field. Deserialize the named fields through the generated map decoder only.
macro_rules! layout_object {
    ($name:ident) => {
        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                Self::serialize(self, serializer)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                struct NamedProperties;
                impl<'de> Visitor<'de> for NamedProperties {
                    type Value = $name;

                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str(concat!("a ", stringify!($name), " object"))
                    }

                    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                        let props = $name::deserialize(MapAccessDeserializer::new(map))?;
                        props.validate().map_err(A::Error::custom)?;
                        Ok(props)
                    }
                }
                d.deserialize_map(NamedProperties)
            }
        }
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ParagraphLine {
    pub rule: ParagraphLineRule,
    /// Multiples of 1/240 line for auto, otherwise twips.
    pub value: u16,
}
layout_object!(ParagraphLine);

impl ParagraphLine {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !(1..=MAX_TWIPS).contains(&self.value) {
            return Err(format!("段落行距需为 1 至 {MAX_TWIPS} 的整数"));
        }
        Ok(())
    }
}

/// A complete, physical bottom rule, independent of any preset decoration.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct ParagraphBottomBorder {
    pub style: ParagraphBorderStyle,
    pub size_eighth_pt: u8,
    pub space_pt: u8,
    pub color: String,
}
layout_object!(ParagraphBottomBorder);

impl ParagraphBottomBorder {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if !(2..=96).contains(&self.size_eighth_pt) || self.space_pt > 31 {
            return Err("段落下边框线宽需为 2 至 96 个八分之一磅，间距需为 0 至 31 磅".into());
        }
        if self.color.len() != 7
            || !self.color.starts_with('#')
            || !self.color.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
        {
            return Err("段落下边框颜色需为 #RRGGBB".into());
        }
        Ok(())
    }
}

/// Independently inheritable paragraph properties. Character measurements
/// use hundredths of a character. Zero and false are explicit overrides.
#[derive(Debug, Default, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct ParagraphLayout {
    pub id: String,
    pub name: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after_twips: Option<u16>,
    /// Word stores these in hundredths of a line alongside cached twips.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before_lines: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after_lines: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub line: Option<ParagraphLine>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bottom_border: Option<ParagraphBottomBorder>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub left_twips: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub right_twips: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub left_chars: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub right_chars: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub first_line_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub first_line_chars: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub hanging_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub hanging_chars: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub align: Option<ParagraphAlign>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub keep_next: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub keep_lines: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub snap_to_grid: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub widow_control: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub adjust_right_ind: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub text_alignment: Option<ParagraphTextAlignment>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub word_wrap: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub overflow_punct: Option<bool>,
    #[serde(
        default,
        rename = "autoSpaceDE",
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub auto_space_de: Option<bool>,
    #[serde(
        default,
        rename = "autoSpaceDN",
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub auto_space_dn: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub fill: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub tab_stops_twips: Option<Vec<u16>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub mark: Option<RunTypography>,
    /// Weight of the paragraph mark, independent of visible text runs.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub end_mark_bold: Option<bool>,
    /// The standalone manual page break's own run, independent of pPr/rPr.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub break_highlight: Option<super::RunHighlight>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub end_mark_italic: Option<bool>,
}
layout_object!(ParagraphLayout);

impl ParagraphLayout {
    pub(crate) fn validate_spacing(&self) -> Result<(), String> {
        if [
            self.before_twips,
            self.after_twips,
            self.before_lines,
            self.after_lines,
        ]
        .into_iter()
        .flatten()
        .any(|v| v > MAX_TWIPS)
        {
            return Err(format!("段前和段后间距需为 0 至 {MAX_TWIPS} 的整数"));
        }
        if let Some(line) = self.line {
            line.validate()?;
        }
        Ok(())
    }

    fn validate(&self) -> Result<(), String> {
        validate_layout_id(&self.id)?;
        validate_layout_name(&self.name)?;
        self.validate_spacing()?;
        let distances = [
            self.left_twips.map(i16::unsigned_abs),
            self.right_twips.map(i16::unsigned_abs),
            self.left_chars.map(i16::unsigned_abs),
            self.right_chars.map(i16::unsigned_abs),
            self.first_line_twips,
            self.first_line_chars,
            self.hanging_twips,
            self.hanging_chars,
        ];
        if distances.iter().flatten().any(|v| *v > MAX_TWIPS) {
            return Err(format!("段落版式「{}」的段距或缩进超出范围", self.name));
        }
        if (self.first_line_twips.is_some() || self.first_line_chars.is_some())
            && (self.hanging_twips.is_some() || self.hanging_chars.is_some())
        {
            return Err("首行缩进与悬挂缩进不能同时指定".into());
        }
        if let Some(border) = &self.bottom_border {
            border.validate()?;
        }
        if let Some(fill) = &self.fill {
            if fill != "none"
                && !(fill.len() == 7
                    && fill.starts_with('#')
                    && fill.bytes().skip(1).all(|b| b.is_ascii_hexdigit()))
            {
                return Err("段落底纹需为 #RRGGBB 或 none".into());
            }
        }
        if let Some(tabs) = &self.tab_stops_twips {
            if !(1..=32).contains(&tabs.len())
                || tabs.windows(2).any(|w| w[0] >= w[1])
                || tabs.iter().any(|v| *v > MAX_TWIPS)
            {
                return Err("需指定 1 至 32 个严格递增的制表位，范围为 0 至 31680 缇".into());
            }
        }
        if let Some(mark) = &self.mark {
            mark.validate()?;
        }
        let flags = [
            self.keep_next,
            self.keep_lines,
            self.snap_to_grid,
            self.widow_control,
            self.adjust_right_ind,
            self.word_wrap,
            self.overflow_punct,
            self.auto_space_de,
            self.auto_space_dn,
            self.end_mark_bold,
            self.end_mark_italic,
        ];
        if distances.iter().all(Option::is_none)
            && flags.iter().all(Option::is_none)
            && self.before_twips.is_none()
            && self.after_twips.is_none()
            && self.before_lines.is_none()
            && self.after_lines.is_none()
            && self.line.is_none()
            && self.bottom_border.is_none()
            && self.align.is_none()
            && self.text_alignment.is_none()
            && self.fill.is_none()
            && self.tab_stops_twips.is_none()
            && self.mark.is_none()
            && self.break_highlight.is_none()
        {
            return Err(format!("段落版式「{}」至少需指定一项属性", self.name));
        }
        Ok(())
    }
}

pub(super) fn deserialize_paragraph_layouts<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<ParagraphLayout>>, D::Error> {
    struct Layouts;
    impl<'de> Visitor<'de> for Layouts {
        type Value = Vec<ParagraphLayout>;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a bounded array of paragraph layouts")
        }

        fn visit_seq<A: serde::de::SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> Result<Self::Value, A::Error> {
            let mut layouts = Vec::new();
            while let Some(layout) = seq.next_element()? {
                layouts.push(layout);
                if layouts.len() > MAX_PARAGRAPH_LAYOUTS {
                    break;
                }
            }
            validate_list(&layouts).map_err(A::Error::custom)?;
            Ok(layouts)
        }
    }
    d.deserialize_seq(Layouts).map(Some)
}

fn validate_list(layouts: &[ParagraphLayout]) -> Result<(), String> {
    if !(1..=MAX_PARAGRAPH_LAYOUTS).contains(&layouts.len()) {
        return Err(format!(
            "段落版式需有 1 至 {MAX_PARAGRAPH_LAYOUTS} 项，无版式时请移除此属性"
        ));
    }
    let mut ids = HashSet::new();
    for layout in layouts {
        if !ids.insert(&layout.id) {
            return Err(format!("段落版式 ID 重复：{}", layout.id));
        }
    }
    Ok(())
}

impl StyleProfile {
    pub(crate) fn paragraph_layouts(&self) -> &[ParagraphLayout] {
        self.paragraph_layouts.as_deref().unwrap_or_default()
    }

    pub(crate) fn paragraph_layout(&self, id: &str) -> Result<&ParagraphLayout, String> {
        validate_layout_id(id)?;
        self.paragraph_layouts()
            .iter()
            .find(|l| l.id == id)
            .ok_or_else(|| format!("找不到段落版式「{id}」，请选择其他版式或恢复继承"))
    }

    // Keep cross-reference checks separate from deserialization so damaged
    // documents can be opened for repair without dropping authored properties.
    pub(crate) fn validate_layout_collections(&self) -> Result<(), String> {
        if let Some(layouts) = &self.paragraph_layouts {
            validate_list(layouts)?;
            for layout in layouts {
                layout.validate()?;
            }
        }
        super::validate_table_layouts(self.table_layouts.as_deref())?;
        validate_heading_layouts(self.layouts())
    }

    pub(crate) fn validate_layouts(&self) -> Result<(), String> {
        self.validate_layout_collections()?;
        if let Some(placement) = &self.picture_placement {
            placement.validate(self)?;
        }
        for heading in self.layouts() {
            if let Some(id) = &heading.paragraph_layout_ref {
                self.paragraph_layout(id)
                    .map_err(|e| format!("标题版式「{}」：{e}", heading.name))?;
            }
        }
        Ok(())
    }

    pub(crate) fn validate_layout_references(&self, blocks: &[DocBlock]) -> Result<(), String> {
        super::validate_table_references(self.table_layouts.as_deref(), blocks)?;
        let ids: HashSet<_> = self.paragraph_layouts().iter().map(|p| &p.id).collect();
        for block in blocks {
            if let DocBlock::Heading {
                level,
                layout_ref: Some(id),
                ..
            } = block
            {
                resolve_heading_layout(self.layouts(), *level, id)?;
            }
            let reference = if let DocBlock::Paragraph { layout_ref, .. }
            | DocBlock::PageBreak { layout_ref, .. } = block
            {
                layout_ref.as_ref()
            } else if let DocBlock::Image {
                layout: Some(layout),
                ..
            } = block
            {
                layout.paragraph_layout_ref.as_ref()
            } else {
                None
            };
            if let Some(id) = reference {
                validate_layout_id(id)?;
                if !ids.contains(id) {
                    return Err(format!("找不到段落版式「{id}」，请选择其他版式或恢复继承"));
                }
            }
        }
        Ok(())
    }
}
