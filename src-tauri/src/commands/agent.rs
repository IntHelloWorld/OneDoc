use crate::pi_sidecar::{PiSidecarManager, PiSidecarStatus};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn pi_sidecar_status(
    manager: State<'_, PiSidecarManager>,
) -> Result<PiSidecarStatus, String> {
    Ok(manager.status().await)
}

#[tauri::command]
pub async fn pi_start_sidecar(
    app: AppHandle,
    manager: State<'_, PiSidecarManager>,
) -> Result<PiSidecarStatus, String> {
    manager.start(&app).await
}

#[tauri::command]
pub async fn pi_send_command(
    app: AppHandle,
    manager: State<'_, PiSidecarManager>,
    command_json: String,
    expected_instance_id: Option<u64>,
) -> Result<u64, String> {
    manager
        .send_command(&app, command_json, expected_instance_id)
        .await
}

#[tauri::command]
pub async fn pi_stop_sidecar(manager: State<'_, PiSidecarManager>) -> Result<(), String> {
    manager.stop().await
}
