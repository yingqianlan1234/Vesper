use crate::{err, Result};
use serde_json::{json, Value};

pub(crate) fn id(value: &Value) -> Option<String> {
    let s = value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_u64().map(|n| n.to_string()))?;
    if !s.is_empty() && s.len() <= 32 && s.bytes().all(|c| c.is_ascii_alphanumeric()) {
        Some(s)
    } else {
        None
    }
}
pub(crate) fn field<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| v.get(*k).filter(|x| !x.is_null()))
}
pub(crate) fn name(v: &Value, keys: &[&str]) -> Option<String> {
    field(v, keys)?
        .as_str()
        .map(str::trim)
        .filter(|x| !x.is_empty() && x.chars().count() <= 500)
        .map(str::to_owned)
}
pub(crate) fn map_track(v: &Value) -> Result<Value> {
    let inner = field(v, &["track_info", "songInfo", "songinfo", "song"])
        .filter(|x| x.is_object())
        .unwrap_or(v);
    let mid = field(inner, &["mid", "songmid"])
        .and_then(id)
        .ok_or(err("upstream", "QQ 曲目标识缺失"))?;
    let title =
        name(inner, &["name", "songname", "title"]).ok_or(err("upstream", "QQ 曲目名称缺失"))?;
    let singers = field(inner, &["singer", "singers"])
        .and_then(Value::as_array)
        .ok_or(err("upstream", "QQ 歌手数据缺失"))?;
    let artists: Vec<Value> = singers
        .iter()
        .map(|s| {
            name(s, &["name"])
                .map(|n| json!({"name":n}))
                .ok_or(err("upstream", "QQ 歌手数据异常"))
        })
        .collect::<Result<_>>()?;
    if artists.is_empty() {
        return Err(err("upstream", "QQ 歌手数据缺失"));
    }
    let album = inner.get("album").filter(|v| v.is_object());
    let album_name = album
        .and_then(|v| name(v, &["name", "title"]))
        .or_else(|| name(inner, &["albumname"]))
        .unwrap_or_default();
    let album_mid = album
        .and_then(|v| field(v, &["mid", "pmid"]))
        .and_then(id)
        .or_else(|| inner.get("albummid").and_then(id));
    let cover =
        album_mid.map(|m| format!("https://y.gtimg.cn/music/photo_new/T002R300x300M000{m}.jpg"));
    let seconds = field(inner, &["interval"])
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(86400);
    let media = inner
        .pointer("/file/media_mid")
        .and_then(id)
        .or_else(|| inner.get("media_mid").and_then(id))
        .or_else(|| inner.get("strMediaMid").and_then(id));
    let vip = inner
        .get("pay")
        .and_then(|pay| field(pay, &["pay_play", "payplay"]))
        .and_then(Value::as_i64)
        == Some(1);
    Ok(
        json!({"id":mid,"name":title,"artists":artists,"album":{"name":album_name,"picUrl":cover},"duration":seconds*1000,"mediaMid":media,"vip":vip}),
    )
}
