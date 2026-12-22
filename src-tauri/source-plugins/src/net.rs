use super::Result;
use reqwest::{redirect::Policy, Client, Url};
use serde_json::{json, Value};
use std::{
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

static CALLS: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
                && !(a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
                && ip.octets() != [168, 63, 129, 16]
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}
pub fn parse(input: &str) -> Result<Url> {
    let u = Url::parse(input).map_err(|_| "无效 URL")?;
    if !matches!(u.scheme(), "http" | "https")
        || !u.username().is_empty()
        || u.password().is_some()
        || input.len() > 8192
    {
        return Err("只允许 HTTP(S)".into());
    }
    if let Ok(ip) = u
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .parse()
    {
        if !public(ip) {
            return Err("拒绝非公网地址".into());
        }
    }
    Ok(u)
}

fn redirect(base: &Url, location: &str) -> Result<Url> {
    parse(base.join(location).map_err(|_| "无效重定向")?.as_str())
}

fn charge(calls: &mut Vec<Instant>, now: Instant) -> Result<()> {
    calls.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
    if calls.len() >= 60 {
        return Err("插件请求过于频繁".into());
    }
    calls.push(now);
    Ok(())
}

fn append(data: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<()> {
    if data.len() + chunk.len() > limit {
        return Err("响应超过大小限制".into());
    }
    data.extend_from_slice(chunk);
    Ok(())
}

async fn download(mut u: Url, options: &Value, limit: usize) -> Result<(Value, Vec<u8>)> {
    let mut method = options["method"].as_str().unwrap_or("GET").to_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "HEAD") {
        return Err("请求方法不支持".into());
    }
    for hop in 0..=4 {
        {
            let mut calls = CALLS.lock().map_err(|_| "限流器不可用")?;
            charge(&mut calls, Instant::now())?;
        }
        let host = u.host_str().ok_or("缺少主机")?.trim_matches(['[', ']']);
        let addresses: Vec<_> =
            tokio::net::lookup_host((host, u.port_or_known_default().ok_or("缺少端口")?))
                .await
                .map_err(|e| format!("DNS: {e}"))?
                .collect();
        if addresses.is_empty() || addresses.iter().any(|a| !public(a.ip())) {
            return Err("拒绝非公网地址".into());
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .resolve_to_addrs(host, &addresses)
            .build()
            .map_err(|e| e.to_string())?;
        let mut req = client.request(method.parse().map_err(|_| "方法无效")?, u.clone());
        if hop == 0 {
            if let Some(headers) = options["headers"].as_object() {
                for (k, v) in headers {
                    if matches!(
                        k.to_ascii_lowercase().as_str(),
                        "accept"
                            | "content-type"
                            | "user-agent"
                            | "referer"
                            | "range"
                            | "authorization"
                            | "x-api-key"
                            | "origin"
                    ) {
                        req = req.header(k, v.as_str().ok_or("请求头格式错误")?);
                    }
                }
            }
            if method == "POST" {
                if options["form"].is_object() {
                    req = req.form(&options["form"])
                } else if let Some(body) = options["body"].as_str() {
                    req = req.body(body.to_owned())
                } else if !options["body"].is_null() {
                    req = req.json(&options["body"])
                }
            }
        }
        let mut res = req
            .send()
            .await
            .map_err(|e| format!("HTTP: {:?}", e.without_url()))?;
        let status = res.status();
        if status.is_redirection() {
            let location = res
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or("缺少重定向地址")?;
            u = redirect(&u, location)?;
            if method == "POST" && matches!(status.as_u16(), 307 | 308) {
                return Err("拒绝转发 POST 数据".into());
            }
            method = "GET".into();
            continue;
        }
        let headers: serde_json::Map<_, _> = res
            .headers()
            .iter()
            .filter_map(|(k, v)| Some((k.to_string(), json!(v.to_str().ok()?))))
            .collect();
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|e| e.without_url().to_string())? {
            append(&mut data, &chunk, limit)?;
        }
        return Ok((
            json!({"statusCode":status.as_u16(),"statusMessage":status.canonical_reason(),"headers":headers}),
            data,
        ));
    }
    Err("重定向次数超限".into())
}
pub async fn get(url: &str, options: &Value, audio: bool) -> Result<(Value, Vec<u8>)> {
    tokio::time::timeout(
        Duration::from_secs(if audio { 25 } else { 8 }),
        download(parse(url)?, options, if audio { 32 << 20 } else { 1 << 20 }),
    )
    .await
    .map_err(|_| "网络超时")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redirect_policy() {
        let url = parse("https://example.com/a").unwrap();
        let next = redirect(&url, "/redirect").unwrap();
        assert_eq!(next.as_str(), "https://example.com/redirect");
        for target in [
            "//127.0.0.1",
            "http://169.254.169.254",
            "file:///etc",
            "//[::1]",
            "https://a:b@example.com",
        ] {
            assert!(redirect(&next, target).is_err());
        }
    }
    #[test]
    fn rate_and_response_limits() {
        let now = Instant::now();
        let mut calls = Vec::new();
        for _ in 0..60 {
            charge(&mut calls, now).unwrap();
        }
        assert!(charge(&mut calls, now + Duration::from_secs(59)).is_err());
        assert!(charge(&mut calls, now + Duration::from_secs(60)).is_ok());
        let mut data = vec![0; 5];
        append(&mut data, &[1, 2, 3], 8).unwrap();
        assert!(append(&mut data, &[4], 8).is_err());
        assert_eq!(data.len(), 8);
    }
    #[test]
    fn address_policy() {
        for url in [
            "file:///tmp",
            "http://127.1",
            "http://0x7f000001",
            "https://[::ffff:127.0.0.1]",
            "http://[fe80::1]",
            "http://[::1]",
            "http://[fc00::1]",
            "http://169.254.169.254",
            "http://10.2.3.4",
            "http://100.100.100.200",
            "http://172.16.0.1",
            "http://192.168.0.1",
            "http://168.63.129.16",
        ] {
            assert!(parse(url).is_err(), "{url}")
        }
        assert!(parse("https://1.1.1.1/x").is_ok());
    }
}
