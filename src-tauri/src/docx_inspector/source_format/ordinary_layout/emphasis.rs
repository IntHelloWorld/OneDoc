//! Replacing a source style with a role can activate a previously absent
//! switch. Inspect only the slots the unbound Word writer leaves inherited.
use super::{
    known, value, OrdinaryFormats, ParagraphLayout, RunTypography, ScriptEmphasis, StyleProfile,
    TextRun, Values,
};
use crate::models::TextStyleSpec;

#[derive(Clone, Copy)]
pub(super) struct OutputEmphasis {
    bold: (bool, bool),
    italic: (bool, bool),
    highlight: bool,
}

fn introduces_emphasis(
    inherited: (bool, bool),
    role: bool,
    ordinary: Option<bool>,
    script: Option<ScriptEmphasis>,
) -> bool {
    let (regular, complex) =
        ScriptEmphasis::word_switches(Some(ordinary.unwrap_or(role)), ordinary.is_some(), script);
    (inherited.0 && regular.is_none()) || (inherited.1 && complex.is_none())
}

impl OutputEmphasis {
    fn active_highlight(values: &Values) -> Result<bool, String> {
        match known(values, "highlight") {
            Some(color) => Ok(color != "none"),
            None if values.contains_key("highlight") => Err("导出样式的高亮属性重复或无效".into()),
            None => Ok(false),
        }
    }

    fn check(
        self,
        role: &TextStyleSpec,
        bold: Option<bool>,
        italic: Option<bool>,
        typography: Option<&RunTypography>,
    ) -> Result<(), String> {
        if self.highlight && typography.and_then(|t| t.highlight).is_none() {
            return Err("导出样式会为原本未设置的文字或段落标记引入高亮，无法无损转换".into());
        }
        if introduces_emphasis(
            self.bold,
            role.bold,
            bold,
            typography.and_then(|t| t.bold_cs),
        ) || introduces_emphasis(
            self.italic,
            role.italic,
            italic,
            typography.and_then(|t| t.italic_cs),
        ) {
            return Err(
                "导出样式会为原本未设置的文字或段落标记引入粗体或斜体，无法无损转换".into(),
            );
        }
        Ok(())
    }
}

impl OrdinaryFormats {
    pub(super) fn check_output_emphasis(
        &mut self,
        id: &str,
        level: Option<u8>,
        profile: &StyleProfile,
        props: &ParagraphLayout,
        runs: &[TextRun],
        page_break: bool,
    ) -> Result<(), String> {
        let Some(cache) = &mut self.output_emphasis else {
            return Ok(());
        };
        let mut inherited = if let Some(&existing) = cache.get(id) {
            existing
        } else {
            let values = self.styles.output_paragraph(id)?;
            let active = |key| value::<bool>(&values, key).map(|v| v == Some(true));
            let result = OutputEmphasis {
                bold: (active("bold")?, active("boldCs")?),
                italic: (active("italic")?, active("italicCs")?),
                highlight: OutputEmphasis::active_highlight(&values)?,
            };
            cache.insert(id.into(), result);
            result
        };
        if page_break {
            // A bare break emits no pPr. A styled break uses the role but
            // its run cannot borrow a reset belonging to the paragraph mark.
            if *props == ParagraphLayout::default() {
                inherited.highlight = OutputEmphasis::active_highlight(&self.defaults)?;
            }
            if inherited.highlight && props.break_highlight.is_none() {
                return Err("导出样式会为分页符引入高亮，无法无损转换".into());
            }
        }
        let t = &profile.typography;
        let role = [&t.body, &t.h1, &t.h2, &t.h3, &t.h4][usize::from(level.unwrap_or(0))];
        inherited.check(
            role,
            props.end_mark_bold,
            props.end_mark_italic,
            props.mark.as_ref(),
        )?;
        for run in runs.iter().filter(|r| r.math.is_none()) {
            inherited.check(role, run.bold, run.italic, run.typography.as_deref())?;
        }
        Ok(())
    }
}
