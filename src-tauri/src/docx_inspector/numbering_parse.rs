use crate::common::text::contains_cjk;
use crate::common::xml::{attr_val, local_name_str as local_name};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
#[derive(Default)]
pub(super) struct ParsedNumberingDef {
    abstract_levels: HashMap<(String, u8), (String, String)>,
    num_to_abstract: HashMap<String, String>,
    style_to_abstract: HashMap<String, Vec<(String, u8)>>,
}

impl ParsedNumberingDef {
    pub(super) fn abstract_id(&self, num_id: &str) -> Option<&str> {
        self.num_to_abstract.get(num_id).map(String::as_str)
    }

    pub(super) fn style_level(&self, num_id: &str, style_id: &str) -> Option<u8> {
        let abstract_id = self.abstract_id(num_id)?;
        self.style_to_abstract
            .get(style_id)?
            .iter()
            .rev()
            .find(|(id, _)| id == abstract_id)
            .map(|(_, level)| *level)
    }

    pub(super) fn resolve(&self, num_id: &str, ilvl: u8) -> Option<(&str, &str)> {
        let abs = self.num_to_abstract.get(num_id)?;
        let (fmt, text) = self.abstract_levels.get(&(abs.clone(), ilvl))?;
        Some((fmt.as_str(), text.as_str()))
    }

    pub(super) fn resolve_by_style_id(
        &self,
        style_id: &str,
    ) -> Option<(Option<String>, u8, String, String)> {
        // The importer historically uses the last definition for an unscoped lookup.
        let (abs, ilvl) = self.style_to_abstract.get(style_id)?.last()?;
        let num_id = self
            .num_to_abstract
            .iter()
            .filter(|(_, a)| *a == abs)
            .map(|(nid, _)| nid.clone())
            .min();
        let (fmt, text) = self
            .abstract_levels
            .get(&(abs.clone(), *ilvl))
            .cloned()
            .unwrap_or_default();
        Some((num_id, *ilvl, fmt, text))
    }
}

pub(super) fn parse_numbering_xml(xml: &str) -> ParsedNumberingDef {
    let mut def = ParsedNumberingDef::default();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_abs: Option<String> = None;
    let mut cur_ilvl: Option<u8> = None;
    let mut cur_fmt: Option<String> = None;
    let mut cur_lvl_text: Option<String> = None;
    let mut cur_pstyle: Option<String> = None;
    let mut cur_num: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "abstractNum" if is_start => {
                        cur_abs = attr_val(e, "w:abstractNumId");
                    }
                    "lvl" if is_start && cur_abs.is_some() => {
                        cur_ilvl = attr_val(e, "w:ilvl").and_then(|v| v.parse::<u8>().ok());
                        cur_fmt = None;
                        cur_lvl_text = None;
                        cur_pstyle = None;
                    }
                    "numFmt" if cur_ilvl.is_some() => {
                        cur_fmt = attr_val(e, "w:val");
                    }
                    "lvlText" if cur_ilvl.is_some() => {
                        cur_lvl_text = attr_val(e, "w:val");
                    }
                    "pStyle" if cur_ilvl.is_some() => {
                        cur_pstyle = attr_val(e, "w:val");
                    }
                    "num" if is_start => {
                        cur_num = attr_val(e, "w:numId");
                    }
                    "abstractNumId" if cur_num.is_some() => {
                        if let (Some(ref nid), Some(abs)) = (&cur_num, attr_val(e, "w:val")) {
                            def.num_to_abstract.insert(nid.clone(), abs);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "lvl" => {
                        if let (Some(ref abs), Some(ilvl)) = (&cur_abs, cur_ilvl.take()) {
                            let fmt = cur_fmt.take().unwrap_or_default();
                            let txt = cur_lvl_text.take().unwrap_or_default();
                            if let Some(ps) = cur_pstyle.take() {
                                def.style_to_abstract
                                    .entry(ps)
                                    .or_default()
                                    .push((abs.clone(), ilvl));
                            }
                            def.abstract_levels.insert((abs.clone(), ilvl), (fmt, txt));
                        }
                    }
                    "abstractNum" => {
                        cur_abs = None;
                        cur_ilvl = None;
                    }
                    "num" => cur_num = None,
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    def
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum NumberingPrefixKind {
    ChapterZh(char),                      // 第X章 / 第X篇 / 第X部
    ChapterArabic(char),                  // 第1章 / 第1篇 / 第1部
    SectionZh,                            // 第X节
    SectionArabic,                        // 第1节
    ZhDunhao,                             // 一、
    ZhParenFull,                          // （一）
    ZhParenHalf,                          // (一)
    MultiLevel4,                          // 1.1.1.1
    MultiLevel3,                          // 1.1.1
    MultiLevel2,                          // 1.1
    ArabicDot { sep: char, space: bool }, // 1. / 1. / 1、
    ArabicSpace,                          // 1 引言
    ArabicParenFull,                      // （1）
    ArabicParenHalf { space: bool },      // (1)
    CircledNum,                           // ①
}

impl NumberingPrefixKind {
    pub(super) fn to_pattern(&self, level: u8) -> Option<String> {
        let lvl = level.clamp(1, 4);
        match self {
            NumberingPrefixKind::ChapterZh(unit) => Some(format!("第{{zh{lvl}}}{unit} ")),
            NumberingPrefixKind::ChapterArabic(unit) => Some(format!("第{{n{lvl}}}{unit} ")),
            NumberingPrefixKind::SectionZh => Some(format!("第{{zh{lvl}}}节 ")),
            NumberingPrefixKind::SectionArabic => Some(format!("第{{n{lvl}}}节 ")),
            NumberingPrefixKind::ZhDunhao => Some(format!("{{zh{lvl}}}、")),
            NumberingPrefixKind::ZhParenFull => Some(format!("（{{zh{lvl}}}）")),
            NumberingPrefixKind::ZhParenHalf => Some(format!("({{zh{lvl}}})")),
            NumberingPrefixKind::MultiLevel4 => Some("{n1}.{n2}.{n3}.{n4} ".to_string()),
            NumberingPrefixKind::MultiLevel3 => Some("{n1}.{n2}.{n3} ".to_string()),
            NumberingPrefixKind::MultiLevel2 => Some("{n1}.{n2} ".to_string()),
            NumberingPrefixKind::ArabicDot { sep, space } => {
                if *space {
                    Some(format!("{{n{lvl}}}{sep} "))
                } else {
                    Some(format!("{{n{lvl}}}{sep}"))
                }
            }
            NumberingPrefixKind::ArabicSpace => Some(format!("{{n{lvl}}} ")),
            NumberingPrefixKind::ArabicParenFull => Some(format!("（{{n{lvl}}}）")),
            NumberingPrefixKind::ArabicParenHalf { space } => {
                if *space {
                    Some(format!("({{n{lvl}}}) "))
                } else {
                    Some(format!("({{n{lvl}}})"))
                }
            }
            NumberingPrefixKind::CircledNum => None,
        }
    }

    pub(super) fn natural_rank(&self, has_zh_top: bool, has_chapter: bool) -> f64 {
        match self {
            NumberingPrefixKind::ChapterZh(_) | NumberingPrefixKind::ChapterArabic(_) => 1.0,
            NumberingPrefixKind::ZhDunhao => 1.2,
            NumberingPrefixKind::SectionZh | NumberingPrefixKind::SectionArabic => 2.0,
            NumberingPrefixKind::MultiLevel2 => 2.0,
            NumberingPrefixKind::ZhParenFull | NumberingPrefixKind::ZhParenHalf => 2.2,
            NumberingPrefixKind::MultiLevel3 => 3.0,
            NumberingPrefixKind::ArabicDot { .. } | NumberingPrefixKind::ArabicSpace => {
                if has_zh_top {
                    3.0
                } else if has_chapter {
                    2.0
                } else {
                    1.0
                }
            }
            NumberingPrefixKind::MultiLevel4 => 4.0,
            NumberingPrefixKind::ArabicParenFull | NumberingPrefixKind::ArabicParenHalf { .. } => {
                4.0
            }
            NumberingPrefixKind::CircledNum => 4.5,
        }
    }
}

pub(super) fn is_zh_num_char(c: char) -> bool {
    matches!(
        c,
        '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十' | '百' | '零' | '〇'
    )
}

fn is_unit_or_false_positive_follow(c: char) -> bool {
    matches!(
        c,
        '年' | '月'
            | '日'
            | '时'
            | '分'
            | '秒'
            | '亿'
            | '万'
            | '千'
            | '百'
            | '元'
            | '倍'
            | '个'
            | '项'
            | '条'
            | '次'
            | '家'
            | '人'
            | '名'
            | '岁'
            | '米'
            | '吨'
            | '斤'
            | '%'
            | '％'
    )
}

pub(super) fn split_numbering_prefix(text: &str) -> Option<(NumberingPrefixKind, String, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let len = chars.len();

    let build_split = |kind: NumberingPrefixKind,
                       prefix_end: usize|
     -> Option<(NumberingPrefixKind, String, String)> {
        let mut split_at = prefix_end;
        while split_at < len && chars[split_at].is_whitespace() {
            split_at += 1;
        }
        if split_at >= len {
            return None;
        }
        let prefix: String = chars[..split_at].iter().collect();
        let rest: String = chars[split_at..].iter().collect();
        if rest.trim().is_empty() {
            return None;
        }
        Some((kind, prefix, rest))
    };

    // 1. 第X章 / 第X篇 / 第X部 / 第X节 (Chinese or Arabic)
    if chars[0] == '第' && len >= 4 {
        // Chinese numerals
        let mut i = 1;
        while i < len && i <= 4 && is_zh_num_char(chars[i]) {
            i += 1;
        }
        if i > 1 && i < len {
            let unit = chars[i];
            if matches!(unit, '章' | '篇' | '部') {
                return build_split(NumberingPrefixKind::ChapterZh(unit), i + 1);
            }
            if unit == '节' {
                return build_split(NumberingPrefixKind::SectionZh, i + 1);
            }
        }
        // Arabic numerals (1..99)
        let mut j = 1;
        while j < len && j <= 3 && chars[j].is_ascii_digit() {
            j += 1;
        }
        if j > 1 && j - 1 <= 2 && j < len {
            let unit = chars[j];
            if matches!(unit, '章' | '篇' | '部') {
                return build_split(NumberingPrefixKind::ChapterArabic(unit), j + 1);
            }
            if unit == '节' {
                return build_split(NumberingPrefixKind::SectionArabic, j + 1);
            }
        }
    }

    // 2. 一、 / 二、 / 十二、 (requires explicit 、 so "一带一路建设" NEVER matches)
    if is_zh_num_char(chars[0]) {
        let mut i = 0;
        while i < len && i < 3 && is_zh_num_char(chars[i]) {
            i += 1;
        }
        if i >= 1 && i < len && chars[i] == '、' {
            return build_split(NumberingPrefixKind::ZhDunhao, i + 1);
        }
    }

    // 3. （一） / （1） / (一) / (1)
    if (chars[0] == '（' || chars[0] == '(') && len >= 4 {
        let close_ch = if chars[0] == '（' { '）' } else { ')' };
        let is_full = chars[0] == '（';
        if let Some(close_rel) = chars[1..len.min(6)].iter().position(|&c| c == close_ch) {
            let inner = &chars[1..1 + close_rel];
            let after_idx = 1 + close_rel + 1;
            if !inner.is_empty() && after_idx < len {
                if inner.len() <= 3 && inner.iter().all(|&c| is_zh_num_char(c)) {
                    let kind = if is_full {
                        NumberingPrefixKind::ZhParenFull
                    } else {
                        NumberingPrefixKind::ZhParenHalf
                    };
                    return build_split(kind, after_idx);
                }
                if inner.len() <= 2 && inner.iter().all(|c| c.is_ascii_digit()) {
                    let has_space = chars
                        .get(after_idx)
                        .map(|c| c.is_whitespace())
                        .unwrap_or(false);
                    let kind = if is_full {
                        NumberingPrefixKind::ArabicParenFull
                    } else {
                        NumberingPrefixKind::ArabicParenHalf { space: has_space }
                    };
                    return build_split(kind, after_idx);
                }
            }
        }
    }

    // 4. Multi-level decimal: 1.1.1.1 / 1.1.1 / 1.1 / 1. / 1、 / 1 引言
    if chars[0].is_ascii_digit() {
        let mut idx = 0usize;
        let mut segments: Vec<usize> = Vec::new();
        while idx < len {
            let start = idx;
            while idx < len && chars[idx].is_ascii_digit() {
                idx += 1;
            }
            let digit_len = idx - start;
            if digit_len == 0 || digit_len > 2 {
                // Reject 3+ digit numbers like "2024年工作总结" or "1000..."
                return None;
            }
            let num_str: String = chars[start..idx].iter().collect();
            let val = num_str.parse::<usize>().ok()?;
            if val == 0 && segments.is_empty() {
                return None;
            }
            segments.push(val);
            if idx < len
                && (chars[idx] == '.' || chars[idx] == '．')
                && idx + 1 < len
                && chars[idx + 1].is_ascii_digit()
            {
                idx += 1;
                continue;
            }
            break;
        }

        if segments.len() >= 2 && segments.len() <= 4 && idx < len {
            let mut rest_idx = idx;
            if chars[rest_idx] == '.' || chars[rest_idx] == '．' {
                rest_idx += 1;
            }
            if rest_idx < len {
                let first_after = chars[rest_idx];
                if is_unit_or_false_positive_follow(first_after) {
                    return None;
                }
                let valid_sep = first_after.is_whitespace()
                    || contains_cjk(&first_after.to_string())
                    || first_after.is_ascii_alphabetic();
                if valid_sep {
                    let kind = match segments.len() {
                        2 => NumberingPrefixKind::MultiLevel2,
                        3 => NumberingPrefixKind::MultiLevel3,
                        _ => NumberingPrefixKind::MultiLevel4,
                    };
                    return build_split(kind, rest_idx);
                }
            }
        } else if segments.len() == 1 && idx < len {
            let sep = chars[idx];
            if matches!(sep, '.' | '．' | '、') {
                let after_idx = idx + 1;
                if after_idx < len {
                    let first_after = chars[after_idx];
                    if first_after.is_ascii_digit() {
                        return None;
                    }
                    let norm_sep = if sep == '．' { '.' } else { sep };
                    let has_space = first_after.is_whitespace();
                    return build_split(
                        NumberingPrefixKind::ArabicDot {
                            sep: norm_sep,
                            space: has_space,
                        },
                        after_idx,
                    );
                }
            } else if sep.is_whitespace() && segments[0] <= 30 && len <= 45 {
                let mut rest_idx = idx;
                while rest_idx < len && chars[rest_idx].is_whitespace() {
                    rest_idx += 1;
                }
                if rest_idx < len {
                    let next_ch = chars[rest_idx];
                    if !next_ch.is_ascii_digit()
                        && !is_unit_or_false_positive_follow(next_ch)
                        && (contains_cjk(&next_ch.to_string()) || next_ch.is_ascii_alphabetic())
                    {
                        return build_split(NumberingPrefixKind::ArabicSpace, idx);
                    }
                }
            }
        }
    }

    // 5. Circled numerals ①..⑳
    if ('\u{2460}'..='\u{2473}').contains(&chars[0]) && len >= 2 {
        return build_split(NumberingPrefixKind::CircledNum, 1);
    }

    None
}

pub(super) fn detect_numbering_prefix(text: &str) -> Option<NumberingPrefixKind> {
    split_numbering_prefix(text).map(|(kind, _, _)| kind)
}

pub(super) fn infer_numbering_kind_from_word_num(
    num_fmt: &str,
    lvl_text: &str,
) -> Option<NumberingPrefixKind> {
    let fmt = num_fmt.to_ascii_lowercase();
    let txt = lvl_text.trim();
    if txt.contains("章") {
        return Some(if fmt.contains("chinese") || fmt.contains("ideograph") {
            NumberingPrefixKind::ChapterZh('章')
        } else {
            NumberingPrefixKind::ChapterArabic('章')
        });
    }
    if txt.contains("节") {
        return Some(if fmt.contains("chinese") || fmt.contains("ideograph") {
            NumberingPrefixKind::SectionZh
        } else {
            NumberingPrefixKind::SectionArabic
        });
    }
    if fmt.contains("chinese") || fmt.contains("ideograph") {
        if txt.contains('、') {
            return Some(NumberingPrefixKind::ZhDunhao);
        }
        if txt.contains('（') && txt.contains('）') {
            return Some(NumberingPrefixKind::ZhParenFull);
        }
        if txt.contains('(') && txt.contains(')') {
            return Some(NumberingPrefixKind::ZhParenHalf);
        }
    }
    if fmt == "decimal" {
        let placeholder_cnt = txt.matches('%').count();
        if placeholder_cnt >= 4 {
            return Some(NumberingPrefixKind::MultiLevel4);
        }
        if placeholder_cnt == 3 {
            return Some(NumberingPrefixKind::MultiLevel3);
        }
        if placeholder_cnt == 2 {
            return Some(NumberingPrefixKind::MultiLevel2);
        }
        if txt.contains('（') && txt.contains('）') {
            return Some(NumberingPrefixKind::ArabicParenFull);
        }
        if txt.contains('(') && txt.contains(')') {
            return Some(NumberingPrefixKind::ArabicParenHalf { space: false });
        }
        if txt.contains('.') {
            return Some(NumberingPrefixKind::ArabicDot {
                sep: '.',
                space: true,
            });
        }
        if txt.contains('、') {
            return Some(NumberingPrefixKind::ArabicDot {
                sep: '、',
                space: false,
            });
        }
    }
    None
}
