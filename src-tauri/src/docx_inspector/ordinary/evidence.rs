//! Separate the inventory from the importer. Unsupported children and
//! ambiguous ownership fail here even when the review parser accepts a subset.
use crate::common::xml::{attr_val, local_name_str};
use crate::models::DocBlock;
use quick_xml::{events::Event, Reader};
use std::collections::HashSet;

pub(super) fn check_relationships(xml: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    let mut ids = HashSet::new();
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == b"Relationship" => {
                if !ids.insert(attr_val(&e, "Id").ok_or("关系缺少标识")?) {
                    return Err("Word 关系标识重复".into());
                }
                if attr_val(&e, "TargetMode").is_some_and(|s| !s.eq_ignore_ascii_case("internal")) {
                    return Err("直接制模不支持外部关系".into());
                }
            }
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

#[derive(Default)]
pub(super) struct Evidence<'a> {
    pub runs: Vec<&'a str>,
    pub text: String,
    pub extent: Option<(u32, u32)>,
    pub image: Option<String>,
    pub grayscale: bool,
    pub bilevel: bool,
    pub breaks: usize,
    pub break_highlight: Option<crate::models::RunHighlight>,
    pub check_switches: bool,
    pub math: usize,
    pub outline: Option<u8>,
}

pub(super) fn inspect(xml: &str, table: bool) -> Result<Evidence<'_>, String> {
    let mut reader = Reader::from_str(xml);
    let mut facts = Evidence::default();
    let mut active_run = None;
    let mut in_text = false;
    let mut drawings = 0;
    let mut inline = 0;
    let mut blip_depth = None;
    let mut math_depth = 0usize;
    let mut depth = 0usize;
    let mut in_properties = false;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|e| e.to_string())?;
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let opens = matches!(event, Event::Start(_));
                let local = local_name_str(e.name().as_ref());
                depth += usize::from(opens);
                if math_depth > 0 {
                    continue;
                }
                match local.as_str() {
                    "p" if !table && depth > 1 => return Err("不支持嵌套段落".into()),
                    "tbl" if !table || depth > 1 => return Err("不支持嵌套表格".into()),
                    "sectPr" => return Err("暂不能无损保留原稿分节版式".into()),
                    "object" | "objectLink" | "objectEmbed" | "OLEObject" | "control" | "pict"
                    | "altChunk" | "sdt" | "txbxContent" | "AlternateContent" | "hyperlink"
                    | "sym" | "ins" | "del" | "moveFrom" | "moveTo" | "fldSimple" | "instrText"
                    | "fldChar" | "footnoteReference" | "endnoteReference" | "drawingCanvas"
                    | "anchor" | "chart" | "vanish" | "strike" | "dstrike" | "textEffect"
                    | "ruby" | "oMathPara" | "dataBinding" | "subDoc" | "contentPart"
                    | "commentReference" | "customXml" => {
                        return Err(format!("无法无损转换 {local}"))
                    }
                    "b" | "bCs" | "i" | "iCs" | "highlight" => facts.check_switches = true,
                    "pPr" if opens => in_properties = true,
                    "r" if opens => {
                        if (!table && depth != 2) || active_run.is_some() {
                            return Err("文字片段不在段落直属位置".into());
                        }
                        active_run = Some((start, facts.text.len()));
                    }
                    "oMath" if opens && !table => {
                        math_depth = depth;
                        facts.math += 1;
                    }
                    "outlineLvl" if in_properties => {
                        let level = attr_val(e, "val")
                            .and_then(|s| s.parse::<u8>().ok())
                            .ok_or("大纲级别无效")?;
                        facts.outline = match level {
                            0..=3 | 9 => Some(level),
                            _ => return Err("大纲级别超出可编辑范围".into()),
                        };
                    }
                    "br" if table && attr_val(e, "type").as_deref() == Some("page") => {
                        return Err("无法保留表内分页符".into())
                    }
                    "drawing" => drawings += 1,
                    "inline" => inline += 1,
                    "blip" => {
                        if facts.image.is_some() || attr_val(e, "link").is_some() {
                            return Err("不支持多图或链接图片".into());
                        }
                        facts.image = Some(attr_val(e, "embed").ok_or("图片关系缺失")?);
                        blip_depth = opens.then_some(depth);
                    }
                    "grayscl" | "biLevel" => {
                        if blip_depth != Some(depth - usize::from(opens)) || facts.bilevel {
                            return Err("不支持此图片效果顺序".into());
                        }
                        match local.as_str() {
                            "grayscl" if !facts.grayscale => facts.grayscale = true,
                            "biLevel" if attr_val(e, "thresh").as_deref() == Some("50000") => {
                                facts.bilevel = true
                            }
                            _ => return Err("无法保留图片效果参数".into()),
                        }
                    }
                    "lum" | "duotone" | "clrChange" | "clrRepl" | "alphaModFix" | "tint"
                    | "outerShdw" | "innerShdw" | "softEdge" | "blur" | "glow" | "tile" => {
                        return Err(format!("无法保留图片效果 {local}"))
                    }
                    "extent" => {
                        let dim = |name| {
                            attr_val(e, name)
                                .and_then(|s| s.parse::<u32>().ok())
                                .filter(|v| *v > 0)
                                .ok_or("图片尺寸非法")
                        };
                        if facts.extent.replace((dim("cx")?, dim("cy")?)).is_some() {
                            return Err("图片尺寸不唯一".into());
                        }
                    }
                    "srcRect" if e.attributes().next().is_some() => {
                        return Err("暂不支持裁剪图片".into())
                    }
                    "xfrm"
                        if ["rot", "flipH", "flipV"]
                            .iter()
                            .any(|k| attr_val(e, k).is_some()) =>
                    {
                        return Err("暂不支持旋转或翻转图片".into())
                    }
                    "t" if opens => in_text = true,
                    "tab" if !in_properties => facts.text.push('\t'),
                    "br" => match attr_val(e, "type").as_deref() {
                        Some("page") => facts.breaks += 1,
                        None | Some("textWrapping") => facts.text.push('\n'),
                        _ => return Err("暂不支持分栏符".into()),
                    },
                    "cr" => facts.text.push('\n'),
                    "noBreakHyphen" => facts.text.push('\u{2011}'),
                    "softHyphen" => facts.text.push('\u{ad}'),
                    "vertAlign" if attr_val(e, "val").as_deref() != Some("superscript") => {
                        return Err("暂不支持此上下标位置".into())
                    }
                    _ => {}
                }
            }
            Event::Text(t) if math_depth == 0 => {
                let s = t.unescape().map_err(|e| e.to_string())?;
                if in_text {
                    facts.text.push_str(&s);
                } else if !s.trim().is_empty() {
                    return Err("文字位于不支持的结构中".into());
                }
            }
            Event::End(e) => {
                if math_depth > 0 {
                    if depth == math_depth {
                        math_depth = 0;
                    }
                } else {
                    match e.local_name().as_ref() {
                        b"blip" => blip_depth = None,
                        b"t" => in_text = false,
                        b"pPr" => in_properties = false,
                        b"r" => {
                            let (from, count) = active_run.take().ok_or("缺少文字片段起点")?;
                            if facts.text.len() > count {
                                facts
                                    .runs
                                    .push(&xml[from..reader.buffer_position() as usize]);
                            }
                        }
                        _ => {}
                    }
                }
                depth -= 1;
            }
            Event::CData(_) | Event::DocType(_) => return Err("不支持的正文 XML 内容".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    let images = usize::from(facts.image.is_some());
    if drawings != images || inline != images || (images > 0 && (table || facts.extent.is_none())) {
        return Err("无法核对嵌入图片及其显示尺寸".into());
    }
    if images + facts.breaks > 1
        || ((images + facts.breaks) > 0 && (!facts.text.is_empty() || facts.math != 0))
    {
        return Err("同段混合图片、分页或文字无法无损转换".into());
    }
    Ok(facts)
}

// A generated TOC may span multiple source paragraphs. Only replace its
// cache, never independent text before the field or after the closing mark.
pub(super) fn contents(
    group: &[(String, String)],
    id: String,
    prior: &mut Vec<String>,
) -> Result<DocBlock, String> {
    let mut cached = String::new();
    let mut depth = 0usize;
    let mut instruction = String::new();
    let mut result = false;
    let mut complete = false;
    let mut title = String::new();
    let mut title_complete = false;
    for (kind, xml) in group {
        if !matches!(kind.as_str(), "p" | "sdt") {
            return Err("目录包含不支持的正文对象".into());
        }
        let mut reader = Reader::from_str(xml);
        let mut text = false;
        let mut instr = false;
        let mut in_para = false;
        let mut in_properties = false;
        loop {
            let event = reader.read_event().map_err(|e| e.to_string())?;
            match &event {
                Event::Start(e) | Event::Empty(e) => match e.local_name().as_ref() {
                    b"p" => {
                        if complete || in_para || matches!(event, Event::Empty(_)) {
                            return Err("目录域外含独立段落".into());
                        }
                        in_para = true;
                    }
                    b"pPr" => in_properties = matches!(event, Event::Start(_)),
                    b"pBdr" => return Err("自动目录不能保留独立段落边框".into()),
                    b"spacing"
                        if in_properties
                            && (attr_val(e, "beforeLines").is_some()
                                || attr_val(e, "afterLines").is_some()) =>
                    {
                        return Err("自动目录不能保留按行设置的段距".into())
                    }
                    b"highlight" => return Err("自动目录不能保留独立高亮设置".into()),
                    b"tab" if !in_properties && depth > 0 && result => cached.push('\t'),
                    b"tab" if !in_properties && (depth == 0 || !result) => {
                        return Err("目录域外含制表符".into())
                    }
                    b"fldChar" if !in_para || (!title_complete && !title.is_empty()) => {
                        return Err("目录标题与域必须分段".into())
                    }
                    b"fldChar" => match attr_val(e, "fldCharType").as_deref() {
                        Some("begin") if !complete && (depth == 0 || result) => depth += 1,
                        Some("separate") if depth > 1 => {}
                        Some("separate") if depth == 1 && !result => result = true,
                        Some("end") if depth > 0 && result => {
                            depth -= 1;
                            complete = depth == 0;
                        }
                        _ => return Err("目录域边界不完整".into()),
                    },
                    b"t" => text = matches!(event, Event::Start(_)),
                    b"instrText" => instr = matches!(event, Event::Start(_)),
                    b"sectPr" | b"tbl" | b"drawing" | b"object" | b"br" | b"pict" | b"altChunk"
                    | b"fldSimple" | b"oMath" | b"dataBinding" | b"cr" | b"sym"
                    | b"footnoteReference" | b"endnoteReference" | b"del" | b"ins"
                    | b"noBreakHyphen" | b"softHyphen" => return Err("目录中包含独立内容".into()),
                    _ => {}
                },
                Event::Text(t) => {
                    let s = t.unescape().map_err(|e| e.to_string())?;
                    if instr && depth == 1 && !result {
                        instruction.push_str(&s);
                    }
                    if text && result && depth > 0 {
                        cached.push_str(&s);
                    }
                    if text && (depth == 0 || !result) {
                        if kind == "sdt" && in_para && !title_complete && depth == 0 && !complete {
                            title.push_str(&s);
                        } else {
                            return Err("目录域外含独立文字".into());
                        }
                    }
                }
                Event::End(e) if e.local_name().as_ref() == b"p" => {
                    if !cached.trim().is_empty() {
                        prior.push(std::mem::take(&mut cached));
                    }
                    cached.clear();
                    if !complete && depth == 0 {
                        if title_complete || title.trim().is_empty() {
                            return Err("目录开始前含独立段落".into());
                        }
                        title_complete = true;
                    }
                    in_para = false;
                }
                Event::End(e) if e.local_name().as_ref() == b"pPr" => in_properties = false,
                Event::CData(_) | Event::DocType(_) => return Err("不支持的目录 XML 内容".into()),
                Event::End(e) if e.local_name().as_ref() == b"t" => text = false,
                Event::End(e) if e.local_name().as_ref() == b"instrText" => instr = false,
                Event::Eof => break,
                _ => {}
            }
        }
    }
    let mut words = instruction.split_whitespace();
    if !complete || depth != 0 || !words.next().is_some_and(|v| v.eq_ignore_ascii_case("TOC")) {
        return Err("无法验证目录域".into());
    }
    let mut max_level = None;
    while let Some(switch) = words.next() {
        match switch {
            "\\o" => {
                let range = words.next().ok_or("目录缺少级别")?.trim_matches('"');
                max_level = Some(
                    range
                        .strip_prefix("1-")
                        .and_then(|s| s.parse::<u8>().ok())
                        .filter(|n| (1..=4).contains(n))
                        .ok_or("不支持此目录级别")?,
                );
            }
            "\\h" | "\\z" | "\\u" => {}
            _ => return Err(format!("无法保留目录参数 {switch}")),
        }
    }
    Ok(DocBlock::Toc {
        id,
        title: (!title.is_empty()).then_some(title),
        max_level,
    })
}
