//! Render a complete, checked writing instance. Keep both temporary inputs
//! and output local to a single measurement. Only the caller may publish,
//! after verifying that the source session and operation are still current.
use super::multi_body_word::WordProjection;
use super::transport::{RenderSourceInput, StudioPageOutput};
use super::{
    check_print_source, RenderEngineKind, RenderFieldsMode, RenderMarkupMode, RenderServiceManager,
};
use crate::common::crypto::sha256_hex;
use crate::docx_compiler::BookmarkInjectionMode;
use crate::pdf_reader::word::{observe, Observation};
use std::sync::{Arc, OnceLock};

const STALE: &str = "[OD_REVISION_CONFLICT] Word 分页环境或目录目标已变化，请重新生成";
const FAILED: &str = "未能取得完整的 Word 排版结果";

pub struct MultiBodyOutput {
    pub bytes: Vec<u8>,
    pub pages: Option<u32>,
}

impl RenderServiceManager {
    pub(super) async fn writing_pages(
        &self,
        doc_key: &str,
        studio_request: Option<(u64, std::sync::Weak<uuid::Uuid>)>,
        bytes: Vec<u8>,
        expected_environment: &mut Option<String>,
        is_current: impl FnOnce() -> bool,
    ) -> Result<Vec<u8>, String> {
        let (bytes, digest) = tokio::task::spawn_blocking(move || {
            check_print_source(&bytes)?;
            let digest = sha256_hex(&bytes);
            Ok::<_, String>((bytes, digest))
        })
        .await
        .map_err(|e| format!("验证 Word 输入失败: {e}"))??;
        if !is_current() {
            return Err(STALE.into());
        }
        let output = Arc::new(OnceLock::new());
        let (request_id, page_ticket) = studio_request.unzip();
        let result = self
            .enqueue_render_job(
                doc_key.to_owned(),
                request_id,
                RenderSourceInput::PrebuiltDocxBytes {
                    bytes,
                    page_ticket,
                    writing_pages: Some(output.clone()),
                },
                Some(RenderEngineKind::Word),
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                45_000,
            )
            .await?;
        if !result.ok
            || result.engine != Some(RenderEngineKind::Word)
            || result.cached
            || result.cancelled == Some(true)
            || result.superseded == Some(true)
            || result.degraded_to_approx == Some(true)
        {
            return Err(result.error.unwrap_or_else(|| FAILED.into()));
        }
        let StudioPageOutput {
            input_sha256,
            environment_sha256,
            pdf,
            ..
        } = output.get().ok_or(FAILED)?;
        if *input_sha256 != digest
            || environment_sha256.len() != 64
            || !environment_sha256.bytes().all(|c| c.is_ascii_hexdigit())
            || expected_environment
                .as_ref()
                .is_some_and(|fp| fp != environment_sha256)
        {
            return Err(STALE.into());
        }
        *expected_environment = Some(environment_sha256.clone());
        Ok(pdf.clone())
    }

    /// A DOCX with no live contents can be assembled entirely offline.
    /// A linked table always requires real Word pagination, including for DOCX.
    pub async fn render_multi_body_word(
        &self,
        mut projection: WordProjection,
        doc_key: String,
        pdf: bool,
        is_current: impl Fn() -> bool,
    ) -> Result<MultiBodyOutput, String> {
        if doc_key.trim().is_empty() {
            return Err("缺少多正文输出标识".into());
        }
        let mut environment = None;
        let mut measured = None;
        while projection.needs_measurement() {
            if !is_current() {
                return Err(STALE.into());
            }
            let (round, input) = projection.measurement();
            let stamp = round.to_owned();
            let bytes = self
                .writing_pages(
                    &doc_key,
                    None,
                    input.docx.clone(),
                    &mut environment,
                    &is_current,
                )
                .await?;
            (projection, measured) = tokio::task::spawn_blocking(move || {
                let mut result = observe(&bytes, &projection.measurement_destinations())?;
                // Feed the original stream to the duplicate and ordering checks.
                projection.measure(&stamp, result.destinations.iter().cloned(), result.pages)?;
                let permanent = projection.linked_destinations();
                result
                    .destinations
                    .retain(|(name, _)| permanent.contains(name.as_str()));
                result.destinations.sort_unstable();
                Ok::<_, String>((projection, Some(result)))
            })
            .await
            .map_err(|e| format!("读取 Word 目录页码失败: {e}"))??;
        }
        if !is_current() {
            return Err(STALE.into());
        }
        let (projection, final_docx) = tokio::task::spawn_blocking(move || {
            let output = projection.finish(BookmarkInjectionMode::Disabled)?;
            Ok::<_, String>((projection, output.docx))
        })
        .await
        .map_err(|e| format!("生成 Word 文档失败: {e}"))??;
        if !is_current() {
            return Err(STALE.into());
        }
        if !pdf {
            return Ok(MultiBodyOutput {
                bytes: final_docx,
                pages: None,
            });
        }
        let bytes = self
            .writing_pages(&doc_key, None, final_docx, &mut environment, &is_current)
            .await?;
        tokio::task::spawn_blocking(move || {
            let final_pages = observe(&bytes, &projection.linked_destinations())?;
            let pages = validate_output(final_pages, measured)?;
            Ok(MultiBodyOutput {
                bytes,
                pages: Some(pages),
            })
        })
        .await
        .map_err(|e| format!("验证 Word 页面失败: {e}"))?
    }
}

fn validate_output(mut actual: Observation, measured: Option<Observation>) -> Result<u32, String> {
    if let Some(expected) = measured {
        actual.destinations.sort_unstable();
        if actual.pages != expected.pages || actual.destinations != expected.destinations {
            return Err(STALE.into());
        }
        // An outline alone does not make the contents rows clickable.
        // Word may split one long hyperlink into multiple annotations.
        for (_, page) in actual.destinations {
            let count = actual.link_counts.get_mut(&page).ok_or(STALE)?;
            *count = count.checked_sub(1).ok_or(STALE)?;
        }
    }
    u32::try_from(actual.pages).map_err(|_| FAILED.into())
}

#[cfg(test)]
mod tests;
