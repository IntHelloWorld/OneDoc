use super::com_disp::{pump_sta_messages, ComVariant, DispObj, StaGuard};
use super::protocol::{validate_docx_zip_output, WorkerOp, REJECT_PASSWORD_SENTINEL};
use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode};
use crate::common::fs_io::strip_verbatim_prefix;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};
use uuid::Uuid;
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::{CloseHandle, MAX_PATH, WAIT_OBJECT_0};
use windows::Win32::System::Com::{
    CLSIDFromProgID, CoCreateInstance, IDispatch, CLSCTX_LOCAL_SERVER,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};
use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId};

#[path = "word_page_options.rs"]
mod word_page_options;
#[path = "word_window.rs"]
mod word_window;

const GRACEFUL_QUIT_WAIT_MS: u64 = 3_800;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ProcessSnapEntry {
    pub(super) pid: u32,
    pub(super) parent_pid: u32,
    pub(super) exe_lower: String,
}

pub(super) fn snapshot_processes() -> Vec<ProcessSnapEntry> {
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return Vec::new();
    };
    struct HandleGuard(windows::Win32::Foundation::HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _guard = HandleGuard(snap);

    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut out = Vec::new();
    if unsafe { Process32FirstW(snap, &mut entry) }.is_err() {
        return out;
    }
    loop {
        let len = entry
            .szExeFile
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(MAX_PATH as usize);
        let exe_lower = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
        out.push(ProcessSnapEntry {
            pid: entry.th32ProcessID,
            parent_pid: entry.th32ParentProcessID,
            exe_lower,
        });
        if unsafe { Process32NextW(snap, &mut entry) }.is_err() {
            break;
        }
    }
    out
}

pub(super) fn select_newly_spawned_pids_for_image(
    pre: &[ProcessSnapEntry],
    post: &[ProcessSnapEntry],
    exe_names: &[&str],
) -> Vec<u32> {
    let pre_pids: HashSet<u32> = pre.iter().map(|p| p.pid).collect();
    let mut out: Vec<u32> = post
        .iter()
        .filter(|p| p.pid > 0 && !pre_pids.contains(&p.pid))
        .filter(|p| exe_names.iter().any(|n| p.exe_lower == *n))
        .map(|p| p.pid)
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

fn find_word_pid_by_caption(caption: &str) -> Option<u32> {
    let wide = HSTRING::from(caption);
    for attempt in 0..4 {
        let hwnd = unsafe { FindWindowW(w!("OpusApp"), &wide) }.ok()?;
        if !hwnd.is_invalid() && !hwnd.0.is_null() {
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
            if pid > 0 {
                return Some(pid);
            }
        }
        if attempt < 3 {
            pump_sta_messages();
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    None
}

fn wait_pids_exit(pids: &[u32], timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    for &pid in pids {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        let Ok(handle) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }) else {
            continue;
        };
        let wait_ms = remaining.as_millis().min(u32::MAX as u128) as u32;
        let res = unsafe { WaitForSingleObject(handle, wait_ms) };
        unsafe {
            let _ = CloseHandle(handle);
        }
        if res != WAIT_OBJECT_0 {
            return false;
        }
    }
    true
}

pub(super) fn force_terminate_pids(pids: &[u32]) {
    for &pid in pids {
        if pid == 0 {
            continue;
        }
        if let Ok(handle) = unsafe { OpenProcess(PROCESS_TERMINATE, false, pid) } {
            unsafe {
                let _ = TerminateProcess(handle, 1);
                let _ = CloseHandle(handle);
            }
        }
    }
}

pub(super) struct OfficeComHost {
    window: std::cell::RefCell<Option<word_window::WordWindow>>,
    _sta: StaGuard,
    app: Option<DispObj>,
    pub(super) engine: RenderEngineKind,
    pub(super) version: Option<String>,
    pub(super) owned_pids: Vec<u32>,
}

impl OfficeComHost {
    pub(super) fn spawn(engine: RenderEngineKind) -> Result<Self, String> {
        let sta = StaGuard::init_with_retry_filter()?;
        let prog_id = match engine {
            RenderEngineKind::Word => w!("Word.Application"),
            RenderEngineKind::Wps => w!("KWps.Application"),
            RenderEngineKind::LibreOffice => {
                return Err("OfficeComHost 仅支持 Word 或 WPS".to_string());
            }
        };

        let pre_snap = snapshot_processes();
        let pre_pids: HashSet<u32> = pre_snap.iter().map(|p| p.pid).collect();

        let clsid = unsafe { CLSIDFromProgID(prog_id) }
            .map_err(|e| format!("无法解析 COM ProgID ({}): {e}", engine.id_str()))?;
        let raw_disp: IDispatch = unsafe { CoCreateInstance(&clsid, None, CLSCTX_LOCAL_SERVER) }
            .map_err(|e| format!("启动 {} COM 实例失败: {e}", engine.display_name()))?;
        let app = DispObj(raw_disp);

        // CRITICAL SAFETY GUARD: never attach to or close an existing user Office instance.
        let docs = app
            .get_prop("Documents")?
            .as_dispatch()
            .ok_or_else(|| "无法读取 Office Application.Documents".to_string())?;
        let count = docs.get_prop("Count")?.as_i32().unwrap_or(1);
        if count > 0 {
            return Err("拒绝复用已打开用户文档的 Office 实例".to_string());
        }

        // Determine PID ownership BEFORE mutating visibility/alert properties so an
        // accidentally shared user Office instance is never hidden or altered.
        let mut word_prev_caption: Option<String> = None;
        let owned_pids = match engine {
            RenderEngineKind::Word => {
                word_prev_caption = app.get_prop("Caption").ok().and_then(|v| v.as_string());
                let caption = format!("onedoc-rw-{}", Uuid::new_v4());
                app.put_prop("Caption", ComVariant::from_str(&caption))?;
                if let Some(pid) =
                    find_word_pid_by_caption(&caption).filter(|p| !pre_pids.contains(p))
                {
                    vec![pid]
                } else {
                    let post_snap = snapshot_processes();
                    let diff = select_newly_spawned_pids_for_image(
                        &pre_snap,
                        &post_snap,
                        &["winword.exe"],
                    );
                    if diff.len() == 1 {
                        diff
                    } else {
                        Vec::new()
                    }
                }
            }
            RenderEngineKind::Wps => {
                // WPS ignores Application.Caption and spawns /prometheus + /from_prome.
                pump_sta_messages();
                let post_snap = snapshot_processes();
                select_newly_spawned_pids_for_image(&pre_snap, &post_snap, &["wps.exe"])
            }
            RenderEngineKind::LibreOffice => Vec::new(),
        };

        if owned_pids.is_empty() {
            if let Some(prev) = word_prev_caption {
                let _ = app.put_prop("Caption", ComVariant::from_str(&prev));
            }
            return Err(format!(
                "未能确认独立托管的 {} 进程归属，已中止以免影响用户窗口",
                engine.display_name()
            ));
        }

        let _ = app.put_prop("AutomationSecurity", ComVariant::from_i32(3));
        let _ = app.put_prop("DisplayAlerts", ComVariant::from_i32(0));
        let _ = app.put_prop("Visible", ComVariant::from_bool(false));

        let version = app.get_prop("Version").ok().and_then(|v| v.as_string());

        Ok(Self {
            window: std::cell::RefCell::new(None),
            _sta: sta,
            app: Some(app),
            engine,
            version,
            owned_pids,
        })
    }

    pub(super) fn is_alive_clean(&self) -> bool {
        let Some(ref app) = self.app else {
            return false;
        };
        let Ok(docs_v) = app.get_prop("Documents") else {
            return false;
        };
        let Some(docs) = docs_v.as_dispatch() else {
            return false;
        };
        let expected = i32::from(self.window.borrow().is_some());
        docs.get_prop("Count").ok().and_then(|v| v.as_i32()) == Some(expected)
    }

    pub(super) fn primary_pid(&self) -> Option<u32> {
        self.owned_pids.first().copied()
    }

    fn open_readonly_document(
        &self,
        src_path: &Path,
        strict: bool,
    ) -> Result<DocCloseGuard, String> {
        let app = self
            .app
            .as_ref()
            .ok_or_else(|| "Office COM 实例已关闭".to_string())?;
        let docs = app
            .get_prop("Documents")?
            .as_dispatch()
            .ok_or_else(|| "无法获取 Documents 集合".to_string())?;

        let src_clean = strip_verbatim_prefix(src_path);
        let src_str = src_clean.to_string_lossy().to_string();
        let mut open_args = vec![
            ComVariant::from_str(&src_str),
            ComVariant::from_bool(false),
            ComVariant::from_bool(true),
            ComVariant::from_bool(false),
            ComVariant::from_str(REJECT_PASSWORD_SENTINEL),
            ComVariant::from_str(REJECT_PASSWORD_SENTINEL),
            ComVariant::from_bool(false),
            ComVariant::from_str(REJECT_PASSWORD_SENTINEL),
            ComVariant::from_str(REJECT_PASSWORD_SENTINEL),
        ];
        if strict {
            open_args.extend([
                ComVariant::missing(),
                ComVariant::missing(),
                ComVariant::from_bool(false),
                ComVariant::from_bool(false),
                ComVariant::missing(),
                ComVariant::from_bool(true),
            ]);
        }
        let doc = docs
            .call(
                if strict { "OpenNoRepairDialog" } else { "Open" },
                &mut open_args,
            )?
            .as_dispatch()
            .ok_or_else(|| "Documents.Open 未返回 Document 对象".to_string())?;
        let guard = DocCloseGuard(doc);
        if strict
            && (guard.0.get_prop("ReadOnly")?.as_bool() != Some(true)
                || !guard
                    .0
                    .get_prop("FullName")?
                    .as_string()
                    .is_some_and(|s| s.eq_ignore_ascii_case(&src_str))
                || !matches!(guard.0.get_prop("SaveFormat")?.as_i32(), Some(12 | 16 | 24))
                || docs.get_prop("Count")?.as_i32() != Some(1))
        {
            return Err("Word 未以只读方式打开唯一的临时文档".into());
        }
        Ok(guard)
    }

    pub(super) fn render_docx_to_pdf(
        &self,
        uuid_docx_path: &Path,
        pdf_path: &Path,
        markup: RenderMarkupMode,
        fields: RenderFieldsMode,
        op: WorkerOp,
        map_pages: Option<&[u32]>,
    ) -> Result<Option<crate::models::StudioWordLayout>, String> {
        let print = matches!(op, WorkerOp::StudioPages | WorkerOp::WritingPages);
        let doc_guard = self.open_readonly_document(uuid_docx_path, print)?;
        if print {
            doc_guard.0.call("Repaginate", &mut [])?;
        }
        if fields == RenderFieldsMode::Toc {
            if let Ok(tocs_v) = doc_guard.0.get_prop("TablesOfContents") {
                if let Some(tocs) = tocs_v.as_dispatch() {
                    let count = tocs
                        .get_prop("Count")
                        .ok()
                        .and_then(|v| v.as_i32())
                        .unwrap_or(0);
                    for idx in 1..=count {
                        let mut item_args = [ComVariant::from_i32(idx)];
                        if let Ok(toc_v) = tocs.call("Item", &mut item_args) {
                            if let Some(toc) = toc_v.as_dispatch() {
                                let _ = toc.call("Update", &mut []);
                            }
                        }
                    }
                }
            }
        }

        Self::export(&doc_guard.0, pdf_path, markup, op, None)?;
        // Resolve before close, with no new document or edit.
        map_pages
            .map(|pages| super::word_layout::measure(&doc_guard.0, uuid_docx_path, pages))
            .transpose()
    }

    fn export(
        doc: &DispObj,
        pdf_path: &Path,
        markup: RenderMarkupMode,
        op: WorkerOp,
        range: Option<&std::ops::RangeInclusive<u32>>,
    ) -> Result<(), String> {
        let print = matches!(op, WorkerOp::StudioPages | WorkerOp::WritingPages);
        let pdf_clean = strip_verbatim_prefix(pdf_path);
        let pdf_str = pdf_clean.to_string_lossy().to_string();
        let export_item = if markup == RenderMarkupMode::All {
            7
        } else {
            0
        };
        let mut export_args = [
            ComVariant::from_str(&pdf_str),
            ComVariant::from_i32(17),
            ComVariant::from_bool(false),
            ComVariant::from_i32(if print { 0 } else { 1 }),
            ComVariant::from_i32(if range.is_some() { 3 } else { 0 }), // wdExportFromTo
            ComVariant::from_i32(range.map_or(1, |r| *r.start() as i32)),
            ComVariant::from_i32(range.map_or(1, |r| *r.end() as i32)),
            ComVariant::from_i32(export_item),
            ComVariant::from_bool(false),
            ComVariant::from_bool(true),
            ComVariant::from_i32(if op == WorkerOp::StudioPages { 0 } else { 2 }),
            ComVariant::from_bool(true),
            ComVariant::from_bool(true),
            ComVariant::from_bool(false),
        ];
        let _ = doc.call("ExportAsFixedFormat", &mut export_args)?;
        pump_sta_messages();
        Ok(())
    }

    pub(super) fn convert_doc_to_docx(
        &self,
        clean_src_path: &Path,
        dst_docx_path: &Path,
    ) -> Result<(), String> {
        if let Some(parent) = dst_docx_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("创建转换输出目录失败: {e}"))?;
            }
        }
        let dst_clean = strip_verbatim_prefix(dst_docx_path);
        let dst_str = dst_clean.to_string_lossy().to_string();

        {
            let doc_guard = self.open_readonly_document(clean_src_path, false)?;
            // wdFormatDocumentDefault = 16 (verified on Word 16.0 & WPS 12.1 in E04-T01 Track E).
            let mut save_args = [ComVariant::from_str(&dst_str), ComVariant::from_i32(16)];
            if let Err(err2) = doc_guard.0.call("SaveAs2", &mut save_args) {
                let mut fallback_args = [ComVariant::from_str(&dst_str), ComVariant::from_i32(16)];
                doc_guard
                    .0
                    .call("SaveAs", &mut fallback_args)
                    .map_err(|err1| {
                        format!("SaveAs2 失败 ({err2}); 回退 SaveAs 也失败 ({err1})")
                    })?;
            }
            pump_sta_messages();
            // Close the saved document before checking the output file header to avoid sharing locks.
        }
        pump_sta_messages();
        validate_docx_zip_output(dst_docx_path)?;
        Ok(())
    }

    pub(super) fn shutdown(&mut self) {
        self.clear_window();
        if let Some(app) = self.app.take() {
            if !self.owned_pids.is_empty() {
                let mut save_changes = ComVariant::from_i32(0);
                let mut quit_args = [
                    ComVariant::byref_variant(&mut save_changes),
                    ComVariant::missing(),
                    ComVariant::missing(),
                ];
                let _ = app.call("Quit", &mut quit_args);
            }
            drop(app);
            pump_sta_messages();
            if !self.owned_pids.is_empty()
                && !wait_pids_exit(
                    &self.owned_pids,
                    Duration::from_millis(GRACEFUL_QUIT_WAIT_MS),
                )
            {
                force_terminate_pids(&self.owned_pids);
            }
        }
        self.owned_pids.clear();
    }
}

impl Drop for OfficeComHost {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct DocCloseGuard(DispObj);

impl Drop for DocCloseGuard {
    fn drop(&mut self) {
        let mut save_changes = ComVariant::from_i32(0);
        let mut args = [ComVariant::byref_variant(&mut save_changes)];
        let _ = self.0.call("Close", &mut args);
    }
}

pub(super) fn is_recoverable_com_disconnect(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("0x800706ba")
        || lower.contains("0x80010108")
        || lower.contains("rpc")
        || lower.contains("disconnected")
}
