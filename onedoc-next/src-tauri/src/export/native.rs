use super::UNAVAILABLE;
use std::path::{Path, PathBuf};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::HWND,
    UI::{
        Controls::Dialogs::{
            CommDlgExtendedError, GetSaveFileNameW, OFN_DONTADDTORECENT, OFN_ENABLESIZING,
            OFN_EXPLORER, OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OFN_NODEREFERENCELINKS,
            OFN_NONETWORKBUTTON, OFN_NOTESTFILECREATE, OFN_PATHMUSTEXIST, OPENFILENAMEW,
        },
        WindowsAndMessaging::{MessageBoxW, IDNO, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO},
    },
};

// The worker owns all validation and disk I/O. Only modal UI runs on the
// WebView's STA thread and uses its own app window as the owner.
fn dialog<T: Send + 'static>(
    window: &WebviewWindow,
    show: impl FnOnce(HWND) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let owner = window.clone();
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let result = owner
                .hwnd()
                .map_err(|_| UNAVAILABLE.to_owned())
                .and_then(|handle| show(handle.0));
            // During app shutdown the calling worker may no longer be waiting.
            drop(send.send(result));
        })
        .map_err(|_| UNAVAILABLE)?;
    receive.recv().map_err(|_| UNAVAILABLE)?
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub(super) fn choose(window: &WebviewWindow, name: &str) -> Result<Option<PathBuf>, String> {
    let suggested = wide(name);
    dialog(window, move |owner| {
        let title = wide("导出 Word 文档");
        let filter = wide("Word 文档 (*.docx)\0*.docx\0");
        let extension = wide("docx");
        let mut output = vec![0u16; 32768];
        output[..suggested.len()].copy_from_slice(&suggested);
        // No overwrite prompt or test creation here. Only the later, checked
        // destination may be presented for explicit replacement approval.
        let mut picker = OPENFILENAMEW {
            lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
            hwndOwner: owner,
            lpstrTitle: title.as_ptr(),
            lpstrFilter: filter.as_ptr(),
            nFilterIndex: 1,
            lpstrDefExt: extension.as_ptr(),
            lpstrFile: output.as_mut_ptr(),
            nMaxFile: output.len() as u32,
            Flags: OFN_EXPLORER
                | OFN_ENABLESIZING
                | OFN_HIDEREADONLY
                | OFN_NOCHANGEDIR
                | OFN_DONTADDTORECENT
                | OFN_NODEREFERENCELINKS
                | OFN_NONETWORKBUTTON
                | OFN_PATHMUSTEXIST
                | OFN_NOTESTFILECREATE,
            ..Default::default()
        };
        // SAFETY: picker points only to the live UTF-16 buffers above. The
        // output length is in code units and the filter is double terminated.
        if unsafe { GetSaveFileNameW(&mut picker) } == 0 {
            // SAFETY: query the extended error on the same thread immediately.
            return if unsafe { CommDlgExtendedError() } == 0 {
                Ok(None)
            } else {
                Err(UNAVAILABLE.into())
            };
        }
        let end = output
            .iter()
            .position(|unit| *unit == 0)
            .ok_or(UNAVAILABLE)?;
        let selected = String::from_utf16(&output[..end]).map_err(|_| "请选择有效的文件名。")?;
        Ok(Some(PathBuf::from(selected)))
    })
}

pub(super) fn confirm(window: &WebviewWindow, path: &Path) -> Result<bool, String> {
    let text = wide(&format!(
        "将替换此前导出的 Word 文档：\n\n{}\n\n替换后无法撤销。是否继续？",
        path.display()
    ));
    dialog(window, move |owner| {
        let title = wide("确认替换 Word 文档");
        // SAFETY: the owned buffers stay alive for the modal call. No is
        // deliberately the default choice.
        let response = unsafe {
            MessageBoxW(
                owner,
                text.as_ptr(),
                title.as_ptr(),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
            )
        };
        match response {
            IDYES => Ok(true),
            IDNO => Ok(false),
            _ => Err(UNAVAILABLE.into()),
        }
    })
}
