//! OpenAI-compatible local servers (LM Studio, llama.cpp, vLLM, a user's own
//! fine-tuned model). Only loopback URLs are accepted, so these really are local.

use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};
use crate::ollama::LineBuffer;
use crate::providers::is_valid_model_name;

/// Mirrors `LocalEndpoint` in core/providers/endpoint.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
}

/// Same rules as `validateEndpoint` in TypeScript; enforced here too because
/// the host must not trust the webview.
pub fn validate(e: &Endpoint) -> AppResult<()> {
    let bad = |m: &str| Err(AppError::Invalid(m.into()));
    if !e.id.starts_with("endpoint:") || e.id.len() > 60 {
        return bad("invalid endpoint id");
    }
    if e.name.trim().is_empty() || e.name.len() > 40 {
        return bad("invalid endpoint name");
    }
    if !is_valid_model_name(&e.model) {
        return bad("invalid model name");
    }
    let url =
        reqwest::Url::parse(&e.base_url).map_err(|_| AppError::Invalid("invalid URL".into()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return bad("URL must be http or https");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return bad("URL must not contain credentials");
    }
    match url.host() {
        Some(url::Host::Domain("localhost")) => Ok(()),
        Some(url::Host::Ipv4(ip)) if ip.is_loopback() => Ok(()),
        Some(url::Host::Ipv6(ip)) if ip.is_loopback() => Ok(()),
        _ => bad("only servers on this computer are allowed"),
    }
}

fn url(e: &Endpoint, path: &str) -> String {
    format!("{}/{path}", e.base_url.trim_end_matches('/'))
}

/// Quick reachability check for the setup screen and the provider list.
pub async fn ping(http: &reqwest::Client, e: &Endpoint) -> Result<(), String> {
    match http
        .get(url(e, "models"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => Ok(()),
        Ok(r) => Err(format!("{} answered {}", e.base_url, r.status())),
        Err(_) => Err(format!("No server running at {}", e.base_url)),
    }
}

#[derive(Deserialize)]
struct Chunk {
    #[serde(default)]
    choices: Vec<Choice>,
}
#[derive(Deserialize)]
struct Choice {
    #[serde(default)]
    delta: Delta,
}
#[derive(Deserialize, Default)]
struct Delta {
    content: Option<String>,
}

/// Stream a chat completion (`stream: true`, server-sent events).
pub async fn generate(
    http: &reqwest::Client,
    e: &Endpoint,
    prompt: &str,
    timeout: Duration,
    cancel: oneshot::Receiver<()>,
    mut on_chunk: impl FnMut(&str),
) -> AppResult<String> {
    validate(e)?;
    let work = async {
        let resp = http
            .post(url(e, "chat/completions"))
            .json(&serde_json::json!({
                "model": e.model,
                "stream": true,
                "messages": [{ "role": "user", "content": prompt }],
            }))
            .send()
            .await
            .map_err(|_| AppError::Provider(format!("No server running at {}", e.base_url)))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let msg = serde_json::from_str::<serde_json::Value>(&body)
                .ok()
                .and_then(|v| {
                    v.pointer("/error/message")
                        .and_then(|m| m.as_str())
                        .map(String::from)
                })
                .unwrap_or(body);
            return Err(AppError::Provider(format!("{} {status}: {msg}", e.name)));
        }
        let mut full = String::new();
        let mut lines = LineBuffer::default();
        let mut stream = resp.bytes_stream();
        while let Some(bytes) = stream.next().await {
            for line in lines.push(&bytes?) {
                let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                    continue;
                };
                if data == "[DONE]" {
                    return Ok(full);
                }
                let chunk: Chunk = serde_json::from_str(data)?;
                if let Some(text) = chunk
                    .choices
                    .into_iter()
                    .next()
                    .and_then(|c| c.delta.content)
                    && !text.is_empty()
                {
                    on_chunk(&text);
                    full.push_str(&text);
                }
            }
        }
        Ok(full)
    };
    tokio::select! {
        r = work => r,
        _ = tokio::time::sleep(timeout) => Err(AppError::Provider(format!("timed out after {}s", timeout.as_secs()))),
        _ = cancel => Err(AppError::Provider("cancelled".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn ep(base_url: &str) -> Endpoint {
        Endpoint {
            id: "endpoint:test".into(),
            name: "Test".into(),
            base_url: base_url.into(),
            model: "m".into(),
        }
    }

    #[test]
    fn accepts_only_loopback_urls() {
        for ok in [
            "http://127.0.0.1:1234/v1",
            "http://localhost:8080/v1",
            "http://[::1]:1/v1",
            "http://127.9.9.9/v1",
        ] {
            assert!(validate(&ep(ok)).is_ok(), "{ok}");
        }
        for bad in [
            "https://api.openai.com/v1",
            "http://192.168.1.2:1234/v1",
            "http://localhost.evil.com/v1",
            "file:///etc/passwd",
            "http://u:p@127.0.0.1/v1",
            "not a url",
        ] {
            assert!(validate(&ep(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_bad_ids_and_models() {
        let mut e = ep("http://127.0.0.1/v1");
        e.id = "claude-cli".into();
        assert!(validate(&e).is_err());
        let mut e = ep("http://127.0.0.1/v1");
        e.model = "x y".into();
        assert!(validate(&e).is_err());
    }

    async fn fake_server(body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = sock.read(&mut buf).await;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });
        format!("http://{addr}/v1")
    }

    #[tokio::test]
    async fn streams_server_sent_events() {
        let base = fake_server(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n\
             : keep-alive\n\n\
             data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n\
             data: [DONE]\n\n",
        )
        .await;
        let (_tx, rx) = oneshot::channel();
        let mut chunks = vec![];
        let out = generate(
            &reqwest::Client::new(),
            &ep(&base),
            "hi",
            Duration::from_secs(10),
            rx,
            |c| chunks.push(c.to_string()),
        )
        .await
        .unwrap();
        assert_eq!(out, "Hello");
        assert_eq!(chunks, ["Hel", "lo"]);
    }

    #[tokio::test]
    async fn reports_an_unreachable_server() {
        let (_tx, rx) = oneshot::channel();
        let err = generate(
            &reqwest::Client::new(),
            &ep("http://127.0.0.1:9/v1"),
            "hi",
            Duration::from_secs(5),
            rx,
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("No server running"), "{err}");
    }
}
