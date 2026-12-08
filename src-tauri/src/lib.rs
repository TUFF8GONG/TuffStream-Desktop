mod download;
mod proxy;
mod xtream;

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{Emitter, Manager};

struct AppState {
    client: reqwest::Client,
    raw: reqwest::Client,
    proxy_base: String,
    dl_client: reqwest::Client,
    /// Çalışan indirmeler: kimlik -> duraklatma bayrağı
    dls: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

/// Arayüze giden indirme olayı (kind: path | progress | done | paused | error)
#[derive(Serialize, Clone)]
struct DlEvent {
    id: String,
    kind: &'static str,
    path: Option<String>,
    done: u64,
    total: u64,
    message: Option<String>,
}

fn dl_event(id: &str, kind: &'static str) -> DlEvent {
    DlEvent { id: id.to_string(), kind, path: None, done: 0, total: 0, message: None }
}

#[tauri::command]
async fn xtream_call(
    state: tauri::State<'_, AppState>,
    server: String,
    user: String,
    pass: String,
    action: Option<String>,
    params: Option<HashMap<String, String>>,
) -> Result<serde_json::Value, String> {
    xtream::call(
        &state.client,
        &server,
        &user,
        &pass,
        action.as_deref(),
        &params.unwrap_or_default(),
    )
    .await
}

#[tauri::command]
async fn http_json(
    state: tauri::State<'_, AppState>,
    method: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    xtream::http_json(&state.raw, &method, &url, headers.unwrap_or_default(), body).await
}

#[tauri::command]
fn proxy_base(state: tauri::State<'_, AppState>) -> String {
    state.proxy_base.clone()
}

#[tauri::command]
fn dl_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    url: String,
    dir: String,
    stem: String,
    resume_path: Option<String>,
) -> Result<(), String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut m = state.dls.lock().map_err(|e| e.to_string())?;
        if m.contains_key(&id) {
            return Ok(()); // zaten çalışıyor
        }
        m.insert(id.clone(), cancel.clone());
    }
    let client = state.dl_client.clone();
    tauri::async_runtime::spawn(async move {
        let (a1, id1) = (app.clone(), id.clone());
        let (a2, id2) = (app.clone(), id.clone());
        let outcome = download::run(
            &client,
            &url,
            Path::new(&dir),
            &stem,
            resume_path.map(PathBuf::from),
            cancel,
            move |p| {
                let mut e = dl_event(&id1, "path");
                e.path = Some(p.to_string_lossy().into_owned());
                let _ = a1.emit("dl", e);
            },
            move |done, total| {
                let mut e = dl_event(&id2, "progress");
                e.done = done;
                e.total = total;
                let _ = a2.emit("dl", e);
            },
        )
        .await;
        let mut e = match outcome {
            download::Outcome::Done => dl_event(&id, "done"),
            download::Outcome::Paused => dl_event(&id, "paused"),
            download::Outcome::Error(m) => {
                let mut e = dl_event(&id, "error");
                e.message = Some(m);
                e
            }
        };
        e.done = 0;
        if let Ok(mut m) = app.state::<AppState>().dls.lock() {
            m.remove(&id);
        }
        let _ = app.emit("dl", e);
    });
    Ok(())
}

#[tauri::command]
fn dl_pause(state: tauri::State<'_, AppState>, id: String) {
    if let Ok(m) = state.dls.lock() {
        if let Some(c) = m.get(&id) {
            c.store(true, Ordering::Relaxed);
        }
    }
}

/// İndirilen dosyayı (ve varsa yarım `.part` dosyasını) siler.
#[tauri::command]
fn dl_delete(path: String) {
    let p = PathBuf::from(&path);
    let _ = std::fs::remove_file(&p);
    let _ = std::fs::remove_file(download::part_of(&p));
}

/// Dosya boyutu (yoksa None): arayüz silinmiş dosyaları fark etsin diye.
#[tauri::command]
fn dl_stat(path: String) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len())
}

/// Dosyayı varsayılan uygulamayla açar ya da klasörde gösterir. Klasör açmak için `reveal` = true.
#[tauri::command]
fn dl_open(path: String, reveal: bool) -> Result<(), String> {
    use std::process::Command;
    let p = PathBuf::from(&path);
    let dir = if p.is_dir() { p.clone() } else { p.parent().map(|d| d.to_path_buf()).unwrap_or_else(|| p.clone()) };
    #[cfg(target_os = "windows")]
    let r = if reveal && p.is_file() {
        Command::new("explorer").arg(format!("/select,{}", p.display())).spawn()
    } else if reveal {
        Command::new("explorer").arg(&dir).spawn()
    } else {
        Command::new("explorer").arg(&p).spawn()
    };
    #[cfg(target_os = "macos")]
    let r = if reveal && p.is_file() {
        Command::new("open").arg("-R").arg(&p).spawn()
    } else if reveal {
        Command::new("open").arg(&dir).spawn()
    } else {
        Command::new("open").arg(&p).spawn()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = if reveal { Command::new("xdg-open").arg(&dir).spawn() } else { Command::new("xdg-open").arg(&p).spawn() };
    r.map(|_| ()).map_err(|e| e.to_string())
}

pub fn run() {
    let base = tauri::async_runtime::block_on(proxy::start()).expect("proxy failed to start");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState {
            client: xtream::api_client(),
            raw: xtream::raw_client(),
            proxy_base: base,
            dl_client: download::client(),
            dls: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            xtream_call, http_json, proxy_base, dl_start, dl_pause, dl_delete, dl_stat, dl_open
        ])
        .run(tauri::generate_context!())
        .expect("error while running TuffStream Desktop");
}
