//! Experimental authenticated playback reporting. There is no disk queue or retry.
//! An acknowledgement only means that the endpoint received the event.
use crate::{business_error, err, App, Result};
use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

const PATH: &str = "/api/feedback/weblog";
const ENDPOINT: &str = "https://clientlog.music.163.com/eapi/feedback/weblog";
const MIN_SECONDS: u64 = 30;
const MAX_SECONDS: u64 = 8 * 60 * 60;
const PERMIT_TTL: Duration = Duration::from_secs(MAX_SECONDS);
const ONE_HOUR: Duration = Duration::from_secs(3600);
const MIN_GAP: Duration = Duration::from_secs(5);
const MAX_PERMITS: usize = 12;
const HOURLY_LIMIT: usize = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Account {
    id: u64,
    generation: u64,
}

struct Permit {
    token: String,
    track_id: u64,
    issued_at: Instant,
    duration_seconds: Option<u64>,
}

#[derive(Default)]
pub(crate) struct ListeningGate {
    enabled_for: Option<Account>,
    consent_generation: u64,
    permits: VecDeque<Permit>,
    recent_attempts: VecDeque<Instant>,
    in_flight: bool,
}

impl ListeningGate {
    pub(crate) fn clear_permission(&mut self) {
        self.enabled_for = None;
        self.permits.clear();
    }

    fn enable(&mut self, account: Account) {
        if self.enabled_for != Some(account) {
            self.clear_permission();
            self.consent_generation += 1;
            self.enabled_for = Some(account);
        }
    }

    fn issue(
        &mut self,
        account: Account,
        track_id: u64,
        duration_seconds: Option<u64>,
        now: Instant,
    ) -> Option<String> {
        if self.enabled_for != Some(account) {
            return None;
        }
        let token = format!("{:032x}", rand::random::<u128>());
        self.permits
            .retain(|permit| now.duration_since(permit.issued_at) <= PERMIT_TTL);
        if self.permits.len() >= MAX_PERMITS {
            self.permits.pop_front();
        }
        self.permits.push_back(Permit {
            token: token.clone(),
            track_id,
            issued_at: now,
            duration_seconds,
        });
        Some(token)
    }

    fn reserve(
        &mut self,
        account: Account,
        token: &str,
        seconds: u64,
        now: Instant,
    ) -> Result<(Permit, u64)> {
        if self.enabled_for != Some(account) {
            return Err(err("auth", "网易云账号已变化，或本次同步未开启"));
        }
        let index = self
            .permits
            .iter()
            .position(|permit| permit.token == token)
            .ok_or(err("validation", "没有可上报的播放会话"))?;
        // Consume before attempting transport. An ambiguous failure must never be retried.
        let permit = self.permits.remove(index).expect("matched permit");
        let elapsed = now.duration_since(permit.issued_at);
        if elapsed > PERMIT_TTL
            || !(MIN_SECONDS..=MAX_SECONDS).contains(&seconds)
            || seconds > elapsed.as_secs()
            || permit
                .duration_seconds
                .is_some_and(|total| seconds > total + 1)
        {
            return Err(err("validation", "收听时间不符合上报条件"));
        }
        self.recent_attempts
            .retain(|when| now.duration_since(*when) < ONE_HOUR);
        if self.in_flight
            || self.recent_attempts.len() >= HOURLY_LIMIT
            || self
                .recent_attempts
                .back()
                .is_some_and(|last| now.duration_since(*last) < MIN_GAP)
        {
            return Err(err("rate_limited", "同步间隔过短，本次已跳过"));
        }
        self.recent_attempts.push_back(now);
        self.in_flight = true;
        Ok((permit, self.consent_generation))
    }

    fn finish(&mut self, account: Account, generation: u64, outcome: &Result<()>) {
        self.in_flight = false;
        if self.enabled_for == Some(account)
            && self.consent_generation == generation
            && outcome
                .as_ref()
                .is_err_and(|error| matches!(error.kind, "auth" | "permission"))
        {
            self.clear_permission();
        }
    }
}

/// A permit is handed to the player only for a successfully resolved non-preview stream.
pub(crate) fn attach_permit(
    app: &App,
    response: &mut Value,
    cookie: Option<&str>,
    generation: u64,
    track_id: u64,
) {
    let Some(track) = response
        .get_mut("data")
        .and_then(Value::as_array_mut)
        .and_then(|tracks| tracks.first_mut())
        .filter(|track| full_stream(track, track_id))
    else {
        return;
    };
    let Ok(mut session) = app.session.lock() else {
        return;
    };
    if cookie.is_none() || session.cookie.as_deref() != cookie || session.generation != generation {
        return;
    }
    let Some(id) = session.account_id else {
        return;
    };
    let duration_seconds = track
        .get("time")
        .and_then(Value::as_u64)
        .filter(|&ms| ms > 0 && ms <= MAX_SECONDS * 1000)
        .map(|ms| ms.div_ceil(1000));
    if let Some(permit) = session.listening.issue(
        Account { id, generation },
        track_id,
        duration_seconds,
        Instant::now(),
    ) {
        track["listeningPermit"] = json!(permit);
    }
}

fn full_stream(track: &Value, track_id: u64) -> bool {
    track.get("id").and_then(Value::as_u64) == Some(track_id)
        && track.get("code").and_then(Value::as_i64) == Some(200)
        && track
            .get("url")
            .and_then(Value::as_str)
            .is_some_and(|url| !url.is_empty())
        && track.get("freeTrialInfo").is_none_or(Value::is_null)
        && !matches!(track.get("t").and_then(Value::as_u64), Some(1 | 2))
}

fn check_caller(caller: &WebviewWindow) -> Result<()> {
    if caller.label() == "main" {
        Ok(())
    } else {
        Err(err("permission", "仅主窗口可以操作播放记录同步"))
    }
}

fn current_account(session: &crate::Session, account_id: &str) -> Result<Account> {
    let id = account_id.parse::<u64>().ok().filter(|&id| id > 0);
    match id {
        Some(id)
            if session.account_id == Some(id)
                && !session.storage_error
                && session
                    .cookie
                    .as_deref()
                    .is_some_and(crate::has_netease_session) =>
        {
            Ok(Account {
                id,
                generation: session.generation,
            })
        }
        _ => Err(err("auth", "请登录当前网易云账号后再开启")),
    }
}

#[tauri::command]
pub(crate) fn netease_listening_set(
    caller: WebviewWindow,
    app: State<'_, App>,
    account_id: String,
    enabled: bool,
) -> Result<()> {
    check_caller(&caller)?;
    let mut session = app
        .session
        .lock()
        .map_err(|_| err("storage", "会话不可用"))?;
    if enabled {
        let account = current_account(&session, &account_id)?;
        session.listening.enable(account);
    } else {
        session.listening.clear_permission();
    }
    Ok(())
}

fn event_data(track_id: u64, seconds: u64, ended: bool) -> Value {
    let mut details = json!({"id": track_id, "type": "song", "time": seconds});
    if ended {
        details["end"] = json!("playend");
    }
    json!({"logs": json!([{"action":"play", "json":details}]).to_string(), "e_r": false})
}

// Compatibility envelope used by the NetEase EAPI. Does not alter device identity or the session.
fn encode_event(data: &Value) -> String {
    let body = data.to_string();
    let digest = md5::compute(format!("nobody{PATH}use{body}md5forencrypt"));
    let mut input = format!("{PATH}-36cd479b6b5-{body}-36cd479b6b5-{digest:x}").into_bytes();
    let padding = 16 - input.len() % 16;
    input.extend(std::iter::repeat_n(padding as u8, padding));
    let cipher = aes::Aes128::new(GenericArray::from_slice(b"e82ckenh8dichen8"));
    let mut hex = String::with_capacity(input.len() * 2);
    use std::fmt::Write;
    for block in input.chunks_exact_mut(16) {
        cipher.encrypt_block(GenericArray::from_mut_slice(block));
        for byte in block {
            write!(hex, "{byte:02X}").expect("writing to String");
        }
    }
    hex
}

fn acknowledge(response: &Value) -> Result<()> {
    if let Some(code) = response.get("code").and_then(Value::as_i64) {
        if code != 200 {
            return Err(if code == 429 {
                err("permission", "网易云限制了本次上报")
            } else {
                business_error("feedback/weblog", code)
            });
        }
        return Ok(());
    }
    if response.get("code").is_none()
        && response.get("data").and_then(Value::as_str) == Some("success")
    {
        return Ok(());
    }
    Err(err("upstream", "网易云未确认收到播放记录"))
}

async fn transmit(
    app: &App,
    auth_cookie: &str,
    track_id: u64,
    seconds: u64,
    ended: bool,
) -> Result<()> {
    let params = encode_event(&event_data(track_id, seconds, ended));
    let response = app
        .netease
        .proxied
        .post(ENDPOINT)
        .header(reqwest::header::COOKIE, auth_cookie)
        .timeout(Duration::from_secs(12))
        .form(&[("params", &params)])
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                err("timeout", "网易云播放记录上报超时")
            } else {
                err("network", "无法连接网易云播放记录服务")
            }
        })?;
    match response.status().as_u16() {
        200..=299 => {}
        401 => return Err(err("auth", "网易云登录已失效")),
        403 | 429 => return Err(err("permission", "网易云拒绝了本次上报")),
        _ => return Err(err("upstream", "网易云没有接收本次播放记录")),
    }
    let value = response
        .json::<Value>()
        .await
        .map_err(|_| err("upstream", "网易云返回无法确认的响应"))?;
    acknowledge(&value)
}

#[tauri::command]
pub(crate) async fn netease_listening_report(
    caller: WebviewWindow,
    app: State<'_, App>,
    account_id: String,
    permit: String,
    seconds: u64,
    ended: bool,
) -> Result<()> {
    check_caller(&caller)?;
    if permit.len() != 32 || !permit.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(err("validation", "无效的播放会话"));
    }
    let (account, permit, consent_generation, auth_cookie) = {
        let mut session = app
            .session
            .lock()
            .map_err(|_| err("storage", "会话不可用"))?;
        let account = current_account(&session, &account_id)?;
        let auth_cookie = session
            .cookie
            .as_deref()
            .unwrap_or("")
            .split(';')
            .map(str::trim)
            .filter(|pair| pair.starts_with("MUSIC_U=") || pair.starts_with("__csrf="))
            .collect::<Vec<_>>()
            .join("; ");
        let (permit, consent_generation) =
            session
                .listening
                .reserve(account, &permit, seconds, Instant::now())?;
        (account, permit, consent_generation, auth_cookie)
    };
    let outcome = transmit(&app, &auth_cookie, permit.track_id, seconds, ended).await;
    let mut session = app
        .session
        .lock()
        .map_err(|_| err("storage", "会话不可用"))?;
    session
        .listening
        .finish(account, consent_generation, &outcome);
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permits_are_opt_in_account_bound_single_use_and_require_real_elapsed_time() {
        let start = Instant::now();
        let account = Account {
            id: 7,
            generation: 2,
        };
        let other = Account {
            id: 8,
            generation: 3,
        };
        let mut gate = ListeningGate::default();
        assert!(gate.issue(account, 9, Some(300), start).is_none());
        gate.enable(account);
        let too_early = gate.issue(account, 9, Some(300), start).unwrap();
        assert!(gate
            .reserve(account, &too_early, 30, start + Duration::from_secs(29))
            .is_err());
        let token = gate.issue(account, 9, Some(300), start).unwrap();
        let now = start + Duration::from_secs(40);
        assert!(gate.reserve(other, &token, 30, now).is_err());
        assert_eq!(
            gate.reserve(account, &token, 30, now).unwrap().0.track_id,
            9
        );
        assert!(gate.reserve(account, &token, 30, now).is_err());
        gate.in_flight = false;
        let token = gate.issue(account, 9, Some(300), start).unwrap();
        assert!(gate
            .reserve(account, &token, 30, now + Duration::from_secs(1))
            .is_err());
        let replay = gate.issue(account, 9, Some(300), start).unwrap();
        assert!(gate.reserve(account, &replay, 30, now + MIN_GAP).is_ok());
        gate.clear_permission();
        assert!(gate.issue(account, 9, Some(300), now).is_none());
    }

    #[test]
    fn stale_failure_preserves_renewed_consent_and_permit() {
        let account = Account {
            id: 7,
            generation: 2,
        };
        let start = Instant::now();
        let elapsed = Duration::from_secs(30);
        for kind in ["auth", "permission"] {
            let mut gate = ListeningGate::default();
            gate.enable(account);
            let first = gate.issue(account, 9, None, start).unwrap();
            let now = start + elapsed;
            let (_, old) = gate.reserve(account, &first, 30, now).unwrap();
            gate.clear_permission();
            gate.enable(account);
            let next = gate.issue(account, 10, None, now).unwrap();
            let failure = Err(err(kind, "拒绝上报"));
            gate.finish(account, old, &failure);
            assert_eq!(gate.enabled_for, Some(account));
            let (permit, current) = gate.reserve(account, &next, 30, now + elapsed).unwrap();
            assert_eq!(permit.track_id, 10);
            assert!(current > old);
            gate.finish(account, current, &failure);
            assert_eq!(gate.enabled_for, None);
        }
    }

    #[test]
    fn playback_response_requires_verified_native_identity_before_minting_a_permit() {
        let cookie = "MUSIC_U=synthetic-only";
        let app = App {
            netease: crate::NeteaseHttp::new(),
            session: std::sync::Mutex::new(crate::Session {
                cookie: Some(cookie.into()),
                generation: 2,
                account_id: Some(7),
                ..Default::default()
            }),
        };
        let mut response =
            json!({"data":[{"id":9,"code":200,"url":"https://example.invalid/a","time":240000}]});
        attach_permit(&app, &mut response, Some(cookie), 2, 9);
        assert!(response["data"][0].get("listeningPermit").is_none());
        app.session.lock().unwrap().listening.enable(Account {
            id: 7,
            generation: 2,
        });
        attach_permit(&app, &mut response, Some(cookie), 1, 9);
        attach_permit(&app, &mut response, None, 2, 9);
        assert!(response["data"][0].get("listeningPermit").is_none());
        attach_permit(&app, &mut response, Some(cookie), 2, 9);
        assert_eq!(
            response["data"][0]["listeningPermit"]
                .as_str()
                .unwrap()
                .len(),
            32
        );
        assert!(!response.to_string().contains(cookie));
    }

    #[test]
    fn rejects_trial_other_ids_and_unconfirmed_replies() {
        let ok = json!({"id": 9, "code": 200, "url": "https://example.invalid/a", "freeTrialInfo": null});
        assert!(full_stream(&ok, 9));
        assert!(!full_stream(&ok, 10));
        let mut trial = ok.clone();
        trial["freeTrialInfo"] = json!({"start": 20, "end": 55});
        assert!(!full_stream(&trial, 9));
        let mut cloud = ok.clone();
        cloud["t"] = json!(1);
        assert!(!full_stream(&cloud, 9));
        assert!(acknowledge(&json!({"code": 200})).is_ok());
        assert!(acknowledge(&json!({"code": 403, "data":"success"})).is_err());
        assert!(acknowledge(&json!({"status":"ok"})).is_err());
        assert!(acknowledge(&json!({"code":"200", "data":"success"})).is_err());
        let event = event_data(9, 35, false);
        let logs: Value = serde_json::from_str(event["logs"].as_str().unwrap()).unwrap();
        assert_eq!(
            logs[0]["json"],
            json!({"id": 9, "time": 35, "type": "song"})
        );
        assert!(!encode_event(&event).is_empty());
    }
}
