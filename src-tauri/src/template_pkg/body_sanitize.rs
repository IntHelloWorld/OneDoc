use super::xml_sanitize::{
    classify_field, collect_attrs, handle_fld_simple_action, is_unsafe_link_target,
    is_wps_alternate_choice, push_diag, should_skip_settings_subtree_tag, should_skip_subtree_tag,
    strip_fields_pass, strip_hidden_vanish_pass, write_ev, FieldAction,
};
use crate::common::xml::{attr_val, local_name_bytes, local_name_str};
use crate::models::TemplateFieldDiagnostic;
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

pub const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub const VML_OFFICE_NS: &str = "urn:schemas-microsoft-com:office:office";
pub const DGM_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/diagram";

#[derive(Debug, Clone, Default)]
pub struct XmlNsStack {
    frames: Vec<HashMap<String, String>>,
}

impl XmlNsStack {
    pub fn from_root_attrs(attrs: &[(String, String)]) -> Self {
        let mut base = HashMap::new();
        for (k, v) in attrs {
            if k == "xmlns" {
                base.insert(String::new(), v.clone());
            } else if let Some(prefix) = k.strip_prefix("xmlns:") {
                base.insert(prefix.to_string(), v.clone());
            }
        }
        Self { frames: vec![base] }
    }

    pub fn push_from_element(&mut self, e: &BytesStart<'_>) {
        let mut frame = HashMap::new();
        for attr in e.attributes().flatten() {
            let k = String::from_utf8_lossy(attr.key.as_ref());
            if k == "xmlns" {
                frame.insert(
                    String::new(),
                    String::from_utf8_lossy(&attr.value).to_string(),
                );
            } else if let Some(prefix) = k.strip_prefix("xmlns:") {
                frame.insert(
                    prefix.to_string(),
                    String::from_utf8_lossy(&attr.value).to_string(),
                );
            }
        }
        self.frames.push(frame);
    }

    pub fn pop(&mut self) {
        if self.frames.len() > 1 {
            self.frames.pop();
        }
    }

    pub fn resolve_prefix(&self, prefix: &str) -> Option<&str> {
        for frame in self.frames.iter().rev() {
            if let Some(uri) = frame.get(prefix) {
                return Some(uri.as_str());
            }
        }
        None
    }

    /// Resolves `(resolved_ns_or_implicit, local_name)` for an attribute on element `e`.
    /// Unprefixed XML attributes belong to no namespace (`None`).
    /// Declared prefixes always honor the active `xmlns:*` binding.
    /// Undeclared `"r"`/`"o"` prefixes in isolated fragments fall back to OOXML defaults.
    pub fn resolve_attr_on_empty_or_top<'a>(
        &self,
        qname: &'a str,
        extra_frame: Option<&HashMap<String, String>>,
    ) -> (Option<String>, &'a str) {
        let Some((prefix, local)) = qname.split_once(':') else {
            return (None, qname);
        };
        if let Some(uri) = extra_frame.and_then(|f| f.get(prefix)) {
            return (Some(uri.clone()), local);
        }
        if let Some(uri) = self.resolve_prefix(prefix) {
            return (Some(uri.to_string()), local);
        }
        match prefix {
            "r" => (Some(REL_NS.to_string()), local),
            "o" => (Some(VML_OFFICE_NS.to_string()), local),
            _ => (None, local),
        }
    }

    pub fn collect_rel_attrs(
        &self,
        e: &BytesStart<'_>,
        is_empty: bool,
    ) -> Vec<(&'static str, String)> {
        let extra = if is_empty {
            let mut map = HashMap::new();
            for attr in e.attributes().flatten() {
                let k = String::from_utf8_lossy(attr.key.as_ref());
                if let Some(prefix) = k.strip_prefix("xmlns:") {
                    map.insert(
                        prefix.to_string(),
                        String::from_utf8_lossy(&attr.value).to_string(),
                    );
                }
            }
            Some(map)
        } else {
            None
        };

        let mut out = Vec::new();
        for attr in e.attributes().flatten() {
            let k = String::from_utf8_lossy(attr.key.as_ref());
            if k == "xmlns" || k.starts_with("xmlns:") {
                continue;
            }
            let (ns, local) = self.resolve_attr_on_empty_or_top(&k, extra.as_ref());
            let val = String::from_utf8_lossy(&attr.value).to_string();
            match (ns.as_deref(), local) {
                (Some(REL_NS), "id") => out.push(("r:id", val)),
                (Some(REL_NS), "embed") => out.push(("r:embed", val)),
                (Some(REL_NS), "link") => out.push(("r:link", val)),
                (Some(REL_NS), "dm") => out.push(("r:dm", val)),
                (Some(REL_NS), "lo") => out.push(("r:lo", val)),
                (Some(REL_NS), "qs") => out.push(("r:qs", val)),
                (Some(REL_NS), "cs") => out.push(("r:cs", val)),
                (Some(VML_OFFICE_NS), "relid") => out.push(("o:relid", val)),
                _ => {}
            }
        }
        out
    }

    pub fn is_dgm_rel_ids(&self, e: &BytesStart<'_>, is_empty: bool) -> bool {
        let name_binding = e.name();
        let name = String::from_utf8_lossy(name_binding.as_ref());
        let (prefix, local) = match name.split_once(':') {
            Some((p, l)) => (p, l),
            None => ("", name.as_ref()),
        };
        if local != "relIds" {
            return false;
        }
        if is_empty {
            for attr in e.attributes().flatten() {
                let k = String::from_utf8_lossy(attr.key.as_ref());
                let matched =
                    (prefix.is_empty() && k == "xmlns") || k.strip_prefix("xmlns:") == Some(prefix);
                if matched {
                    return String::from_utf8_lossy(&attr.value) == DGM_NS;
                }
            }
        }
        if let Some(uri) = self.resolve_prefix(prefix) {
            return uri == DGM_NS;
        }
        prefix == "dgm"
    }
}

pub fn collect_referenced_rids_ns(xml: &str, root_xmlns: &[(String, String)]) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut ns_stack = XmlNsStack::from_root_attrs(root_xmlns);

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                ns_stack.push_from_element(e);
                for (_, val) in ns_stack.collect_rel_attrs(e, false) {
                    if !val.is_empty() {
                        out.insert(val);
                    }
                }
            }
            Ok(Event::Empty(ref e)) => {
                for (_, val) in ns_stack.collect_rel_attrs(e, true) {
                    if !val.is_empty() {
                        out.insert(val);
                    }
                }
            }
            Ok(Event::End(_)) => ns_stack.pop(),
            _ => {}
        }
        buf.clear();
    }

    out
}

pub fn collect_bookmark_names(xml: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"bookmarkStart" {
                    if let Some(name) = attr_val(e, "w:name") {
                        let trimmed = name.trim();
                        if !trimmed.is_empty() {
                            out.insert(trimmed.to_string());
                        }
                    }
                }
            }
            _ => {}
        }
        buf.clear();
    }
    out
}

pub struct StorySanitizeContext<'a> {
    pub part_name: &'a str,
    pub is_fragment: bool,
    pub root_xmlns: &'a [(String, String)],
    pub unsafe_rids: &'a HashSet<String>,
    pub smartart_rids: &'a HashSet<String>,
    pub surviving_bookmarks: &'a HashSet<String>,
    pub removed_body_bookmarks: &'a HashSet<String>,
    pub strip_dangling_footnotes: bool,
    pub strip_stale_fields: bool,
    pub strip_wps_custom_data: bool,
    pub strip_hidden_vanish: bool,
}

#[derive(Debug, Clone)]
enum ElemAction {
    Emit,
    SkipSubtree,
    UnwrapTag,
}

fn check_container_attrs(
    ns_stack: &XmlNsStack,
    e: &BytesStart<'_>,
    is_empty: bool,
    ctx: &StorySanitizeContext<'_>,
    has_unsafe: &mut bool,
    is_smartart: &mut bool,
) {
    if ns_stack.is_dgm_rel_ids(e, is_empty) {
        *is_smartart = true;
    }
    for (kind, val) in ns_stack.collect_rel_attrs(e, is_empty) {
        let is_sa_attr = matches!(kind, "r:dm" | "r:lo" | "r:qs" | "r:cs");
        if ctx.smartart_rids.contains(&val) || (is_sa_attr && ctx.unsafe_rids.contains(&val)) {
            *is_smartart = true;
            *has_unsafe = true;
        } else if ctx.unsafe_rids.contains(&val) {
            *has_unsafe = true;
        }
    }
}

fn emit_smartart_diag(
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) {
    warnings.push(format!(
        "安全清理：已从 {} 剥离 SmartArt/图示容器",
        ctx.part_name
    ));
    push_diag(
        diags,
        diag_seen,
        "smartart_stripped",
        "warning",
        format!("已从 {} 剥离不兼容的 SmartArt 图示", ctx.part_name),
        ctx.part_name,
        None,
    );
}

fn strip_unsafe_containers_pass(
    xml: &str,
    ctx: &StorySanitizeContext<'_>,
    handle_alt_containers: bool,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) -> Result<String, String> {
    if !handle_alt_containers && ctx.unsafe_rids.is_empty() && ctx.smartart_rids.is_empty() {
        return Ok(xml.to_string());
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut ns_stack = XmlNsStack::from_root_attrs(ctx.root_xmlns);

    let mut alt_depth = 0usize;
    let mut alt_buf: Vec<u8> = Vec::new();
    let mut alt_is_smartart = false;

    let mut draw_depth = 0usize;
    let mut draw_buf: Vec<u8> = Vec::new();
    let mut draw_has_unsafe = false;
    let mut draw_is_smartart = false;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                ns_stack.push_from_element(e);
                let local = local_name_str(e.name().as_ref());
                if handle_alt_containers
                    && alt_depth == 0
                    && draw_depth == 0
                    && !ctx.strip_wps_custom_data
                    && local == "AlternateContent"
                {
                    alt_depth = 1;
                    alt_buf.clear();
                    alt_is_smartart = false;
                    let mut tmp_unsafe = false;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        false,
                        ctx,
                        &mut tmp_unsafe,
                        &mut alt_is_smartart,
                    );
                    write_ev(&mut alt_buf, Event::Start(e.to_owned()))?;
                } else if alt_depth > 0 {
                    alt_depth += 1;
                    let mut tmp_unsafe = false;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        false,
                        ctx,
                        &mut tmp_unsafe,
                        &mut alt_is_smartart,
                    );
                    write_ev(&mut alt_buf, Event::Start(e.to_owned()))?;
                } else if draw_depth == 0 && matches!(local.as_str(), "drawing" | "pict") {
                    draw_depth = 1;
                    draw_buf.clear();
                    draw_has_unsafe = false;
                    draw_is_smartart = false;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        false,
                        ctx,
                        &mut draw_has_unsafe,
                        &mut draw_is_smartart,
                    );
                    write_ev(&mut draw_buf, Event::Start(e.to_owned()))?;
                } else if draw_depth > 0 {
                    draw_depth += 1;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        false,
                        ctx,
                        &mut draw_has_unsafe,
                        &mut draw_is_smartart,
                    );
                    write_ev(&mut draw_buf, Event::Start(e.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Start(e.to_owned()))?;
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if alt_depth > 0 {
                    let mut tmp_unsafe = false;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        true,
                        ctx,
                        &mut tmp_unsafe,
                        &mut alt_is_smartart,
                    );
                    write_ev(&mut alt_buf, Event::Empty(e.to_owned()))?;
                } else if draw_depth > 0 {
                    check_container_attrs(
                        &ns_stack,
                        e,
                        true,
                        ctx,
                        &mut draw_has_unsafe,
                        &mut draw_is_smartart,
                    );
                    write_ev(&mut draw_buf, Event::Empty(e.to_owned()))?;
                } else if matches!(local.as_str(), "drawing" | "pict") {
                    let mut empty_unsafe = false;
                    let mut empty_sa = false;
                    check_container_attrs(
                        &ns_stack,
                        e,
                        true,
                        ctx,
                        &mut empty_unsafe,
                        &mut empty_sa,
                    );
                    if empty_sa {
                        emit_smartart_diag(ctx, warnings, diags, diag_seen);
                    } else if !empty_unsafe {
                        write_ev(&mut out, Event::Empty(e.to_owned()))?;
                    }
                } else {
                    write_ev(&mut out, Event::Empty(e.to_owned()))?;
                }
            }
            Event::End(ref e) => {
                ns_stack.pop();
                if alt_depth > 0 {
                    write_ev(&mut alt_buf, Event::End(e.to_owned()))?;
                    alt_depth -= 1;
                    if alt_depth == 0 {
                        if alt_is_smartart {
                            emit_smartart_diag(ctx, warnings, diags, diag_seen);
                        } else {
                            let inner_xml = String::from_utf8(std::mem::take(&mut alt_buf))
                                .map_err(|err| format!("模板 XML UTF-8 编码错误: {err}"))?;
                            let cleaned = strip_unsafe_containers_pass(
                                &inner_xml, ctx, false, warnings, diags, diag_seen,
                            )?;
                            out.extend_from_slice(cleaned.as_bytes());
                        }
                        alt_buf.clear();
                    }
                } else if draw_depth > 0 {
                    write_ev(&mut draw_buf, Event::End(e.to_owned()))?;
                    draw_depth -= 1;
                    if draw_depth == 0 {
                        if draw_is_smartart {
                            emit_smartart_diag(ctx, warnings, diags, diag_seen);
                        } else if !draw_has_unsafe {
                            out.extend_from_slice(&draw_buf);
                        }
                        draw_buf.clear();
                    }
                } else {
                    write_ev(&mut out, Event::End(e.to_owned()))?;
                }
            }
            other => {
                if alt_depth > 0 {
                    write_ev(&mut alt_buf, other.into_owned())?;
                } else if draw_depth > 0 {
                    write_ev(&mut draw_buf, other.into_owned())?;
                } else {
                    write_ev(&mut out, other.into_owned())?;
                }
            }
        }
        buf.clear();
    }

    if !alt_buf.is_empty() && !alt_is_smartart {
        out.extend_from_slice(&alt_buf);
    }
    if !draw_buf.is_empty() && !draw_has_unsafe && !draw_is_smartart {
        out.extend_from_slice(&draw_buf);
    }

    String::from_utf8(out).map_err(|e| format!("模板 XML UTF-8 编码错误: {e}"))
}

fn start_with_attrs(name: &[u8], attrs: &[(String, String)]) -> BytesStart<'static> {
    let tag = String::from_utf8_lossy(name).to_string();
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        if v.contains('"') {
            let safe = v.replace('"', "&quot;");
            el.push_attribute((k.as_bytes(), safe.as_bytes()));
        } else {
            el.push_attribute((k.as_bytes(), v.as_bytes()));
        }
    }
    el
}

fn references_unsafe_rid_ns(
    ns_stack: &XmlNsStack,
    e: &BytesStart<'_>,
    is_empty: bool,
    unsafe_rids: &HashSet<String>,
) -> bool {
    if unsafe_rids.is_empty() {
        return false;
    }
    ns_stack
        .collect_rel_attrs(e, is_empty)
        .into_iter()
        .any(|(_, val)| unsafe_rids.contains(&val))
}

fn is_dangling_footnote_tag(local: &str) -> bool {
    matches!(
        local,
        "footnoteReference" | "endnoteReference" | "footnoteRef" | "endnoteRef"
    )
}

fn record_dangling_footnote(
    local: &str,
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) {
    warnings.push(format!(
        "安全清理：已从 {} 剥离悬空脚注/尾注引用 ({local})",
        ctx.part_name
    ));
    push_diag(
        diags,
        diag_seen,
        "dangling_footnote_stripped",
        "warning",
        format!(
            "未保留 footnotes/endnotes 部件，已剥离 {} 中的悬空 {local} 引用",
            ctx.part_name
        ),
        ctx.part_name,
        Some(local.to_string()),
    );
}

pub fn sanitize_story_xml(
    xml: &str,
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
) -> Result<String, String> {
    let mut diag_seen = HashSet::new();
    let field_clean = strip_fields_pass(xml, ctx, warnings, diags, &mut diag_seen)?;
    let vanish_clean = if ctx.strip_hidden_vanish {
        strip_hidden_vanish_pass(&field_clean, ctx, warnings, diags, &mut diag_seen)?
    } else {
        field_clean
    };
    let media_clean =
        strip_unsafe_containers_pass(&vanish_clean, ctx, true, warnings, diags, &mut diag_seen)?;

    let mut reader = Reader::from_str(&media_clean);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut stack: Vec<ElemAction> = Vec::new();
    let mut skip_depth = 0usize;
    let mut ns_stack = XmlNsStack::from_root_attrs(ctx.root_xmlns);

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 校验失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                ns_stack.push_from_element(e);
                if skip_depth > 0 {
                    skip_depth += 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if should_skip_subtree_tag(&local)
                    || (ctx.strip_wps_custom_data
                        && (is_wps_alternate_choice(e) || should_skip_settings_subtree_tag(&local)))
                {
                    if ctx.strip_wps_custom_data && local == "docVars" {
                        warnings.push(
                            "安全清理：已从 word/settings.xml 剥离隐藏文档变量 (w:docVars)"
                                .to_string(),
                        );
                    }
                    skip_depth = 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                if ctx.strip_dangling_footnotes && is_dangling_footnote_tag(&local) {
                    record_dangling_footnote(&local, ctx, warnings, diags, &mut diag_seen);
                    skip_depth = 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                if local == "fldSimple" {
                    let instr = attr_val(e, "w:instr").unwrap_or_default();
                    let action = classify_field(&instr, ctx);
                    if !matches!(action, FieldAction::Keep) {
                        handle_fld_simple_action(
                            action,
                            &instr,
                            ctx,
                            warnings,
                            diags,
                            &mut diag_seen,
                        );
                        skip_depth = 1;
                        stack.push(ElemAction::SkipSubtree);
                        buf.clear();
                        continue;
                    }
                }
                if matches!(
                    local.as_str(),
                    "drawing"
                        | "pict"
                        | "blip"
                        | "imagedata"
                        | "headerReference"
                        | "footerReference"
                ) && references_unsafe_rid_ns(&ns_stack, e, false, ctx.unsafe_rids)
                {
                    skip_depth = 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                if local == "ins"
                    || (ctx.strip_wps_custom_data
                        && matches!(local.as_str(), "AlternateContent" | "Fallback"))
                {
                    stack.push(ElemAction::UnwrapTag);
                    buf.clear();
                    continue;
                }
                if local == "hyperlink" {
                    let unsafe_rid = references_unsafe_rid_ns(&ns_stack, e, false, ctx.unsafe_rids);
                    let anchor_opt = attr_val(e, "w:anchor");
                    let unsafe_anchor = anchor_opt.as_deref().is_some_and(is_unsafe_link_target);
                    let dangling_anchor = ctx.strip_stale_fields
                        && anchor_opt
                            .as_deref()
                            .map(str::trim)
                            .filter(|a| !a.is_empty())
                            .is_some_and(|a| !ctx.surviving_bookmarks.contains(a));
                    if dangling_anchor {
                        if let Some(a) = anchor_opt.as_deref().map(str::trim) {
                            warnings
                                .push(format!("固定区清理：已解除指向缺失书签的内部超链接 ({a})"));
                            push_diag(
                                diags,
                                &mut diag_seen,
                                "dangling_hyperlink_anchor",
                                "warning",
                                format!(
                                    "已解除 {} 中指向不存在或已移除书签 \"{a}\" 的超链接",
                                    ctx.part_name
                                ),
                                ctx.part_name,
                                Some(a.to_string()),
                            );
                        }
                    }
                    if unsafe_rid || unsafe_anchor || dangling_anchor {
                        stack.push(ElemAction::UnwrapTag);
                        buf.clear();
                        continue;
                    }
                }

                stack.push(ElemAction::Emit);
                let attrs = collect_attrs(e, ctx.strip_wps_custom_data);
                let clean_el = start_with_attrs(e.name().as_ref(), &attrs);
                writer
                    .write_event(Event::Start(clean_el))
                    .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
            }
            Event::Empty(ref e) => {
                if skip_depth > 0 {
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if should_skip_subtree_tag(&local)
                    || (ctx.strip_wps_custom_data
                        && (is_wps_alternate_choice(e) || should_skip_settings_subtree_tag(&local)))
                {
                    if ctx.strip_wps_custom_data && local == "docVars" {
                        warnings.push(
                            "安全清理：已从 word/settings.xml 剥离隐藏文档变量 (w:docVars)"
                                .to_string(),
                        );
                    }
                    buf.clear();
                    continue;
                }
                if ctx.strip_dangling_footnotes && is_dangling_footnote_tag(&local) {
                    record_dangling_footnote(&local, ctx, warnings, diags, &mut diag_seen);
                    buf.clear();
                    continue;
                }
                if local == "fldSimple" {
                    let instr = attr_val(e, "w:instr").unwrap_or_default();
                    let action = classify_field(&instr, ctx);
                    if !matches!(action, FieldAction::Keep) {
                        handle_fld_simple_action(
                            action,
                            &instr,
                            ctx,
                            warnings,
                            diags,
                            &mut diag_seen,
                        );
                        buf.clear();
                        continue;
                    }
                }
                if matches!(
                    local.as_str(),
                    "blip"
                        | "imagedata"
                        | "drawing"
                        | "pict"
                        | "headerReference"
                        | "footerReference"
                ) && references_unsafe_rid_ns(&ns_stack, e, true, ctx.unsafe_rids)
                {
                    buf.clear();
                    continue;
                }
                let attrs = collect_attrs(e, ctx.strip_wps_custom_data);
                let clean_el = start_with_attrs(e.name().as_ref(), &attrs);
                writer
                    .write_event(Event::Empty(clean_el))
                    .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
            }
            Event::End(ref e) => {
                ns_stack.pop();
                let action = stack.pop().unwrap_or(ElemAction::Emit);
                match action {
                    ElemAction::SkipSubtree => skip_depth = skip_depth.saturating_sub(1),
                    ElemAction::UnwrapTag => {}
                    ElemAction::Emit => {
                        let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                        writer
                            .write_event(Event::End(BytesEnd::new(tag)))
                            .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                    }
                }
            }
            Event::Text(ref t) => {
                if skip_depth == 0 {
                    writer
                        .write_event(Event::Text(t.to_owned()))
                        .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                }
            }
            Event::CData(ref c) => {
                if skip_depth == 0 {
                    writer
                        .write_event(Event::CData(c.to_owned()))
                        .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                }
            }
            Event::Decl(_) => {
                if !ctx.is_fragment {
                    writer
                        .write_event(Event::Text(BytesText::from_escaped(
                            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
                        )))
                        .map_err(|err| format!("写入 XML 声明失败: {err}"))?;
                }
            }
            Event::Comment(_) | Event::PI(_) | Event::DocType(_) => {}
        }
        buf.clear();
    }

    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("清理后 XML 非合法 UTF-8: {e}"))
}
