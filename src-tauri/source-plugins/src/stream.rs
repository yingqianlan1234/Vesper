use super::{net, Result};
use reqwest::Url;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::{AbortHandle, JoinSet},
    time::timeout,
};

static LIVE: LazyLock<Mutex<HashMap<String, AbortHandle>>> = LazyLock::new(Default::default);
const LIMIT: u64 = 32 << 20;

pub fn close(handle: &str) {
    if let Some(task) = LIVE.lock().unwrap().remove(handle) {
        task.abort();
    }
}

// A separate cancellation key lets pause interrupt the full download as well.
pub async fn blob(url: String, key: String, remaining: u64) -> Result<Vec<u8>> {
    let task = {
        let mut live = LIVE.lock().unwrap();
        if !key.starts_with("blob:") || key.len() > 64 || live.contains_key(&key) || live.len() >= 4
        {
            return Err("媒体句柄不可用".into());
        }
        let task = tokio::spawn(async move {
            timeout(
                Duration::from_millis(remaining.min(25000)),
                super::download(&url, true),
            )
            .await
            .map_err(|_| "下载超时")?
        });
        live.insert(key.clone(), task.abort_handle());
        task
    };
    let result = task.await;
    LIVE.lock().unwrap().remove(&key);
    result.map_err(|_| "下载已取消")?
}

pub async fn open(input: &str) -> Result<String> {
    let url = net::parse(input)?;
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "媒体端口不可用")?;
    let addr = listener.local_addr().map_err(|_| "媒体地址不可用")?;
    let path = format!("/{:032x}", rand::random::<u128>());
    let handle = format!("http://{addr}{path}");
    let mut live = LIVE.lock().unwrap();
    if live.len() >= 4 {
        return Err("媒体句柄已满".into());
    }
    let key = handle.clone();
    let task = tokio::spawn(async move {
        // Dropping the JoinSet aborts DNS, HTTP and socket writes for every range.
        let mut jobs = JoinSet::new();
        let _ = timeout(Duration::from_secs(1800), async {
            while let Ok((socket, _)) = listener.accept().await {
                while jobs.try_join_next().is_some() {}
                if jobs.len() >= 8 {
                    continue;
                }
                let (url, path) = (url.clone(), path.clone());
                jobs.spawn(async move {
                    let _ = timeout(Duration::from_secs(30), serve(socket, &path, url)).await;
                });
            }
        })
        .await;
        LIVE.lock().unwrap().remove(&key);
    });
    live.insert(handle.clone(), task.abort_handle());
    Ok(handle)
}

fn range_value(value: &str) -> Option<&str> {
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    if a.is_empty() && b.is_empty() {
        return None;
    }
    for part in [a, b] {
        if !part.is_empty() {
            part.parse::<u64>().ok()?;
        }
    }
    Some(value)
}

fn parse_request<'a>(buf: &'a [u8], path: &str) -> Option<Option<&'a str>> {
    let mut lines = std::str::from_utf8(buf).ok()?.lines();
    if lines.next()? != format!("GET {path} HTTP/1.1") {
        return None;
    }
    let mut range = None;
    for line in lines.take_while(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("range") {
            if range.is_some() {
                return None;
            }
            range = Some(range_value(value.trim())?);
        }
    }
    Some(range)
}

async fn serve(mut socket: TcpStream, path: &str, url: Url) -> Option<()> {
    let mut buf = [0; 8192];
    let mut n = 0;
    loop {
        let count = socket.read(&mut buf[n..]).await.ok()?;
        if count == 0 {
            return None;
        }
        n += count;
        if buf[..n].ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let range = parse_request(&buf[..n], path)?;
    let mut upstream = net::request(url, &serde_json::Value::Null, range)
        .await
        .ok()?;
    let status = upstream.status();
    if !matches!(status.as_u16(), 200 | 206) || upstream.content_length().unwrap_or(0) > LIMIT {
        return None;
    }
    let mut head = format!("HTTP/1.1 {status}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n");
    let headers = upstream.headers();
    let mime = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .filter(|v| v.starts_with("audio/"))
        .unwrap_or("application/octet-stream");
    head.push_str(&format!("Content-Type: {mime}\r\n"));
    for name in ["content-length", "accept-ranges", "content-range"] {
        if let Some(value) = headers.get(name) {
            let value = value.to_str().ok()?;
            if name == "content-range" && value.split_once('/')?.1.parse::<u64>().ok()? > LIMIT {
                return None;
            }
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    head.push_str("\r\n");
    socket.write_all(head.as_bytes()).await.ok()?;
    let mut size = 0;
    while let Some(chunk) = upstream.chunk().await.ok()? {
        size += chunk.len() as u64;
        if size > LIMIT {
            return None;
        }
        socket.write_all(&chunk).await.ok()?;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn range_requires_correct_handle() {
        let req = b"GET /token HTTP/1.1\r\nCookie: secret\r\nRange: bytes=10-50\r\n\r\n";
        assert_eq!(parse_request(req, "/token"), Some(Some("bytes=10-50")));
        assert_eq!(parse_request(req, "/other"), None);
    }
    #[test]
    fn handle_lifecycle() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                assert!(open("http://169.254.169.254/").await.is_err());
                assert!(open("http://192.168.1.1/").await.is_err());
                assert_eq!(range_value("bytes=100-"), Some("bytes=100-"));
                assert!(range_value("bytes=1-2,3-4").is_none());
                let (mut client, server) = tokio::io::duplex(16);
                let task = tokio::spawn(async move {
                    let mut jobs = JoinSet::new();
                    jobs.spawn(async move {
                        let _connection = server;
                        std::future::pending::<()>().await;
                    });
                    jobs.join_next().await;
                });
                LIVE.lock()
                    .unwrap()
                    .insert("test".into(), task.abort_handle());
                tokio::task::yield_now().await;
                close("test");
                let mut byte = [0];
                assert_eq!(
                    timeout(Duration::from_secs(1), client.read(&mut byte))
                        .await
                        .unwrap()
                        .unwrap(),
                    0
                );
            });
    }
}
