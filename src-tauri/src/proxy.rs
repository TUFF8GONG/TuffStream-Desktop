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
use tokio::io::{AsyncReadExt, AsyncSeekExt};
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
        .route("/:token/f", get(file_handle))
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

/// İndirilen (yerel) video dosyasını uygulama içinde oynatmak için: Range destekli, yalnızca video uzantıları.
async fn file_handle(
    State(st): State<Arc<ProxyState>>,
    Path(token): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if token != st.token {
        return plain(StatusCode::FORBIDDEN, "forbidden");
    }
    let Some(p) = q.get("p") else { return plain(StatusCode::BAD_REQUEST, "missing p") };
    let path = std::path::PathBuf::from(p);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "ts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        _ => return plain(StatusCode::FORBIDDEN, "not a video"),
    };
    let Ok(mut f) = tokio::fs::File::open(&path).await else { return plain(StatusCode::NOT_FOUND, "not found") };
    let Ok(meta) = f.metadata().await else { return plain(StatusCode::NOT_FOUND, "not found") };
    let len = meta.len();
    let (start, end) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.strip_prefix("bytes="))
        .map(|r| {
            let (a, b) = r.split_once('-').unwrap_or((r, ""));
            let s: u64 = a.parse().unwrap_or(0);
            let e: u64 = b.parse().unwrap_or(len.saturating_sub(1));
            (s, e.min(len.saturating_sub(1)))
        })
        .unwrap_or((0, len.saturating_sub(1)));
    if len == 0 || start > end {
        return plain(StatusCode::RANGE_NOT_SATISFIABLE, "bad range");
    }
    if f.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return plain(StatusCode::INTERNAL_SERVER_ERROR, "seek failed");
    }
    let n = end - start + 1;
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(f.take(n)));
    let partial = headers.contains_key(header::RANGE);
    let mut b = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, n.to_string());
    if partial {
        b = b.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    b.body(body).unwrap()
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

    #[tokio::test]
    async fn serves_local_file_with_range() {
        let dir = std::env::temp_dir().join(format!("tsproxy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.mp4");
        std::fs::write(&f, (0..1000u32).map(|i| (i % 256) as u8).collect::<Vec<u8>>()).unwrap();
        let base = start().await.unwrap();
        let c = reqwest::Client::new();
        let url = format!("{base}/f?p={}", urlencoding::encode(f.to_str().unwrap()));
        let r = c.get(&url).header("Range", "bytes=100-199").send().await.unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()["content-range"], "bytes 100-199/1000");
        let b = r.bytes().await.unwrap();
        assert_eq!(b.len(), 100);
        assert_eq!(b[0], 100);
        let all = c.get(&url).send().await.unwrap();
        assert_eq!(all.status(), 200);
        assert_eq!(all.bytes().await.unwrap().len(), 1000);
        // video olmayan uzantı reddedilir
        let txt = dir.join("a.txt");
        std::fs::write(&txt, "x").unwrap();
        let bad = c.get(format!("{base}/f?p={}", urlencoding::encode(txt.to_str().unwrap()))).send().await.unwrap();
        assert_eq!(bad.status(), 403);
    }
}
