// AppKit owns the panel and its controls. All requests and control callbacks run on the UI thread.
use crate::{err, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::{c_char, CStr, CString},
    sync::OnceLock,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

include!("desktop_lyric_model.rs");

static APP: OnceLock<AppHandle> = OnceLock::new();
extern "C" {
    fn vesper_lyric_request(
        request: *const c_char,
        notify: extern "C" fn(bool, *const c_char),
    ) -> *mut c_char;
}

extern "C" fn notify(playback: bool, payload: *const c_char) {
    if let Some(app) = APP.get() {
        if let Ok(value) =
            serde_json::from_slice::<Value>(unsafe { CStr::from_ptr(payload) }.to_bytes())
        {
            let event = if playback {
                "vesper:global-shortcut"
            } else {
                "vesper:desktop-lyric-state"
            };
            let _ = app.emit_to("main", event, value);
        }
    }
}

async fn request(window: WebviewWindow, mut payload: Value) -> Result<Value> {
    if window.label() != "main" {
        return Err(err("permission", "仅主窗口可以管理桌面歌词"));
    }
    APP.get_or_init(|| window.app_handle().clone());
    payload["defaults"] = json!(LyricStyle::default());
    let data = CString::new(payload.to_string()).map_err(|_| err("validation", "歌词格式无效"))?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            // The panel returns a strdup-owned UTF-8 JSON snapshot.
            let ptr = unsafe { vesper_lyric_request(data.as_ptr(), notify) };
            let result = if ptr.is_null() {
                None
            } else {
                let value = serde_json::from_slice(unsafe { CStr::from_ptr(ptr) }.to_bytes()).ok();
                unsafe { libc::free(ptr.cast()) };
                value
            };
            let _ = tx.try_send(result);
        })
        .map_err(|_| err("unavailable", "桌面歌词窗口不可用"))?;
    rx.recv()
        .await
        .flatten()
        .ok_or(err("unavailable", "桌面歌词操作失败"))
}

#[tauri::command]
pub(crate) async fn desktop_lyric_get(window: WebviewWindow) -> Result<Value> {
    request(window, json!({"op":"get"})).await
}

#[tauri::command]
pub(crate) async fn desktop_lyric_set(
    window: WebviewWindow,
    enabled: bool,
    locked: Option<bool>,
    style: Option<LyricStylePatch>,
) -> Result<Value> {
    // The panel merges only present keys. Check their types and ranges before crossing FFI.
    let mut patch = json!({});
    if let Some(style) = style {
        patch = json!(style);
        LyricStyle::default().merge(style)?;
        if let Some(fields) = patch.as_object_mut() {
            fields.retain(|_, v| !v.is_null());
        }
    }
    request(
        window,
        json!({"op":"set","enabled":enabled,"locked":locked,"style":patch}),
    )
    .await
}

#[tauri::command]
pub(crate) async fn desktop_lyric_update(
    window: WebviewWindow,
    text: String,
    translation: Option<String>,
    romaji: Option<String>,
    title: Option<String>,
    playing: Option<bool>,
    next_text: Option<String>,
    elapsed_ms: Option<u32>,
    duration_ms: Option<u32>,
    rate: Option<f32>,
    accent_color: Option<String>,
) -> Result<()> {
    let content = json!({
        "text": line(text)?,
        "translation": line(translation.unwrap_or_default())?,
        "romaji": line(romaji.unwrap_or_default())?,
        "title": line(title.unwrap_or_default())?,
        "nextText": line(next_text.unwrap_or_default())?,
        "playing": playing.unwrap_or(false),
        "elapsedMs": elapsed_ms.unwrap_or_default().min(600_000),
        "durationMs": duration_ms.unwrap_or_default().min(600_000),
        "rate": rate.unwrap_or(1.0).clamp(0.25, 4.0),
        "accentColor": accent_color,
    });
    request(window, json!({"op": "update", "content": content})).await?;
    Ok(())
}
