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
fn id_field(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| v.get(*key).and_then(id))
}
pub(crate) fn name(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        let name = v.get(*key)?.as_str()?.trim();
        (!name.is_empty() && name.chars().count() <= 500).then(|| name.to_owned())
    })
}
pub(crate) fn map_track(v: &Value) -> Result<Value> {
    let inner = ["track_info", "songInfo", "songinfo", "song"]
        .iter()
        .find_map(|key| v.get(*key).filter(|value| value.is_object()))
        .unwrap_or(v);
    let mid = id_field(inner, &["mid", "songmid"]).ok_or(err("upstream", "QQ 曲目标识缺失"))?;
    let title =
        name(inner, &["name", "songname", "title"]).ok_or(err("upstream", "QQ 曲目名称缺失"))?;
    let singers = ["singer", "singers"]
        .iter()
        .find_map(|key| inner.get(*key).and_then(Value::as_array))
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
        .and_then(|v| id_field(v, &["mid", "pmid"]))
        .or_else(|| id_field(inner, &["albummid"]));
    let cover =
        album_mid.map(|m| format!("https://y.gtimg.cn/music/photo_new/T002R300x300M000{m}.jpg"));
    let seconds = inner
        .get("interval")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(86400);
    let media = inner
        .pointer("/file/media_mid")
        .and_then(id)
        .or_else(|| inner.get("media_mid").and_then(id))
        .or_else(|| inner.get("strMediaMid").and_then(id));
    let vip = inner.get("pay").and_then(|pay| {
        ["pay_play", "payplay"]
            .iter()
            .find_map(|key| pay.get(*key).and_then(Value::as_i64))
    }) == Some(1);
    Ok(
        json!({"id":mid,"name":title,"artists":artists,"album":{"name":album_name,"picUrl":cover},"duration":seconds*1000,"mediaMid":media,"vip":vip}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_invalid_aliases() {
        let track = map_track(&json!({
            "track_info": [],
            "songInfo": {
                "mid": "",
                "songmid": "VALID",
                "name": " \t",
                "songname": " Song ",
                "singer": "invalid",
                "singers": [{"name": " Artist "}],
                "album": {"mid": "bad-id", "pmid": "ALBUM", "name": 123, "title": " Album "},
                "interval": -1,
                "pay": {"pay_play": "bad", "payplay": 1}
            }
        }))
        .unwrap();

        assert_eq!(track["id"], "VALID");
        assert_eq!(track["name"], "Song");
        assert_eq!(track["artists"], json!([{"name": "Artist"}]));
        assert_eq!(track["album"]["name"], "Album");
        assert_eq!(
            track["album"]["picUrl"],
            "https://y.gtimg.cn/music/photo_new/T002R300x300M000ALBUM.jpg"
        );
        assert_eq!(track["duration"], 0);
        assert_eq!(track["vip"], true);
    }

    #[test]
    fn keeps_first_valid_alias_including_zero_pay_flag() {
        let track = map_track(&json!({
            "mid": "FIRST", "songmid": "SECOND",
            "name": "长".repeat(501), "songname": "Song", "title": "Other",
            "singer": [{"name": "Artist"}], "interval": 61,
            "pay": {"pay_play": 0, "payplay": 1}
        }))
        .unwrap();

        assert_eq!(track["id"], "FIRST");
        assert_eq!(track["name"], "Song");
        assert_eq!(track["duration"], 61000);
        assert_eq!(track["vip"], false);
    }

    #[test]
    fn missing_required_aliases_still_fail() {
        for (input, message) in [
            (json!({}), "QQ 曲目标识缺失"),
            (json!({"songmid": "VALID"}), "QQ 曲目名称缺失"),
            (
                json!({"songmid": "VALID", "songname": "Song"}),
                "QQ 歌手数据缺失",
            ),
        ] {
            let error = map_track(&input).unwrap_err();
            assert_eq!(error.kind, "upstream");
            assert_eq!(error.message, message);
        }
    }
}
