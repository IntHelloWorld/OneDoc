//! Keep one private input pinned until the worker releases its read-only
//! document. Only the dispatcher stages inputs and advances this slot.
use super::{
    state::{QueuedJob, RenderServiceInner, TempFileCleanup},
    transport::{PreparedDocx, RenderSourceInput, WorkerSession},
    RenderServiceManager,
};
use crate::models::{StudioPageWindow, StudioPageWindowRequest, StudioWordLayout};
use std::{fs, io::Write, ops::RangeInclusive, path::Path, sync::Arc};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub(super) struct WindowJob {
    pub scope: Uuid,
    pub request: StudioPageWindowRequest,
}

impl RenderSourceInput {
    pub(super) fn window_job(&self) -> Option<WindowJob> {
        if let Self::StudioPages { window, .. } = self {
            return *window;
        }
        None
    }
}

impl StudioPageWindowRequest {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !(1..=i32::MAX as u32).contains(&self.start_page) || !(1..=5).contains(&self.count) {
            return Err("需指定有效起始页和 1 到 5 个连续页面".into());
        }
        Ok(())
    }

    pub(super) fn range(&self, total: u32) -> Result<RangeInclusive<u32>, String> {
        self.validate()?;
        if !(1..=i32::MAX as u32).contains(&total) {
            return Err("Word 页面总数无效".into());
        }
        let first = self.start_page.min(total);
        Ok(first..=(first + self.count - 1).min(total))
    }

    pub(super) fn verify(
        &self,
        layout: Option<&StudioWordLayout>,
        pdf: &[u8],
    ) -> Result<(StudioPageWindow, Option<Vec<u32>>), String> {
        let layout = layout.ok_or("缺少 Word 物理页信息")?;
        let page_count = layout.page_count;
        let range = self.range(page_count)?;
        let start_page = *range.start();
        let doc = lopdf::Document::load_mem(pdf).map_err(|e| format!("Word 页面读取失败: {e}"))?;
        if doc.get_pages().len() != range.clone().count() || (!self.map && !layout.pages.is_empty())
        {
            return Err("Word 导出页数与请求不符".into());
        }
        Ok((
            StudioPageWindow {
                start_page,
                page_count,
            },
            self.map.then(|| range.collect()),
        ))
    }
}

pub(super) struct ActiveWindow {
    key: String,
    scope: Uuid,
    sha256: String,
    input: Arc<TempFileCleanup>,
    pub retire: bool,
}

impl RenderServiceManager {
    pub(super) fn release_window(&self, key: &str) {
        let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(window) = q.window.as_mut().filter(|w| w.key == key) {
            window.retire = true;
            self.inner.work_notify.notify_one();
        }
    }
}

impl RenderServiceInner {
    /// A new input replaces the old lease only after the worker has been
    /// started. Hold both paths through its response (or forced shutdown).
    pub(super) fn stage_input(
        &self,
        job: &QueuedJob,
        prepared: &PreparedDocx,
        dir: &Path,
    ) -> Result<(Arc<TempFileCleanup>, Option<ActiveWindow>), String> {
        let plan = job.source.window_job();
        if let Some(plan) = plan {
            let q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(current) = q.window.as_ref().filter(|w| {
                !w.retire
                    && w.key == job.doc_key
                    && w.scope == plan.scope
                    && w.sha256 == prepared.sha256
                    && plan.request.refresh != Some(true)
            }) {
                return Ok((current.input.clone(), None));
            }
        }
        let path = dir.join(format!("onedoc_rs_in_{}.docx", Uuid::new_v4()));
        let mut file =
            fs::File::create_new(&path).map_err(|e| format!("创建临时渲染输入失败: {e}"))?;
        let input = Arc::new(TempFileCleanup(path));
        file.write_all(&prepared.bytes)
            .map_err(|e| format!("写入临时渲染输入失败: {e}"))?;
        drop(file);
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let prior = q.window.take();
        let cancelled = q.active.as_ref().is_some_and(|a| a.cancelled);
        q.window = plan.map(|plan| ActiveWindow {
            key: job.doc_key.clone(),
            scope: plan.scope,
            sha256: prepared.sha256.clone(),
            input: input.clone(),
            retire: cancelled,
        });
        Ok((input, prior))
    }

    /// Called only between jobs by the sole dispatcher. Keep PID ownership
    /// until the worker has confirmed normal exit or is forcibly stopped.
    pub(super) async fn close_window_worker(&self, session: &mut Option<Box<dyn WorkerSession>>) {
        let Some(window) = self
            .queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .window
            .take()
        else {
            return;
        };
        let shutdown = self
            .procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .shutdown_handler
            .take();
        let closed = tokio::task::spawn_blocking(move || shutdown.is_some_and(|close| close()))
            .await
            .is_ok_and(|ok| ok);
        if closed {
            session.take();
            let mut procs = self.procs.lock().unwrap_or_else(|e| e.into_inner());
            procs.office_pids.clear();
            procs.worker_pid = None;
        } else {
            self.kill_and_clear_session(session);
        }
        drop(window);
    }
}
