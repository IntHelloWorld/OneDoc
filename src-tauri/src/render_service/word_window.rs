//! A single read-only, locked, paginated document in the worker's own STA.
//! The path is a private UUID issued by the dispatcher for one immutable
//! Studio source. A different path cannot inherit any prior evidence.
use super::{DocCloseGuard, OfficeComHost, RenderMarkupMode, WorkerOp};
use crate::common::{crypto::sha256_hex, fs_io::strip_verbatim_prefix};
use crate::models::{StudioPageWindowRequest, StudioWordLayout};
use crate::render_service::{
    protocol::{read_studio_pdf, WorkerRequest},
    word_layout::{physical_page_count, LayoutIndex},
    worker::locked_writing_input,
};
use std::{
    fs,
    io::Read,
    ops::RangeInclusive,
    path::{Path, PathBuf},
};

pub(super) struct WordWindow {
    doc: DocCloseGuard,
    _locked: fs::File,
    path: PathBuf,
    digest: String,
    environment: String,
    count: u32,
    last_pdf: LastPdf,
    index: Option<LayoutIndex>,
}

#[derive(Default)]
struct LastPdf(Option<(RangeInclusive<u32>, Vec<u8>)>);

impl LastPdf {
    fn write(
        &mut self,
        range: &RangeInclusive<u32>,
        path: &Path,
        export: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        if let Some((_, bytes)) = self.0.as_ref().filter(|(old, _)| old == range) {
            return fs::write(path, bytes).map_err(|e| format!("写入当前 Word 页面失败: {e}"));
        }
        self.0 = None;
        export()?;
        self.0 = Some((range.clone(), read_studio_pdf(path)?));
        Ok(())
    }

    fn digest(&self) -> Option<String> {
        self.0.as_ref().map(|(_, bytes)| sha256_hex(bytes))
    }
}

impl WordWindow {
    fn verify(&self) -> Result<(), String> {
        let doc = &self.doc.0;
        let expected = strip_verbatim_prefix(&self.path);
        if doc.get_prop("ReadOnly")?.as_bool() != Some(true)
            || !doc
                .get_prop("FullName")?
                .as_string()
                .is_some_and(|s| s.eq_ignore_ascii_case(&expected.to_string_lossy()))
            || physical_page_count(doc)? != self.count
        {
            return Err("Word 页面文档或分页已改变，请重新排版".into());
        }
        Ok(())
    }

    fn print(
        &mut self,
        request: StudioPageWindowRequest,
        pdf: &Path,
    ) -> Result<StudioWordLayout, String> {
        let range = request.range(self.count)?;
        let doc = &self.doc.0;
        self.last_pdf.write(&range, pdf, || {
            OfficeComHost::export(
                doc,
                pdf,
                RenderMarkupMode::Final,
                WorkerOp::StudioPages,
                Some(&range),
            )
        })?;
        let layout = if request.map {
            let index = match &mut self.index {
                Some(index) => index,
                slot @ None => slot.insert(LayoutIndex::open(doc, &self.path)?),
            };
            index.measure(doc, &range.collect::<Vec<_>>())?
        } else {
            StudioWordLayout {
                page_count: self.count,
                pages: Vec::new(),
            }
        };
        self.verify()?;
        if layout.page_count != self.count {
            return Err("Word 导出与映射分页不一致".into());
        }
        Ok(layout)
    }
}

impl OfficeComHost {
    pub(in crate::render_service) fn window_pdf_sha256(&self) -> Option<String> {
        let active = self.window.borrow();
        active.as_ref()?.last_pdf.digest()
    }

    pub(in crate::render_service) fn clear_window(&self) {
        self.window.borrow_mut().take();
    }

    pub(in crate::render_service) fn retain_window_for(&self, req: &WorkerRequest) {
        let mut active = self.window.borrow_mut();
        if active.as_ref().is_some_and(|w| {
            req.op != WorkerOp::StudioPages
                || req.window.is_none_or(|p| p.refresh == Some(true))
                || req.expected_input_sha256.as_ref() != Some(&w.digest)
                || req.docx_path.as_deref().map(Path::new) != Some(w.path.as_path())
        }) {
            active.take();
        }
    }

    pub(super) fn render_window(
        &self,
        path: &Path,
        pdf: &Path,
        request: StudioPageWindowRequest,
        digest: &str,
        environment: &str,
    ) -> Result<StudioWordLayout, String> {
        let mut slot = self.window.borrow_mut();
        if let Some(active) = slot.as_mut() {
            if active.environment != environment || active.digest != digest || active.path != path {
                return Err("Word 页面环境或文档已改变，请重新排版".into());
            }
            active.verify()?;
            return active.print(request, pdf);
        }

        // This file is already a fresh UUID copy created exclusively from
        // validated in-memory bytes. Lock it against replacement through close.
        let mut locked = locked_writing_input(path)?;
        let mut bytes = Vec::new();
        locked
            .read_to_end(&mut bytes)
            .map_err(|e| format!("读取 Word 页面输入失败: {e}"))?;
        if sha256_hex(&bytes) != digest {
            return Err("Word 页面输入与已确认内容不一致".into());
        }
        drop(bytes);
        let doc = self.open_readonly_document(path, true)?;
        doc.0.call("Repaginate", &mut [])?;
        let count = physical_page_count(&doc.0)?;
        let mut window = WordWindow {
            doc,
            _locked: locked,
            path: path.to_owned(),
            digest: digest.into(),
            environment: environment.into(),
            count,
            last_pdf: LastPdf::default(),
            index: None,
        };
        let layout = window.print(request, pdf)?;
        *slot = Some(window);
        Ok(layout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;

    #[test]
    fn paint_then_measure_uses_one_export_and_replacing_the_range_retires_it() {
        let tmp = TempTestDir::new("ranged-word");
        let mut last = LastPdf::default();
        let mut exports = 0;
        for (idx, (range, expected)) in [
            (38..=38, 1),
            (38..=38, 1),
            (38..=42, 2),
            (38..=42, 2),
            (38..=38, 3),
        ]
        .into_iter()
        .enumerate()
        {
            let path = tmp.path().join(format!("{idx}.pdf"));
            last.write(&range, &path, || {
                exports += 1;
                fs::write(&path, format!("%PDF-1.7 {exports}")).map_err(|e| e.to_string())
            })
            .unwrap();
            assert_eq!(exports, expected);
            let bytes = format!("%PDF-1.7 {exports}").into_bytes();
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert_eq!(last.digest(), Some(sha256_hex(&bytes)));
        }
        assert!(last
            .write(&(2..=2), &tmp.path().join("failed.pdf"), || Err(
                "failed".into()
            ))
            .is_err());
        assert!(last.digest().is_none());
    }
}
