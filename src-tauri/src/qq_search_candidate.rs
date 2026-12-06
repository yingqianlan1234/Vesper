use crate::qq_track::map_track;
use serde_json::{json, Value};
use std::time::Duration;

const SEARCH_URL: &str = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp";
const SUGGEST_URL: &str = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SearchError {
    InvalidInput,
    Timeout,
    Network,
    Http(u16),
    Business(i64),
    InvalidResponse,
    TooLarge,
}

pub(crate) fn error_message(e: SearchError) -> (&'static str, &'static str) {
    use SearchError::*;
    match e {
        InvalidInput => ("validation", "搜索参数无效"),
        Timeout => ("timeout", "QQ 社区搜索请求超时"),
        Network => ("network", "无法连接 QQ 社区搜索"),
        Http(_) => ("http", "QQ 社区搜索 HTTP 请求失败"),
        Business(_) => ("business", "QQ 社区搜索返回业务错误"),
        InvalidResponse | TooLarge => ("invalid-response", "QQ 社区搜索返回数据异常"),
    }
}

fn validate(query: &str, page: u32, page_size: u32) -> Result<(), SearchError> {
    if query.trim().is_empty()
        || query.chars().count() > 200
        || !(1..=1000).contains(&page)
        || !(1..=40).contains(&page_size)
    {
        return Err(SearchError::InvalidInput);
    }
    Ok(())
}

// Fixed origin and isolated client: no account state, redirects, proxy, or retries.
pub(crate) async fn search(
    query: &str,
    page: u32,
    page_size: u32,
) -> Result<(u16, Value), SearchError> {
    validate(query, page, page_size)?;
    let request = isolated_get(SEARCH_URL, Duration::from_secs(15))?
        .query(&[("w", query), ("format", "json")])
        .query(&[("p", page), ("n", page_size)]);
    let (status, body) = read_body(request, 1024 * 1024).await?;
    map_search(&body, page, page_size).map(|value| (status, value))
}

pub(crate) async fn suggest(query: &str) -> Result<Value, SearchError> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 100 {
        return Err(SearchError::InvalidInput);
    }
    let request = isolated_get(SUGGEST_URL, Duration::from_secs(6))?.query(&[
        ("is_xml", "0"),
        ("format", "json"),
        ("key", trimmed),
    ]);
    let (_, body) = read_body(request, 256 * 1024).await?;
    let raw = serde_json::from_slice(&body).map_err(|_| SearchError::InvalidResponse)?;
    parse_suggest(&raw)
}

pub(crate) fn parse_suggest(raw: &Value) -> Result<Value, SearchError> {
    check_code(raw)?;
    Ok(crate::suggest_items(
        raw,
        &[
            ("/data/song/itemlist", "song", 4),
            ("/data/singer/itemlist", "artist", 2),
            ("/data/album/itemlist", "album", 2),
        ],
        |kind, row, name| {
            let singer = row["singer"].as_str().unwrap_or("").trim();
            let sub = match kind {
                "artist" => "歌手",
                "album" if singer.is_empty() => "专辑",
                _ => singer,
            };
            let query = if kind == "song" && !singer.is_empty() {
                format!("{name} {singer}")
            } else {
                name.to_owned()
            };
            (sub.to_owned(), query)
        },
    ))
}

fn isolated_get(url: &str, timeout: Duration) -> Result<reqwest::RequestBuilder, SearchError> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| SearchError::Network)?;
    Ok(client
        .get(url)
        .header(reqwest::header::REFERER, "https://y.qq.com/"))
}

async fn read_body(
    request: reqwest::RequestBuilder,
    max_bytes: usize,
) -> Result<(u16, Vec<u8>), SearchError> {
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            SearchError::Timeout
        } else {
            SearchError::Network
        }
    })?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(SearchError::Http(status));
    }
    if response
        .content_length()
        .is_some_and(|n| n > max_bytes as u64)
    {
        return Err(SearchError::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| {
        if e.is_timeout() {
            SearchError::Timeout
        } else {
            SearchError::Network
        }
    })? {
        if chunk.len() > max_bytes - body.len() {
            return Err(SearchError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok((status, body))
}

fn check_code(root: &Value) -> Result<(), SearchError> {
    let code = root
        .get("code")
        .and_then(Value::as_i64)
        .ok_or(SearchError::InvalidResponse)?;
    if code != 0 {
        return Err(SearchError::Business(code));
    }
    Ok(())
}

fn map_search(body: &[u8], page: u32, page_size: u32) -> Result<Value, SearchError> {
    let root: Value = serde_json::from_slice(body).map_err(|_| SearchError::InvalidResponse)?;
    check_code(&root)?;
    let song = root.pointer("/data/song");
    let items = song
        .and_then(|song| song.get("list"))
        .and_then(Value::as_array);
    if let Some(code) = root
        .get("subcode")
        .and_then(Value::as_i64)
        .filter(|&code| code != 0)
    {
        // QQ reports no matches and out-of-range pages as empty results with subcodes.
        let empty_page = (code == 10_003 || (code == -10_002 && page > 1))
            && items.is_some_and(Vec::is_empty)
            && song
                .and_then(|song| song.get("totalnum"))
                .and_then(Value::as_u64)
                == Some(0);
        if !empty_page {
            return Err(SearchError::Business(code));
        }
    }
    let items = items.ok_or(SearchError::InvalidResponse)?;
    if items.len() > page_size as usize {
        return Err(SearchError::InvalidResponse);
    }
    let songs = items
        .iter()
        .map(map_track)
        .collect::<crate::Result<Vec<_>>>()
        .map_err(|_| SearchError::InvalidResponse)?;
    // Search totals can be capped by QQ. Preserve manual pagination.
    Ok(json!({"result":{"songs":songs,"songCount":null},"page":page,"hasMore":null}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggest_applies_quotas_and_deduplicates_queries() {
        let raw = json!({"code":0,"data":{
            "song":{"itemlist":[{"name":"A","singer":"One"},{"name":"a one"},{"name":"B"},
                                {"name":"C"},{"name":"D"},{"name":"extra"}]},
            "singer":{"itemlist":[{"name":"b"},{"name":"E"},{"name":"F"},{"name":"extra"}]},
            "album":{"itemlist":[{"name":"G","singer":"Two"},{"name":"H"},{"name":"extra"}]}
        }});
        let expected = [
            ("song", "A", "One", "A One"),
            ("song", "B", "", "B"),
            ("song", "C", "", "C"),
            ("song", "D", "", "D"),
            ("artist", "E", "歌手", "E"),
            ("artist", "F", "歌手", "F"),
            ("album", "G", "Two", "G"),
            ("album", "H", "专辑", "H"),
        ]
        .map(|(kind, text, sub, query)| json!({ "kind":kind,"text":text,"sub":sub,"query":query }));
        assert_eq!(parse_suggest(&raw), Ok(json!({"items":expected})));
    }

    #[test]
    fn suggest_checks_business_code_and_handles_empty_results() {
        assert_eq!(parse_suggest(&json!({})), Err(SearchError::InvalidResponse));
        assert_eq!(
            parse_suggest(&json!({"code":4})),
            Err(SearchError::Business(4))
        );
        assert_eq!(parse_suggest(&json!({"code":0})), Ok(json!({"items":[]})));
    }

    #[test]
    fn suggest_rejects_empty_and_overlong_input() {
        tauri::async_runtime::block_on(async {
            for query in ["", "  ", &"字".repeat(101)] {
                assert_eq!(suggest(query).await, Err(SearchError::InvalidInput));
            }
        });
    }
    fn wrap(song: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"code":0,"subcode":0,"data":{"song":song}})).unwrap()
    }
    fn fixture() -> Value {
        json!({"songmid":"m","songname":"n","singer":[{"name":"a"},{"name":"b"}],"albumname":"c"})
    }
    #[test]
    fn errors_are_classified_without_sensitive_details() {
        use SearchError::*;
        for (e, kind) in [
            (InvalidInput, "validation"),
            (Timeout, "timeout"),
            (Network, "network"),
            (Http(503), "http"),
            (Business(5), "business"),
            (InvalidResponse, "invalid-response"),
            (TooLarge, "invalid-response"),
        ] {
            let (actual, message) = error_message(e);
            assert_eq!(actual, kind);
            assert!(!message.contains("503"));
        }
    }
    #[test]
    fn maps_and_keeps_total_unknown_even_when_claimed() {
        let mut paid = fixture();
        paid["albummid"] = json!("ALB1");
        paid["media_mid"] = json!("");
        paid["strMediaMid"] = json!("MEDIA1");
        paid["interval"] = json!(210);
        paid["pay"] = json!({"payplay":1});
        let mut free = fixture();
        free["pay"] = json!({"payplay":0});
        let v = map_search(
            &wrap(json!({"list":[fixture(),paid,free],"totalnum":12})),
            2,
            5,
        )
        .unwrap();
        assert_eq!(
            v["result"]["songs"][0],
            json!({"id":"m","name":"n","artists":[{"name":"a"},{"name":"b"}],"album":{"name":"c","picUrl":null},"duration":0,"mediaMid":null,"vip":false})
        );
        assert_eq!(
            v["result"]["songs"][1]["album"]["picUrl"],
            "https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg"
        );
        assert_eq!(v["result"]["songs"][1]["vip"], true);
        assert_eq!(v["result"]["songs"][1]["mediaMid"], "MEDIA1");
        assert_eq!(v["result"]["songs"][1]["duration"], 210_000);
        assert_eq!(v["result"]["songs"][2]["vip"], false);
        assert!(v["result"]["songCount"].is_null());
        assert!(v["hasMore"].is_null());
        let empty = map_search(&wrap(json!({"list":[]})), 1, 5).unwrap();
        assert_eq!(empty["result"]["songs"], json!([]));
        assert!(empty["hasMore"].is_null());
    }
    #[test]
    fn rejects_bad_input_business_and_shapes() {
        for (q, p, n) in [
            (" ", 1, 5),
            ("x", 0, 5),
            ("x", 1001, 5),
            ("x", 1, 0),
            ("x", 1, 41),
        ] {
            assert_eq!(validate(q, p, n), Err(SearchError::InvalidInput));
        }
        assert_eq!(map_search(b"{}", 1, 5), Err(SearchError::InvalidResponse));
        assert_eq!(
            map_search(br#"{"code":4}"#, 1, 5),
            Err(SearchError::Business(4))
        );
        assert_eq!(
            map_search(br#"{"code":0,"subcode":7}"#, 1, 5),
            Err(SearchError::Business(7))
        );
        let mut bad = fixture();
        bad["singer"] = json!([]);
        assert_eq!(
            map_search(&wrap(json!({"list":[bad]})), 1, 5),
            Err(SearchError::InvalidResponse)
        );
        assert_eq!(
            map_search(&wrap(json!({"list":[fixture(),fixture()]})), 1, 1),
            Err(SearchError::InvalidResponse)
        );
        assert_eq!(
            map_search(&wrap(json!({"list":[{"mid":"m","name":"n"}]})), 1, 5),
            Err(SearchError::InvalidResponse)
        );
    }

    #[test]
    fn accepts_qq_empty_page_subcodes_with_an_empty_list() {
        for (subcode, page) in [(10_003, 1), (-10_002, 121)] {
            let body = json!({"code":0,"subcode":subcode,"data":{"song":{"list":[],"totalnum":0}}});
            let empty = map_search(&serde_json::to_vec(&body).unwrap(), page, 5).unwrap();
            assert_eq!(empty["result"]["songs"], json!([]));
            assert_eq!(empty["page"], page);
        }
        assert_eq!(
            map_search(br#"{"code":0,"subcode":10003}"#, 1, 5),
            Err(SearchError::Business(10_003))
        );
    }

    #[test]
    #[ignore = "requires network; anonymous read-only"]
    fn anonymous_qq_search_returns_distinct_batches() {
        tauri::async_runtime::block_on(async {
            let (_, first) = search("周杰伦", 1, 25).await.unwrap();
            let (_, second) = search("周杰伦", 2, 25).await.unwrap();
            let first_songs = first["result"]["songs"].as_array().unwrap();
            let second_songs = second["result"]["songs"].as_array().unwrap();
            assert_eq!(first_songs.len(), 25);
            assert_eq!(second_songs.len(), 25);
            assert_ne!(first_songs, second_songs);
            let (_, empty) = search("jfkzvpmqxtlqfmpzclkqpnvqxjvtkfxzvqpywtkmgcnvzqxkwv", 1, 25)
                .await
                .unwrap();
            assert_eq!(empty["result"]["songs"], json!([]));
        });
    }
}
