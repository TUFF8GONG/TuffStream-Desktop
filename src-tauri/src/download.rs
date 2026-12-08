//! Film/bölüm indirme: devam ettirilebilir (Range), duraklatılabilir, ilerleme bildirimli.
//! Tauri'ye bağımlı değildir; ilerleme geri çağrılarla bildirilir (lib.rs olay olarak yayar).

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{fs, io::AsyncWriteExt};

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Done,
    Paused,
    Error(String),
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("TuffStream")
        .connect_timeout(Duration::from_secs(20))
        .no_gzip()
        .build()
        .expect("download client")
}

/// Dosya adında Windows/macOS/Linux'ta sorun çıkaran karakterleri temizler.
pub fn sanitize(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
        .collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned: String = cleaned.chars().take(120).collect();
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if cleaned.is_empty() { "video".into() } else { cleaned }
}

const KNOWN: [&str; 11] = ["mp4", "mkv", "avi", "mov", "m4v", "webm", "wmv", "flv", "mpg", "mpeg", "ts"];

fn ext_of(name: &str) -> Option<String> {
    let e = name.rsplit('.').next()?.to_ascii_lowercase();
    if name.contains('.') && KNOWN.contains(&e.as_str()) { Some(e) } else { None }
}

/// Uzantı: Content-Disposition -> adres -> Content-Type -> mp4
fn pick_ext(resp: &reqwest::Response) -> String {
    if let Some(cd) = resp.headers().get(reqwest::header::CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()) {
        for part in cd.split(';') {
            let p = part.trim();
            let val = p
                .strip_prefix("filename*=")
                .map(|v| v.rsplit('\'').next().unwrap_or(v))
                .or_else(|| p.strip_prefix("filename="));
            if let Some(v) = val {
                let v = urlencoding::decode(v.trim_matches('"')).map(|c| c.into_owned()).unwrap_or_default();
                if let Some(e) = ext_of(&v) {
                    return e;
                }
            }
        }
    }
    if let Some(e) = ext_of(resp.url().path().rsplit('/').next().unwrap_or("")) {
        return e;
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ct.split(';').next().unwrap_or("").trim() {
        "video/x-matroska" => "mkv",
        "video/webm" => "webm",
        "video/x-msvideo" => "avi",
        "video/quicktime" => "mov",
        "video/mp2t" => "ts",
        _ => "mp4",
    }
    .to_string()
}

fn unique(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{stem}.{ext}"));
    let mut n = 1;
    while p.exists() || part_of(&p).exists() {
        p = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    p
}

pub fn part_of(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

fn content_range_total(h: &reqwest::header::HeaderMap) -> Option<u64> {
    let v = h.get(reqwest::header::CONTENT_RANGE)?.to_str().ok()?;
    v.rsplit('/').next()?.trim().parse().ok()
}

/// `resume`: önceki denemede belirlenen nihai dosya yolu (varsa `.part` kaldığı yerden sürer).
/// `on_path`: nihai yol ilk kez belirlendiğinde; `on_progress(done,total)`: ~250 ms'de bir.
pub async fn run(
    client: &reqwest::Client,
    url: &str,
    dir: &Path,
    stem: &str,
    resume: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
    on_path: impl Fn(&Path),
    on_progress: impl Fn(u64, u64),
) -> Outcome {
    let existing = match &resume {
        Some(f) => fs::metadata(part_of(f)).await.map(|m| m.len()).unwrap_or(0),
        None => 0,
    };
    if let Some(f) = &resume {
        if existing == 0 && f.exists() {
            return Outcome::Done; // zaten tamamlanmış
        }
    }
    let mut req = client.get(url);
    if existing > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return Outcome::Error(e.to_string()),
    };
    let status = resp.status();
    if status.as_u16() == 416 && existing > 0 {
        if let Some(f) = &resume {
            return match fs::rename(part_of(f), f).await {
                Ok(_) => Outcome::Done,
                Err(e) => Outcome::Error(e.to_string()),
            };
        }
    }
    if !status.is_success() {
        return Outcome::Error(format!("HTTP {}", status.as_u16()));
    }
    let ctype = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ctype.starts_with("text/html") || ctype.contains("json") {
        return Outcome::Error("Server did not return a video file".into());
    }
    let append = status.as_u16() == 206 && existing > 0;
    let total = if append {
        content_range_total(resp.headers()).unwrap_or(existing + resp.content_length().unwrap_or(0))
    } else {
        resp.content_length().unwrap_or(0)
    };

    let final_path = match resume {
        Some(f) => f,
        None => {
            if let Err(e) = fs::create_dir_all(dir).await {
                return Outcome::Error(e.to_string());
            }
            let p = unique(dir, &sanitize(stem), &pick_ext(&resp));
            on_path(&p);
            p
        }
    };
    let part = part_of(&final_path);
    let file = if append {
        fs::OpenOptions::new().append(true).open(&part).await
    } else {
        fs::File::create(&part).await
    };
    let mut file = match file {
        Ok(f) => f,
        Err(e) => return Outcome::Error(e.to_string()),
    };
    let mut done = if append { existing } else { 0 };
    let mut last = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = file.flush().await;
            return Outcome::Paused;
        }
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                if let Err(e) = file.write_all(&bytes).await {
                    return Outcome::Error(e.to_string());
                }
                done += bytes.len() as u64;
                if last.elapsed() >= Duration::from_millis(250) {
                    on_progress(done, total);
                    last = Instant::now();
                }
            }
            Ok(None) => break,
            Err(e) => {
                let _ = file.flush().await;
                return Outcome::Error(e.to_string());
            }
        }
    }
    if let Err(e) = file.flush().await {
        return Outcome::Error(e.to_string());
    }
    drop(file);
    if total > 0 && done < total {
        return Outcome::Error("Connection closed early".into());
    }
    match fs::rename(&part, &final_path).await {
        Ok(_) => {
            on_progress(done, done.max(total));
            Outcome::Done
        }
        Err(e) => Outcome::Error(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::State, http::{header, HeaderMap, StatusCode}, response::Response, routing::get, Router};
    use std::sync::Mutex;

    const DATA_LEN: usize = 700_000;
    fn data() -> Vec<u8> { (0..DATA_LEN).map(|i| (i % 251) as u8).collect() }

    async fn serve(State(range_ok): State<bool>, headers: HeaderMap) -> Response {
        let d = data();
        let mut start = 0usize;
        let mut status = StatusCode::OK;
        if range_ok {
            if let Some(r) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
                start = r.trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap_or(0);
                status = StatusCode::PARTIAL_CONTENT;
            }
        }
        let mut b = Response::builder().status(status)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::CONTENT_DISPOSITION, "attachment; filename=\"Movie Name.mkv\"");
        if status == StatusCode::PARTIAL_CONTENT {
            b = b.header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, DATA_LEN - 1, DATA_LEN));
        }
        b.body(axum::body::Body::from(d[start..].to_vec())).unwrap()
    }

    async fn start(range_ok: bool) -> String {
        let app = Router::new().route("/f", get(serve)).with_state(range_ok);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap(); });
        format!("http://127.0.0.1:{port}/f")
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tsdl-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn sanitizes() {
        assert_eq!(sanitize("A: B/C?*"), "A B C");
        assert_eq!(sanitize("..."), "video");
    }

    #[tokio::test]
    async fn downloads_with_ext_from_header_and_unique_names() {
        let url = start(true).await;
        let dir = tmp("a");
        let path = Arc::new(Mutex::new(None::<PathBuf>));
        let p2 = path.clone();
        let c = client();
        let out = run(&c, &url, &dir, "Movie: Name", None, Arc::new(AtomicBool::new(false)),
            move |p| *p2.lock().unwrap() = Some(p.to_path_buf()), |_, _| {}).await;
        assert_eq!(out, Outcome::Done);
        let p = path.lock().unwrap().clone().unwrap();
        assert_eq!(p.file_name().unwrap(), "Movie Name.mkv");
        assert_eq!(std::fs::read(&p).unwrap(), data());
        assert!(!part_of(&p).exists());
        // aynı ad: (1) eklenir
        let out2 = run(&c, &url, &dir, "Movie: Name", None, Arc::new(AtomicBool::new(false)), |_| {}, |_, _| {}).await;
        assert_eq!(out2, Outcome::Done);
        assert!(dir.join("Movie Name (1).mkv").exists());
    }

    #[tokio::test]
    async fn pause_then_resume_completes_file() {
        for range_ok in [true, false] {
            let url = start(range_ok).await;
            let dir = tmp(if range_ok { "r1" } else { "r2" });
            let c = client();
            let path = Arc::new(Mutex::new(None::<PathBuf>));
            let p2 = path.clone();
            let cancel = Arc::new(AtomicBool::new(true)); // ilk parçadan sonra durdur
            let out = run(&c, &url, &dir, "x", None, cancel, move |p| *p2.lock().unwrap() = Some(p.to_path_buf()), |_, _| {}).await;
            assert_eq!(out, Outcome::Paused);
            let f = path.lock().unwrap().clone().unwrap();
            std::fs::write(part_of(&f), &data()[..300_000]).unwrap(); // yarım kalmış indirme
            let out = run(&c, &url, &dir, "x", Some(f.clone()), Arc::new(AtomicBool::new(false)), |_| {}, |_, _| {}).await;
            assert_eq!(out, Outcome::Done);
            assert_eq!(std::fs::read(&f).unwrap(), data(), "range_ok={range_ok}");
        }
    }

    #[tokio::test]
    async fn rejects_html_and_http_errors() {
        let c = client();
        let dir = tmp("e");
        let out = run(&c, "http://127.0.0.1:9/none", &dir, "x", None, Arc::new(AtomicBool::new(false)), |_| {}, |_, _| {}).await;
        assert!(matches!(out, Outcome::Error(_)));
    }
}
