//! Yerel ara sunucu (yalnızca 127.0.0.1, rastgele port ve gizli anahtarla).
//! Uygulamanın web arayüzü akışları buradan alır: CORS ve "karışık içerik" (https sayfada http akış)
//! engelleri kalkar, HLS listelerindeki adresler de buradan geçecek şekilde yeniden yazılır.

use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    routing::get,
    Router,
};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tower_http::cors::CorsLayer;
use url::Url;

struct ProxyState {
    client: reqwest::Client,
    token: String,
    base: String,
}

/// Canlı akışlarda toplam zaman aşımı olmaz; yalnızca bağlanma süresi sınırlıdır.
fn media_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("TuffStream")
        .connect_timeout(Duration::from_secs(15))
        .no_gzip()
        .build()
        .expect("http client")
}

/// Sunucuyu başlatır ve arayüzün kullanacağı taban adresi döndürür (http://127.0.0.1:PORT/ANAHTAR).
pub async fn start() -> Result<String, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let base = format!("http://127.0.0.1:{port}/{token}");
    let state = Arc::new(ProxyState { client: media_client(), token, base: base.clone() });
    let app = Router::new()
        .route("/:token/p", get(handle))
        .with_state(state)
        .layer(CorsLayer::permissive());
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(base)
}

fn plain(status: StatusCode, msg: impl Into<String>) -> Response {
    Response::builder().status(status).body(Body::from(msg.into())).unwrap()
}

async fn handle(
    State(st): State<Arc<ProxyState>>,
    Path(token): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if token != st.token {
        return plain(StatusCode::FORBIDDEN, "forbidden");
    }
    let Some(target) = q.get("u") else {
        return plain(StatusCode::BAD_REQUEST, "missing u");
    };
    let Ok(url) = Url::parse(target) else {
        return plain(StatusCode::BAD_REQUEST, "bad url");
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return plain(StatusCode::BAD_REQUEST, "bad scheme");
    }
    let mut req = st.client.get(url);
    if let Some(r) = headers.get(header::RANGE) {
        req = req.header(header::RANGE, r.clone());
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, e.to_string()),
    };
    let status = resp.status();
    let final_url = resp.url().clone();
    let ctype = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_m3u8 = final_url.path().to_ascii_lowercase().ends_with(".m3u8") || ctype.contains("mpegurl");

    if is_m3u8 {
        let body = match resp.text().await {
            Ok(b) => b,
            Err(e) => return plain(StatusCode::BAD_GATEWAY, e.to_string()),
        };
        let out = rewrite_m3u8(&body, &final_url, &st.base);
        return Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(out))
            .unwrap();
    }

    let mut b = Response::builder().status(status);
    for name in [header::CONTENT_TYPE, header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES] {
        if let Some(v) = resp.headers().get(&name) {
            b = b.header(name, v.clone());
        }
    }
    b.body(Body::from_stream(resp.bytes_stream())).unwrap()
}

fn wrap(u: &Url, proxy: &str) -> String {
    format!("{proxy}/p?u={}", urlencoding::encode(u.as_str()))
}

/// URI="..." özniteliklerini yeniden yazar (anahtar, altyazı, harita dosyaları).
fn rewrite_attrs(line: &str, base: &Url, proxy: &str) -> String {
    const KEY: &str = "URI=\"";
    let mut res = String::with_capacity(line.len() + 64);
    let mut rest = line;
    while let Some(i) = rest.find(KEY) {
        let (head, tail) = rest.split_at(i + KEY.len());
        res.push_str(head);
        match tail.find('"') {
            Some(j) => {
                let uri = &tail[..j];
                match base.join(uri) {
                    Ok(u) => res.push_str(&wrap(&u, proxy)),
                    Err(_) => res.push_str(uri),
                }
                rest = &tail[j..];
            }
            None => {
                rest = tail;
                break;
            }
        }
    }
    res.push_str(rest);
    res
}

/// HLS listesindeki tüm adresleri (göreli olanlar dahil) ara sunucu üzerinden geçecek şekilde yazar.
pub fn rewrite_m3u8(body: &str, base: &Url, proxy: &str) -> String {
    let mut out = String::with_capacity(body.len() + 256);
    for line in body.lines() {
        let t = line.trim();
        if t.is_empty() {
        } else if t.starts_with('#') {
            out.push_str(&rewrite_attrs(t, base, proxy));
        } else {
            match base.join(t) {
                Ok(u) => out.push_str(&wrap(&u, proxy)),
                Err(_) => out.push_str(t),
            }
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_relative_and_absolute() {
        let base = Url::parse("http://h.example/live/u/p/1.m3u8").unwrap();
        let src = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4,\nseg1.ts\nhttp://cdn.example/a.ts\n";
        let out = rewrite_m3u8(src, &base, "http://127.0.0.1:1/tok");
        assert!(out.contains("URI=\"http://127.0.0.1:1/tok/p?u=http%3A%2F%2Fh.example%2Flive%2Fu%2Fp%2Fkey.bin\""));
        assert!(out.contains("http://127.0.0.1:1/tok/p?u=http%3A%2F%2Fh.example%2Flive%2Fu%2Fp%2Fseg1.ts"));
        assert!(out.contains("u=http%3A%2F%2Fcdn.example%2Fa.ts"));
        assert!(out.starts_with("#EXTM3U\n"));
    }
}
