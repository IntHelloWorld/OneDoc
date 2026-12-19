use super::outline::ParsedBodyElement;
use crate::models::StudioConversionDiagnostic;
use crate::ooxml::spec::W_NS;
use quick_xml::events::BytesStart;
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;

const OFFICE_NS: &[u8] = b"urn:schemas-microsoft-com:office:office";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    UnsupportedTypography,
    ConvertedEquation,
    OfficeMath,
    EmbeddedEquation,
    LinkedEquation,
    EmbeddedObject,
    LinkedObject,
}

impl Kind {
    fn warning(self) -> (&'static str, &'static str) {
        match self {
            Self::UnsupportedTypography => (
                "UNSUPPORTED_RUN_TYPOGRAPHY",
                "部分行内字体或间距超出可编辑范围，已忽略对应的局部属性。请核对排版。",
            ),
            Self::ConvertedEquation => (
                "LEGACY_EQUATION_CONVERTED",
                "旧版 MathType 公式已转为可编辑的 Word 原生公式。字体、宽度和基线可能变化，请核对排版。",
            ),
            Self::OfficeMath => (
                "COMPLEX_MATH_OMITTED",
                "此处的 Word 原生公式结构或位置暂不支持，已跳过公式，也不会将它转为普通文字。",
            ),
            Self::EmbeddedEquation => (
                "EMBEDDED_EQUATION_OMITTED",
                "此处的旧版公式（如 MathType）无法安全转换，已跳过公式，原有编号可能保留。",
            ),
            Self::LinkedEquation => (
                "LINKED_EQUATION_OMITTED",
                "链接的旧版公式不会导入可编辑正文，也不会读取链接目标。",
            ),
            Self::EmbeddedObject => (
                "EMBEDDED_OBJECT_OMITTED",
                "不支持的嵌入对象不会导入可编辑正文。",
            ),
            Self::LinkedObject => (
                "LINKED_OBJECT_OMITTED",
                "链接对象不会导入可编辑正文，也不会读取链接目标。",
            ),
        }
    }
}

// Inspect only declared XML metadata. Never resolve a link, open an embedded
// part or interpret a VML preview as evidence of an editable equation.
pub(super) fn classify(
    reader: &NsReader<&[u8]>,
    element: &BytesStart<'_>,
    local: &str,
) -> Result<Option<Kind>, String> {
    let in_namespace =
        |ns| reader.resolve_element(element.name()).0 == ResolveResult::Bound(Namespace(ns));
    let legacy = match local {
        "OLEObject" if in_namespace(OFFICE_NS) => true,
        "objectEmbed" | "objectLink" if in_namespace(W_NS.as_bytes()) => false,
        _ => return Ok(None),
    };
    let mut linked = local == "objectLink";
    let mut equation = false;
    for attr in element.attributes() {
        let attr = attr.map_err(|e| format!("无法解析对象属性: {e}"))?;
        let (binding, name) = reader.resolve_attribute(attr.key);
        let is_type = match (legacy, binding, name.as_ref()) {
            (true, ResolveResult::Unbound, b"Type") => true,
            (true, ResolveResult::Unbound, b"ProgID") => false,
            (false, ResolveResult::Bound(Namespace(ns)), b"progId") if ns == W_NS.as_bytes() => {
                false
            }
            _ => continue,
        };
        let value = attr
            .unescape_value()
            .map_err(|e| format!("无法解析对象属性值: {e}"))?;
        if is_type {
            linked = value.eq_ignore_ascii_case("Link");
        } else {
            equation = ["Equation.DSMT4", "Equation.3", "Equation.2"]
                .iter()
                .any(|id| value.eq_ignore_ascii_case(id));
        }
    }
    Ok(Some(match (equation, linked) {
        (true, true) => Kind::LinkedEquation,
        (true, false) => Kind::EmbeddedEquation,
        (false, true) => Kind::LinkedObject,
        (false, false) => Kind::EmbeddedObject,
    }))
}

struct Loss {
    kind: Kind,
    first_child: usize,
    first_odp: Option<usize>,
    last_child: usize,
    affected: usize,
}

/// Bound the review to one warning per kind. Count distinct affected body
/// children so a Math paragraph and its nested formula do not count twice.
#[derive(Default)]
pub(super) struct InlineLosses {
    in_body: bool,
    child: usize,
    next_odp: usize,
    current_odp: Option<usize>,
    losses: Vec<Loss>,
    pub(super) pending_native: bool,
    pub(super) pending_legacy: bool,
    pub(super) story_math: bool,
    pub(super) known_anchors: std::collections::HashMap<usize, usize>,
}

impl InlineLosses {
    pub(super) fn enter(&mut self, depth: usize, local: &str) {
        if depth == 1 {
            self.in_body = local == "body";
        } else if self.in_body && depth == 2 {
            self.child += 1;
            // Only direct paragraphs and tables consume source bookmarks.
            self.current_odp = matches!(local, "p" | "tbl").then(|| {
                let index = self.next_odp;
                self.next_odp += 1;
                index
            });
        }
    }

    pub(super) fn observe(
        &mut self,
        reader: &NsReader<&[u8]>,
        element: &BytesStart<'_>,
        local: &str,
    ) -> Result<(), String> {
        if !self.in_body || self.child == 0 {
            return Ok(());
        }
        let Some(kind) = classify(reader, element, local)? else {
            return Ok(());
        };
        self.record(kind);
        Ok(())
    }

    pub(super) fn record_anchor(&mut self, index: usize) {
        if let Some(odp) = self.current_odp {
            self.known_anchors.insert(index, odp);
        }
    }

    // A TOC field can begin after an equation and exclude its whole host
    // from the editable body. Only credit runs in the completed paragraph.
    pub(super) fn finish_paragraph(&mut self, index: usize, element: Option<&ParsedBodyElement>) {
        let native = std::mem::take(&mut self.pending_native);
        let legacy = std::mem::take(&mut self.pending_legacy);
        if !native && !legacy {
            return;
        }
        if matches!(element, Some(ParsedBodyElement::Paragraph(p)) if p.imports_math()) {
            if legacy {
                self.record(Kind::ConvertedEquation);
            }
            self.record_anchor(index);
        } else {
            if native {
                self.omitted_math();
            }
            if legacy {
                self.record(Kind::EmbeddedEquation);
            }
        }
    }

    pub(super) fn omitted_math(&mut self) {
        if self.in_body && self.child != 0 {
            self.record(Kind::OfficeMath);
        }
    }

    pub(super) fn record(&mut self, kind: Kind) {
        if let Some(loss) = self.losses.iter_mut().find(|l| l.kind == kind) {
            if loss.last_child != self.child {
                loss.last_child = self.child;
                loss.affected += 1;
            }
        } else {
            self.losses.push(Loss {
                kind,
                first_child: self.child,
                first_odp: self.current_odp,
                last_child: self.child,
                affected: 1,
            });
        }
    }

    pub(super) fn diagnostics(self) -> impl Iterator<Item = StudioConversionDiagnostic> {
        let story = self.story_math.then(|| StudioConversionDiagnostic {
            code: "HEADER_FOOTER_MATH_OMITTED".into(),
            severity: "warning".into(),
            category: "unsupported_construct".into(),
            message: "页眉或页脚包含 Word 原生公式，转为可编辑文档时不会导入这些公式。".into(),
            block_id: None,
            source_bookmark: None,
            detail: None,
        });
        self.losses
            .into_iter()
            .map(|loss| {
                let (code, message) = loss.kind.warning();
                let location = if loss.affected == 1 {
                    format!("正文第 {} 项", loss.first_child)
                } else {
                    format!(
                        "正文共 {} 项，首处在第 {} 项",
                        loss.affected, loss.first_child
                    )
                };
                StudioConversionDiagnostic {
                    code: code.to_string(),
                    severity: "warning".to_string(),
                    category: if loss.kind == Kind::ConvertedEquation {
                        "equation_conversion".to_string()
                    } else {
                        "unsupported_construct".to_string()
                    },
                    message: format!("{message}（{location}）"),
                    block_id: None,
                    source_bookmark: loss.first_odp.map(|i| format!("odp{i}")),
                    detail: None,
                }
            })
            .chain(story)
    }
}
