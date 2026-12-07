mod proxy;
mod xtream;

use std::collections::HashMap;

struct AppState {
    client: reqwest::Client,
    raw: reqwest::Client,
    proxy_base: String,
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

pub fn run() {
    let base = tauri::async_runtime::block_on(proxy::start()).expect("proxy failed to start");
    tauri::Builder::default()
        .manage(AppState { client: xtream::api_client(), raw: xtream::raw_client(), proxy_base: base })
        .invoke_handler(tauri::generate_handler![xtream_call, http_json, proxy_base])
        .run(tauri::generate_context!())
        .expect("error while running TuffStream Desktop");
}
