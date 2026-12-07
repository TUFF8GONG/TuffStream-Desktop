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

/// Genel JSON isteği (Jellyfin için). Hata iletilerinde adres/parola sızmaması için URL çıkarılır.
pub async fn http_json(
    client: &reqwest::Client,
    method: &str,
    url: &str,
    headers: HashMap<String, String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "Bad method".to_string())?;
    let u = Url::parse(url).map_err(|e| format!("Invalid address: {e}"))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("Invalid address scheme".into());
    }
    let mut req = client.request(m, u);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().await.map_err(|e| format!("Connection error: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| format!("Read error: {}", e.without_url()))?;
    if text.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&text).map_err(|_| "The server did not return a valid response".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes() {
        assert_eq!(normalize(" host:8080/ "), "http://host:8080");
        assert_eq!(normalize("https://a.b"), "https://a.b");
    }
}
