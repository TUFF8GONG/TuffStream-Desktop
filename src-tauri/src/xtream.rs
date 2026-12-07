use std::collections::HashMap;
use std::time::Duration;
use url::Url;

/// Xtream API istemcisi (JSON isteklerinde zaman aşımı var).
pub fn api_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("TuffStream")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()
        .expect("http client")
}

pub fn normalize(server: &str) -> String {
    let s = server.trim().trim_end_matches('/');
    if s.starts_with("http://") || s.starts_with("https://") {
        s.to_string()
    } else {
        format!("http://{s}")
    }
}

/// player_api.php çağrısı. Sunucular sayıyı bazen yazı olarak döndürür; bu yüzden ham JSON verilir.
pub async fn call(
    client: &reqwest::Client,
    server: &str,
    user: &str,
    pass: &str,
    action: Option<&str>,
    params: &HashMap<String, String>,
) -> Result<serde_json::Value, String> {
    let mut url = Url::parse(&format!("{}/player_api.php", normalize(server)))
        .map_err(|e| format!("Invalid server address: {e}"))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("username", user);
        q.append_pair("password", pass);
        if let Some(a) = action {
            q.append_pair("action", a);
        }
        for (k, v) in params {
            q.append_pair(k, v);
        }
    }
    let resp = client.get(url).send().await.map_err(|e| format!("Connection error: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| format!("Read error: {e}"))?;
    serde_json::from_str(&text).map_err(|_| "The server did not return a valid response".to_string())
}

/// Yönlendirme izlemeyen istemci (http_json yönlendirmeleri kendisi, yöntemi koruyarak izler).
pub fn raw_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("TuffStream")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("http client")
}

/// Genel JSON isteği (Jellyfin için). POST istekleri 301/302 yönlendirmesinde GET'e dönmesin diye
/// yönlendirme elle, yöntem ve gövde korunarak izlenir (yalnızca aynı sunucu adı). Hata iletilerinde adres yer almaz.
pub async fn http_json(
    client: &reqwest::Client,
    method: &str,
    url: &str,
    headers: HashMap<String, String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "Bad method".to_string())?;
    let mut u = Url::parse(url).map_err(|e| format!("Invalid address: {e}"))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("Invalid address scheme".into());
    }
    let host = u.host_str().unwrap_or("").to_string();
    for _ in 0..5 {
        let mut req = client.request(m.clone(), u.clone());
        for (k, v) in &headers {
            req = req.header(k, v);
        }
        if let Some(b) = &body {
            req = req.json(b);
        }
        let resp = req.send().await.map_err(|e| format!("Connection error: {}", e.without_url()))?;
        let st = resp.status();
        if st.is_redirection() {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) {
                let next = u.join(loc).map_err(|e| format!("Bad redirect: {e}"))?;
                if next.host_str().unwrap_or("") != host || (next.scheme() != "http" && next.scheme() != "https") {
                    return Err("Redirected to another server".into());
                }
                u = next;
                continue;
            }
        }
        let text = resp.text().await.map_err(|e| format!("Read error: {}", e.without_url()))?;
        if !st.is_success() {
            let snip: String = text.trim().chars().take(160).collect();
            return Err(if snip.is_empty() { format!("HTTP {}", st.as_u16()) } else { format!("HTTP {}: {}", st.as_u16(), snip) });
        }
        if text.trim().is_empty() {
            return Ok(serde_json::Value::Null);
        }
        return serde_json::from_str(&text).map_err(|_| "The server did not return a valid response".to_string());
    }
    Err("Too many redirects".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes() {
        assert_eq!(normalize(" host:8080/ "), "http://host:8080");
        assert_eq!(normalize("https://a.b"), "https://a.b");
    }

    #[tokio::test]
    async fn post_survives_redirect_and_reports_body() {
        use axum::{http::StatusCode, response::Redirect, routing::post, Json, Router};
        let app = Router::new()
            .route("/a", post(|| async { Redirect::permanent("/b") }))
            .route("/b", post(|Json(v): Json<serde_json::Value>| async move { Json(v) }))
            .route("/bad", post(|| async { (StatusCode::BAD_REQUEST, "nope") }));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        let c = raw_client();
        let body = serde_json::json!({"Username":"u","Pw":"p"});
        let ok = http_json(&c, "POST", &format!("http://127.0.0.1:{port}/a"), HashMap::new(), Some(body.clone())).await.unwrap();
        assert_eq!(ok, body);
        let err = http_json(&c, "POST", &format!("http://127.0.0.1:{port}/bad"), HashMap::new(), Some(body)).await.unwrap_err();
        assert_eq!(err, "HTTP 400: nope");
    }
}
