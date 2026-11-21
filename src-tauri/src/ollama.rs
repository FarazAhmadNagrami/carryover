//! Local generation through Ollama's HTTP API (never leaves the machine).

use std::time::Duration;

use futures_util::StreamExt;
use serde::Deserialize;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};

#[derive(Deserialize)]
struct Line {
    #[serde(default)]
    response: String,
    #[serde(default)]
    done: bool,
    error: Option<String>,
}

/// Splits an NDJSON byte stream into complete lines across chunk boundaries.
#[derive(Default)]
pub struct LineBuffer {
    buf: Vec<u8>,
}

impl LineBuffer {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut lines = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let s = String::from_utf8_lossy(&line).trim().to_string();
            if !s.is_empty() {
                lines.push(s);
            }
        }
        lines
    }
}

pub async fn generate(
    http: &reqwest::Client,
    base_url: &str,
    model: &str,
    prompt: &str,
    timeout: Duration,
    cancel: oneshot::Receiver<()>,
    mut on_chunk: impl FnMut(&str),
) -> AppResult<String> {
    let work = async {
        let resp = http
            .post(format!("{base_url}/api/generate"))
            .json(&serde_json::json!({ "model": model, "prompt": prompt, "stream": true }))
            .send()
            .await
            .map_err(|e| AppError::Provider(format!("Ollama is not reachable: {e}")))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let msg = serde_json::from_str::<serde_json::Value>(&body)
                .ok()
                .and_then(|v| v.get("error")?.as_str().map(String::from))
                .unwrap_or(body);
            return Err(AppError::Provider(format!("Ollama {status}: {msg}")));
        }

        let mut full = String::new();
        let mut lines = LineBuffer::default();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            for raw in lines.push(&chunk?) {
                let line: Line = serde_json::from_str(&raw)?;
                if let Some(err) = line.error {
                    return Err(AppError::Provider(format!("Ollama: {err}")));
                }
                if !line.response.is_empty() {
                    on_chunk(&line.response);
                    full.push_str(&line.response);
                }
                if line.done {
                    return Ok(full);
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

    #[test]
    fn line_buffer_joins_lines_split_across_chunks() {
        let mut b = LineBuffer::default();
        assert!(b.push(b"{\"respo").is_empty());
        assert_eq!(
            b.push(b"nse\":\"a\"}\n{\"x\":1}\n\n{"),
            vec![r#"{"response":"a"}"#, r#"{"x":1}"#]
        );
        assert_eq!(b.push(b"}\n"), vec!["{}"]);
    }

    /// Minimal one-shot HTTP server standing in for Ollama.
    async fn fake_ollama(status: &'static str, body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = sock.read(&mut buf).await;
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn streams_tokens_until_done() {
        let url = fake_ollama(
            "200 OK",
            "{\"response\":\"Hel\",\"done\":false}\n{\"response\":\"lo\",\"done\":false}\n{\"response\":\"\",\"done\":true}\n",
        )
        .await;
        let (_tx, rx) = oneshot::channel();
        let mut chunks = vec![];
        let out = generate(
            &reqwest::Client::new(),
            &url,
            "m",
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
    async fn surfaces_ollama_errors() {
        let url = fake_ollama("404 Not Found", r#"{"error":"model 'x' not found"}"#).await;
        let (_tx, rx) = oneshot::channel();
        let err = generate(
            &reqwest::Client::new(),
            &url,
            "x",
            "hi",
            Duration::from_secs(10),
            rx,
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("model 'x' not found"), "{err}");
    }
}
