mod policy;

use std::{
    collections::HashMap,
    fs::File,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Url;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{App, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};
use time::format_description::well_known::Rfc3339;
use updater_http::redirect::Policy;

use crate::{
    err,
    playback_storage::{read_limited, write_if_changed},
    Result,
};

const VERSION_TIMEOUT: Duration = Duration::from_secs(6);
const VERSION_TTL: Duration = Duration::from_secs(60);
const GITHUB_LATEST: &str = "https://github.com/yingqianlan1234/Vesper/releases/latest";
const GITHUB_LATEST_JSON_URL: &str =
    "https://github.com/yingqianlan1234/Vesper/releases/latest/download/latest.json";
const GITHUB_BETA_JSON_URL: &str =
    "https://raw.githubusercontent.com/yingqianlan1234/Vesper/updater-channels/beta.json";
const MANIFEST_LIMIT: usize = 256 * 1024;
const DEFAULT_MIRROR_PREFIX: &str = "https://gh-proxy.com/";
const SETTINGS_LIMIT: usize = 4096;
const MIRROR_LIMIT: usize = 256;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
enum UpdateSource {
    #[default]
    Github,
    Mirror,
}

impl UpdateSource {
    fn parse(raw: &str) -> Result<Self> {
        match raw {
            "github" => Ok(Self::Github),
            "mirror" => Ok(Self::Mirror),
            _ => Err(err("validation", "更新源无效")),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

impl UpdateChannel {
    fn parse(raw: &str) -> Result<Self> {
        match raw {
            "stable" => Ok(Self::Stable),
            "beta" => Ok(Self::Beta),
            _ => Err(err("validation", "更新通道无效")),
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateSettingsPreference {
    version: u8,
    auto_check: bool,
    source: UpdateSource,
    custom_mirror: String,
    #[serde(default)]
    channel: UpdateChannel,
    skipped_version: Option<String>,
    #[serde(default)]
    skipped_beta_version: Option<String>,
}

impl Default for UpdateSettingsPreference {
    fn default() -> Self {
        Self {
            version: 1,
            auto_check: true,
            source: UpdateSource::Github,
            custom_mirror: String::new(),
            channel: UpdateChannel::Stable,
            skipped_version: None,
            skipped_beta_version: None,
        }
    }
}

impl UpdateSettingsPreference {
    fn skipped(&self, channel: UpdateChannel) -> Option<&str> {
        match channel {
            UpdateChannel::Stable => self.skipped_version.as_deref(),
            UpdateChannel::Beta => self.skipped_beta_version.as_deref(),
        }
    }

    fn set_skipped(&mut self, raw: &str) -> Result<()> {
        let version = validate_skipped_version(raw)?;
        match self.channel {
            UpdateChannel::Stable => self.skipped_version = version,
            UpdateChannel::Beta => self.skipped_beta_version = version,
        }
        Ok(())
    }

    fn resolve_source(&self, source: Option<&str>) -> Result<UpdateSource> {
        source.map_or(Ok(self.source), UpdateSource::parse)
    }
}

fn read_settings(path: Option<&Path>) -> UpdateSettingsPreference {
    path.and_then(|path| File::open(path).ok())
        .and_then(|file| read_limited(file, SETTINGS_LIMIT).ok())
        .and_then(|raw| decode_settings(&raw))
        .unwrap_or_default()
}

fn decode_settings(raw: &[u8]) -> Option<UpdateSettingsPreference> {
    if raw.len() > SETTINGS_LIMIT {
        return None;
    }
    let mut settings: UpdateSettingsPreference = serde_json::from_slice(raw).ok()?;
    if settings.version != 1 {
        return None;
    }
    // A 256-character prefix can acquire one slash during normalization.
    let mirror = &settings.custom_mirror;
    let input = if mirror.chars().count() == MIRROR_LIMIT + 1 && !mirror.contains("{url}") {
        mirror.strip_suffix('/')?
    } else {
        mirror
    };
    let normalized = validate_mirror_prefix(input).ok()?;
    if mirror.chars().count() <= MIRROR_LIMIT {
        settings.custom_mirror = normalized;
    } else if normalized != *mirror {
        // A prefix that already ends in multiple slashes needs no added slash.
        return None;
    }
    for channel in [UpdateChannel::Stable, UpdateChannel::Beta] {
        if settings
            .skipped(channel)
            .is_some_and(|v| !valid_skipped_version(v))
        {
            return None;
        }
    }
    Some(settings)
}

fn https_url(raw: &str) -> Option<Url> {
    let rest = raw.strip_prefix("https://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty()
        || authority.contains('@')
        || raw.contains('\\')
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn validate_mirror_prefix(raw: &str) -> Result<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    if raw.chars().count() > MIRROR_LIMIT {
        return Err(err("validation", "自定义镜像地址过长"));
    }
    let invalid = || err("validation", "自定义镜像地址格式无效");
    let rest = raw.strip_prefix("https://").ok_or_else(invalid)?;
    if rest
        .split(['/', '?', '#'])
        .next()
        .is_some_and(|authority| authority.contains("{url}"))
    {
        return Err(invalid());
    }
    let template = raw.contains("{url}");
    let sample = raw.replace("{url}", "https://github.com/test/latest.json");
    let parsed = https_url(&sample).ok_or_else(invalid)?;
    if !template && parsed.query().is_some() {
        return Err(invalid());
    }
    if template || raw.ends_with('/') {
        Ok(raw.to_owned())
    } else {
        Ok(format!("{raw}/"))
    }
}

fn apply_mirror_url(raw_url: &str, source: UpdateSource, custom_mirror: &str) -> Result<String> {
    if source == UpdateSource::Github {
        return Ok(raw_url.to_owned());
    }
    let custom_mirror = custom_mirror.trim();
    let prefix = if custom_mirror.is_empty() {
        DEFAULT_MIRROR_PREFIX
    } else {
        custom_mirror
    };
    let url = if prefix.contains("{url}") {
        prefix.replace("{url}", raw_url)
    } else {
        format!(
            "{prefix}{}{}",
            if prefix.ends_with('/') { "" } else { "/" },
            raw_url.trim_start_matches('/')
        )
    };
    https_url(&url).ok_or_else(|| err("validation", "镜像更新地址无效"))?;
    Ok(url)
}

fn without_version_prefix(raw: &str) -> &str {
    raw.strip_prefix(['v', 'V']).unwrap_or(raw)
}

fn validate_skipped_version(raw: &str) -> Result<Option<String>> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let version = without_version_prefix(raw);
    if !valid_skipped_version(version) {
        return Err(err("validation", "版本号格式无效"));
    }
    Ok(Some(version.to_owned()))
}

fn valid_skipped_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
}

fn classify_update_kind(current: &str, next: &str, notes: Option<&str>) -> &'static str {
    let notes = notes.unwrap_or_default().to_ascii_lowercase();
    if ["[feature]", "[major]", "[important]"]
        .iter()
        .any(|tag| notes.contains(tag))
    {
        return "feature";
    }
    if ["[patch]", "[silent]", "[bugfix]"]
        .iter()
        .any(|tag| notes.contains(tag))
    {
        return "patch";
    }
    let current = semver::Version::parse(without_version_prefix(current.trim()));
    let next = semver::Version::parse(without_version_prefix(next.trim()));
    if let (Ok(current), Ok(next)) = (current, next) {
        if (next.major, next.minor) > (current.major, current.minor) {
            return "feature";
        }
    }
    "patch"
}

fn valid_pubkey(raw: &str) -> bool {
    STANDARD
        .decode(raw.trim())
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .is_some_and(|key| minisign_verify::PublicKey::decode(&key).is_ok())
}

fn configured_pubkey(app: &AppHandle) -> Option<&str> {
    app.config()
        .plugins
        .0
        .get("updater")?
        .get("pubkey")?
        .as_str()
        .map(str::trim)
        .filter(|key| valid_pubkey(key))
}

pub fn is_pubkey_configured(app: &AppHandle) -> bool {
    configured_pubkey(app).is_some()
}

struct PendingUpdate {
    update: Update,
    channel: UpdateChannel,
    generation: u64,
    downloaded_bytes: Option<Arc<Vec<u8>>>,
}

pub(crate) struct UpdaterState {
    policies: policy::Policies,
    versions: Mutex<VersionCache>,
    clients: Mutex<HashMap<UpdateSource, VersionClient>>,
    path: Option<PathBuf>,
    settings: Mutex<UpdateSettingsPreference>,
    pending: Mutex<Option<PendingUpdate>>,
    busy: AtomicBool,
    generation: AtomicU64,
    plugin_ready: bool,
}

impl UpdaterState {
    fn lock_settings(&self) -> Result<MutexGuard<'_, UpdateSettingsPreference>> {
        self.settings
            .lock()
            .map_err(|_| err("storage", "更新设置不可用"))
    }

    fn lock_pending(&self) -> Result<MutexGuard<'_, Option<PendingUpdate>>> {
        self.pending
            .lock()
            .map_err(|_| err("upstream", "更新状态不可用，请重新启动应用"))
    }

    fn save_settings(
        &self,
        settings: &mut UpdateSettingsPreference,
        next: UpdateSettingsPreference,
    ) -> Result<()> {
        let source_changed =
            settings.source != next.source || settings.custom_mirror != next.custom_mirror;
        let route_changed = settings.channel != next.channel || source_changed;
        let _operation = route_changed
            .then(|| UpdateOperation::start(&self.busy))
            .transpose()?;
        let pending = route_changed.then(|| self.lock_pending()).transpose()?;
        let storage_error = || err("storage", "无法保存更新设置");
        let path = self.path.as_ref().ok_or_else(storage_error)?;
        let data = serde_json::to_vec(&next).map_err(|_| storage_error())?;
        write_if_changed(path, &data).map_err(|_| storage_error())?;
        *settings = next;
        if let Some(mut pending) = pending {
            *pending = None;
            self.generation.fetch_add(1, Ordering::AcqRel);
        }
        if source_changed {
            self.versions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .0
                .clear();
        }
        Ok(())
    }

    fn ensure_generation(&self, generation: u64) -> Result<()> {
        if generation != self.generation.load(Ordering::Acquire) {
            return Err(stale_update());
        }
        Ok(())
    }

    fn ensure_installable(&self, channel: UpdateChannel, generation: u64) -> Result<()> {
        if self.lock_settings()?.channel != channel {
            return Err(stale_update());
        }
        self.ensure_generation(generation)
    }
}

fn stale_update() -> crate::Error {
    err("validation", "更新通道或设置已变更，请重新检查更新")
}

struct UpdateOperation<'a>(&'a AtomicBool);

impl<'a> UpdateOperation<'a> {
    fn start(busy: &'a AtomicBool) -> Result<Self> {
        busy.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| err("busy", "更新正在处理中，请稍后重试"))?;
        Ok(Self(busy))
    }
}

impl Drop for UpdateOperation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub(crate) fn install(app: &mut App) {
    let path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("update-settings.json"));
    let settings = read_settings(path.as_deref());
    let plugin_ready = configured_pubkey(app.handle()).is_some_and(|key| {
        app.handle()
            .plugin(tauri_plugin_updater::Builder::new().pubkey(key).build())
            .is_ok()
    });
    app.manage(UpdaterState {
        policies: policy::Policies::load(path.as_deref(), configured_pubkey(app.handle())),
        versions: Mutex::default(),
        clients: Mutex::default(),
        path,
        settings: Mutex::new(settings),
        pending: Mutex::new(None),
        busy: AtomicBool::new(false),
        generation: AtomicU64::new(0),
        plugin_ready,
    });
}

fn require_main(window: &WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(err("permission", "无权访问应用更新"))
    }
}

pub(crate) fn required_version(app: &AppHandle) -> Option<String> {
    app.state::<UpdaterState>()
        .policies
        .required(&app.package_info().version)
}

#[tauri::command]
pub(crate) fn app_update_exit(window: WebviewWindow, app: AppHandle) -> Result<()> {
    require_main(&window)?;
    if required_version(&app).is_none() {
        return Err(stale_update());
    }
    #[cfg(windows)]
    crate::background::allow_exit_for_update(&app);
    app.exit(0);
    Ok(())
}

fn config_json(app: &AppHandle, settings: &UpdateSettingsPreference) -> Value {
    json!({
        "policyCheck": true,
        "requiredVersion": required_version(app),
        "currentVersion": app.package_info().version.to_string(),
        "autoCheck": settings.auto_check,
        "source": settings.source,
        "customMirror": settings.custom_mirror,
        "defaultMirror": DEFAULT_MIRROR_PREFIX,
        "channel": settings.channel,
        "skippedVersion": settings.skipped(settings.channel),
        "skippedVersions": {
            "stable": settings.skipped_version,
            "beta": settings.skipped_beta_version,
        },
        "pubkeyConfigured": is_pubkey_configured(app),
    })
}

#[tauri::command]
pub(crate) fn app_update_config_get(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<Value> {
    require_main(&window)?;
    let settings = state.lock_settings()?;
    Ok(config_json(&app, &settings))
}

#[tauri::command]
pub(crate) fn app_update_config_set(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdaterState>,
    auto_check: Option<bool>,
    source: Option<String>,
    custom_mirror: Option<String>,
    channel: Option<String>,
    skipped_version: Option<String>,
) -> Result<Value> {
    require_main(&window)?;
    let mut settings = state.lock_settings()?;
    let mut next = settings.clone();
    if let Some(auto_check) = auto_check {
        next.auto_check = auto_check;
    }
    if let Some(source) = source {
        next.source = UpdateSource::parse(&source)?;
    }
    if let Some(custom_mirror) = custom_mirror {
        next.custom_mirror = validate_mirror_prefix(&custom_mirror)?;
    }
    if let Some(channel) = channel {
        next.channel = UpdateChannel::parse(&channel)?;
    }
    if let Some(skipped_version) = skipped_version {
        if required_version(&app).is_some() && !skipped_version.is_empty() {
            return Err(err("validation", "本次更新不可跳过"));
        }
        next.set_skipped(&skipped_version)?;
    }
    state.save_settings(&mut settings, next)?;
    Ok(config_json(&app, &settings))
}

fn updater_error(error: UpdaterError) -> crate::Error {
    match error {
        UpdaterError::Reqwest(error) if error.is_timeout() => {
            err("timeout", "更新请求超时，请重试")
        }
        UpdaterError::Reqwest(error) if error.is_decode() || error.is_status() => {
            err("upstream", "更新源返回异常，请切换更新源后重试")
        }
        UpdaterError::Reqwest(_) => err("network", "无法连接更新源，请检查网络或切换更新源"),
        UpdaterError::UrlParse(_) | UpdaterError::InsecureTransportProtocol => {
            err("validation", "更新地址无效")
        }
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => {
            err("signature", "更新包签名校验失败，请重新检查更新")
        }
        _ => err("upstream", "更新源返回异常，请切换更新源后重试"),
    }
}

fn redirect_allowed(url: &Url, mirror_endpoint: Option<&Url>) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && match mirror_endpoint {
            Some(endpoint) => endpoint.origin() == url.origin(),
            None => url.host_str().is_some_and(|host| {
                matches!(host, "github.com" | "codeload.github.com")
                    || host.ends_with(".githubusercontent.com")
            }),
        }
}

fn update_endpoint(raw: &str, source: UpdateSource, mirror: &str) -> Result<Url> {
    let url = apply_mirror_url(raw, source, mirror)?;
    https_url(&url).ok_or_else(|| err("validation", "更新地址无效"))
}

fn redirect_policy(source: UpdateSource, endpoint: &Url) -> Policy {
    let mirror = (source == UpdateSource::Mirror).then(|| endpoint.clone());
    Policy::custom(move |attempt| {
        if !redirect_allowed(attempt.url(), mirror.as_ref()) {
            attempt.stop()
        } else if attempt.previous().len() >= 10 {
            attempt.error("too many update redirects")
        } else {
            attempt.follow()
        }
    })
}

fn newest<T>(stable: Option<T>, beta: Option<T>, version: impl Fn(&T) -> &str) -> Option<T> {
    let candidate = |item: T| {
        let parsed = Version::parse(without_version_prefix(version(&item))).ok()?;
        Some((parsed, item))
    };
    match (stable.and_then(&candidate), beta.and_then(candidate)) {
        (Some((a, stable)), Some((b, beta))) => Some(if b.cmp_precedence(&a).is_gt() {
            beta
        } else {
            stable
        }),
        (Some((_, item)), None) | (None, Some((_, item))) => Some(item),
        (None, None) => None,
    }
}

fn beta_check_result<T>(
    stable: Result<Option<T>>,
    beta: Result<Option<T>>,
    version: impl Fn(&T) -> &str,
) -> Result<Option<T>> {
    match (stable, beta) {
        (Ok(a), Ok(b)) => Ok(newest(a, b, version)),
        (Ok(result), Err(_)) | (Err(_), Ok(result)) => Ok(result),
        (Err(error), Err(_)) => Err(error),
    }
}

async fn both_channels<T: Send + 'static>(
    stable: impl std::future::Future<Output = Result<T>>,
    beta: impl std::future::Future<Output = Result<T>> + Send + 'static,
) -> (Result<T>, Result<T>) {
    let beta = tauri::async_runtime::spawn(beta);
    let stable = stable.await;
    let beta = beta
        .await
        .unwrap_or_else(|_| Err(err("upstream", "预览版查询失败")));
    (stable, beta)
}

fn manifest_version(body: &[u8]) -> Result<String> {
    #[derive(Deserialize)]
    struct Manifest {
        version: String,
    }
    let manifest: Manifest =
        serde_json::from_slice(body).map_err(|_| err("upstream", "更新清单格式无效"))?;
    Version::parse(without_version_prefix(&manifest.version))
        .map(|v| v.to_string())
        .map_err(|_| err("upstream", "更新清单版本号无效"))
}

#[cfg(any(windows, test))]
fn parse_proxy(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    let address = if raw.contains('=') {
        raw.split(';').find_map(|entry| {
            let (scheme, value) = entry.split_once('=')?;
            scheme
                .trim()
                .eq_ignore_ascii_case("https")
                .then(|| value.trim())
        })?
    } else {
        raw
    };
    let (scheme, host) = address.split_once("://").unwrap_or(("http", address));
    let host = host.strip_suffix('/').unwrap_or(host);
    if !matches!(scheme, "http" | "https")
        || host.contains(['/', '\\', '@', '?', '#', '%'])
        || host.chars().any(|c| c.is_control() || c.is_whitespace())
        || host.rsplit_once(':')?.1.parse::<u16>().ok()? == 0
    {
        return None;
    }
    let url = Url::parse(&format!("{scheme}://{host}")).ok()?;
    url.host()?;
    Some(url)
}

#[derive(Clone, PartialEq)]
struct UpdateProxy {
    url: Url,
    overrides: String,
    no_proxy: String,
}

impl UpdateProxy {
    fn route(&self, target: &Url) -> Option<Url> {
        if target.scheme() != "https" {
            return None;
        }
        let host = target.host_str()?.trim_end_matches('.');
        let port = target.port_or_known_default()?;
        let matches = |rule: &str, suffix: bool| {
            let rule = rule.trim();
            let rule = match rule.rsplit_once(':') {
                Some((name, number)) if !number.contains(']') => {
                    if number.parse::<u16>() != Ok(port) {
                        return false;
                    }
                    name
                }
                _ => rule,
            };
            if rule == "<local>" {
                return !host.contains(['.', ':']);
            }
            if rule.contains('*') {
                let mut parts = rule.split('*');
                let Some(mut rest) = host.strip_prefix(parts.next().unwrap()) else {
                    return false;
                };
                let end = parts.next_back().unwrap();
                for part in parts {
                    let Some((_, tail)) = rest.split_once(part) else {
                        return false;
                    };
                    rest = tail;
                }
                return rest.ends_with(end);
            }
            let domain = rule.trim_start_matches('.');
            host == domain
                || ((suffix || rule.starts_with('.'))
                    && host
                        .strip_suffix(domain)
                        .is_some_and(|prefix| prefix.ends_with('.')))
        };
        if self.overrides.split(';').any(|rule| matches(rule, false))
            || self
                .no_proxy
                .split([',', ';'])
                .any(|rule| matches(rule, true))
        {
            return None;
        }
        Some(self.url.clone())
    }
}

#[cfg(windows)]
fn windows_proxy() -> Option<UpdateProxy> {
    let key = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()
        .filter(|key| key.get_u32("ProxyEnable").ok() == Some(1));
    let url = ["HTTPS_PROXY", "ALL_PROXY"]
        .iter()
        .find_map(|name| parse_proxy(&std::env::var(name).ok()?))
        .or_else(|| parse_proxy(&key.as_ref()?.get_string("ProxyServer").ok()?))?;
    Some(UpdateProxy {
        url,
        overrides: key
            .and_then(|key| key.get_string("ProxyOverride").ok())
            .unwrap_or_default()
            .to_ascii_lowercase(),
        no_proxy: std::env::var("NO_PROXY")
            .or_else(|_| std::env::var("no_proxy"))
            .unwrap_or_default()
            .to_ascii_lowercase(),
    })
}

struct VersionClient {
    proxy: Option<UpdateProxy>,
    client: reqwest::Client,
}

impl UpdaterState {
    fn version_client(&self, source: UpdateSource) -> Result<reqwest::Client> {
        #[cfg(windows)]
        let proxy = windows_proxy();
        #[cfg(not(windows))]
        let proxy: Option<UpdateProxy> = None;
        let mut clients = self.clients.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cached) = clients.get(&source).filter(|c| c.proxy == proxy) {
            return Ok(cached.client.clone());
        }
        let mut builder = reqwest::Client::builder()
            .user_agent(concat!("Vesper/", env!("CARGO_PKG_VERSION")))
            .https_only(true)
            .connect_timeout(Duration::from_secs(4))
            .timeout(VERSION_TIMEOUT)
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                let Some(first) = attempt.previous().first() else {
                    return attempt.stop();
                };
                let mirror = (source == UpdateSource::Mirror).then_some(first);
                // Only the HEAD probe targets /latest. Keep its Location for validation.
                if first.as_str() == GITHUB_LATEST || !redirect_allowed(attempt.url(), mirror) {
                    attempt.stop()
                } else if attempt.previous().len() >= 10 {
                    attempt.error("too many update redirects")
                } else {
                    attempt.follow()
                }
            }));
        #[cfg(windows)]
        {
            builder = builder.no_proxy();
        }
        if let Some(config) = proxy.clone() {
            builder = builder.proxy(reqwest::Proxy::custom(move |url| config.route(url)));
        }
        let client = builder.build().map_err(version_error)?;
        clients.insert(
            source,
            VersionClient {
                proxy,
                client: client.clone(),
            },
        );
        Ok(client)
    }
}

fn version_error(error: reqwest::Error) -> crate::Error {
    if error.is_timeout() {
        err("timeout", "更新请求超时，请重试")
    } else {
        err("network", "无法连接更新源，请检查网络或切换更新源")
    }
}

fn release_version(location: &str) -> Option<String> {
    let tag = location.strip_prefix("https://github.com/yingqianlan1234/Vesper/releases/tag/")?;
    Version::parse(without_version_prefix(tag))
        .ok()
        .map(|v| v.to_string())
}

async fn latest_version(client: &reqwest::Client) -> Option<String> {
    let response = client
        .head(GITHUB_LATEST)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .ok()?;
    if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    release_version(
        response
            .headers()
            .get(reqwest::header::LOCATION)?
            .to_str()
            .ok()?,
    )
}

async fn fetch_version(
    client: reqwest::Client,
    raw: &str,
    source: UpdateSource,
    mirror: String,
) -> Result<String> {
    let endpoint = update_endpoint(raw, source, &mirror)?;
    if source == UpdateSource::Github && raw == GITHUB_LATEST_JSON_URL {
        if let Some(version) = latest_version(&client).await {
            return Ok(version);
        }
    }
    let mut response = client.get(endpoint).send().await.map_err(version_error)?;
    if !response.status().is_success() {
        return Err(err("upstream", "更新清单不可用"));
    }
    let too_large = || err("upstream", "更新清单过大");
    if response
        .content_length()
        .is_some_and(|n| n > MANIFEST_LIMIT as u64)
    {
        return Err(too_large());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(version_error)? {
        if chunk.len() > MANIFEST_LIMIT - body.len() {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    manifest_version(&body)
}

fn channel_versions_json(
    source: UpdateSource,
    stable: Result<String>,
    beta: Result<String>,
) -> Value {
    let stable_version = stable.as_ref().ok();
    let beta_raw = beta.as_ref().ok();
    json!({
        "source": source,
        "stableVersion": stable_version,
        "betaRawVersion": beta_raw,
        "betaVersion": newest(stable_version, beta_raw, |v| v.as_str()),
        "stableError": stable.err().map(|e| e.message),
        "betaError": beta.err().map(|e| e.message),
    })
}

type VersionKey = (UpdateSource, String);

#[derive(Default)]
struct VersionCache(HashMap<VersionKey, (Instant, Value)>);

impl VersionCache {
    fn get(&self, key: &VersionKey, force: bool, now: Instant) -> Option<Value> {
        let (saved, value) = self.0.get(key)?;
        (!force && now.duration_since(*saved) < VERSION_TTL).then(|| value.clone())
    }

    fn save(&mut self, key: VersionKey, value: &Value, now: Instant) {
        if value["stableVersion"].is_string() || value["betaRawVersion"].is_string() {
            self.0.insert(key, (now, value.clone()));
        }
    }

    fn refresh(&mut self, key: &VersionKey, channel: UpdateChannel, version: &str) {
        let Some((_, value)) = self.0.get_mut(key) else {
            return;
        };
        let Ok(version) = Version::parse(without_version_prefix(version)) else {
            return;
        };
        let (field, error) = match channel {
            UpdateChannel::Stable => ("stableVersion", "stableError"),
            UpdateChannel::Beta => ("betaRawVersion", "betaError"),
        };
        value[field] = json!(version.to_string());
        value[error] = Value::Null;
        value["betaVersion"] = json!(newest(
            value["stableVersion"].as_str(),
            value["betaRawVersion"].as_str(),
            |v| *v
        ));
    }
}

#[tauri::command]
pub(crate) async fn app_update_channel_versions(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
    source_override: Option<String>,
    force: Option<bool>,
) -> Result<Value> {
    require_main(&window)?;
    let (key, generation) = {
        let settings = state.lock_settings()?;
        let source = settings.resolve_source(source_override.as_deref())?;
        (
            (source, settings.custom_mirror.clone()),
            state.generation.load(Ordering::Acquire),
        )
    };
    if let Some(value) = state
        .versions
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key, force.unwrap_or_default(), Instant::now())
    {
        return Ok(value);
    }
    let source = key.0;
    let client = state.version_client(source)?;
    let stable = fetch_version(
        client.clone(),
        GITHUB_LATEST_JSON_URL,
        source,
        key.1.clone(),
    );
    let beta = fetch_version(client, GITHUB_BETA_JSON_URL, source, key.1.clone());
    // The probe and manifest fallback share a single deadline.
    let stable = async {
        tokio::time::timeout(VERSION_TIMEOUT, stable)
            .await
            .unwrap_or_else(|_| Err(err("timeout", "更新请求超时，请重试")))
    };
    let (stable, beta) = both_channels(stable, beta).await;
    let value = channel_versions_json(source, stable, beta);
    let mut versions = state.versions.lock().unwrap_or_else(|e| e.into_inner());
    if state.generation.load(Ordering::Acquire) == generation {
        versions.save(key, &value, Instant::now());
    }
    Ok(value)
}

async fn check_endpoint(
    app: AppHandle,
    raw: &str,
    source: UpdateSource,
    mirror: String,
) -> Result<Option<Update>> {
    let endpoint = update_endpoint(raw, source, &mirror)?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint.clone()])
        .map_err(updater_error)?
        .timeout(Duration::from_secs(20))
        .configure_client(move |builder| {
            #[cfg(windows)]
            let builder = {
                let builder = builder.no_proxy();
                match windows_proxy() {
                    Some(config) => {
                        builder.proxy(updater_http::Proxy::custom(move |url| config.route(url)))
                    }
                    None => builder,
                }
            };
            builder
                .https_only(true)
                .redirect(redirect_policy(source, &endpoint))
        })
        .build()
        .map_err(updater_error)?;
    let Some(mut update) = updater.check().await.map_err(updater_error)? else {
        return Ok(None);
    };
    let artifact = https_url(update.download_url.as_str())
        .ok_or_else(|| err("upstream", "更新源提供的安装包地址无效"))?;
    if source == UpdateSource::Github && !redirect_allowed(&artifact, None) {
        return Err(err("upstream", "更新源提供的安装包地址无效"));
    }
    update.download_url = update_endpoint(artifact.as_str(), source, &mirror)?;
    update.timeout = Some(Duration::from_secs(15 * 60));
    Ok(Some(update))
}

#[tauri::command]
pub(crate) async fn app_update_check(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdaterState>,
    source_override: Option<String>,
    channel_override: Option<String>,
    policy_only: Option<bool>,
) -> Result<Value> {
    require_main(&window)?;
    if !is_pubkey_configured(&app) {
        return Err(err(
            "unconfigured",
            "当前版本尚未配置更新签名公钥，请按发版指南配置后使用",
        ));
    }
    if !state.plugin_ready {
        return Err(err("unconfigured", "更新组件初始化失败"));
    }
    let _operation = UpdateOperation::start(&state.busy)?;
    let settings = state.lock_settings()?.clone();
    let source = settings.resolve_source(source_override.as_deref())?;
    let channel = channel_override
        .as_deref()
        .map_or(Ok(settings.channel), UpdateChannel::parse)?;
    let generation = state.generation.load(Ordering::Acquire);
    *state.lock_pending()? = None;
    let stable = check_endpoint(
        app.clone(),
        GITHUB_LATEST_JSON_URL,
        source,
        settings.custom_mirror.clone(),
    );
    let key = (source, settings.custom_mirror.clone());
    let refresh = |channel, result: &Result<Option<Update>>| {
        if let Ok(Some(update)) = result {
            if let Ok(mut cache) = state.versions.try_lock() {
                cache.refresh(&key, channel, &update.version);
            }
        }
    };
    let (stable, beta) = if channel == UpdateChannel::Beta && !policy_only.unwrap_or(false) {
        let beta = check_endpoint(
            app.clone(),
            GITHUB_BETA_JSON_URL,
            source,
            settings.custom_mirror,
        );
        let (stable, beta) = both_channels(stable, beta).await;
        refresh(UpdateChannel::Beta, &beta);
        (stable, Some(beta))
    } else {
        (stable.await, None)
    };
    refresh(UpdateChannel::Stable, &stable);
    // Only the stable feed can set or revoke a minimum. Never force a prerelease.
    if let (Ok(Some(update)), Some(public)) = (&stable, configured_pubkey(&app)) {
        state
            .policies
            .observe(&update.raw_json, &update.version, public);
    }
    let required = required_version(&app);
    let update = if let Some(minimum) = &required {
        let usable = stable
            .ok()
            .flatten()
            .filter(|u| policy::meets_minimum(&u.version, minimum));
        if usable.is_none() {
            return Ok(json!({"status":"required", "requiredVersion":minimum, "channel":channel}));
        }
        usable
    } else if policy_only.unwrap_or(false) {
        return Ok(json!({"status":"optional", "requiredVersion":null, "channel":channel}));
    } else if let Some(beta) = beta {
        beta_check_result(stable, beta, |update| &update.version)?
    } else {
        stable?
    };
    let Some(update) = update else {
        return Ok(json!({
            "status": "up-to-date",
            "requiredVersion": required,
            "currentVersion": app.package_info().version.to_string(),
            "source": source,
            "channel": channel,
        }));
    };

    let skipped = required.is_none()
        && state.lock_settings()?.skipped(channel) == Some(update.version.as_str());
    let data = json!({
        "status": "available",
        "requiredVersion": required,
        "currentVersion": update.current_version,
        "version": update.version,
        "pubDate": update.date.and_then(|date| date.format(&Rfc3339).ok()),
        "notes": update.body,
        "updateKind": classify_update_kind(&update.current_version, &update.version, update.body.as_deref()),
        "source": source,
        "channel": channel,
        "skipped": skipped,
    });
    state.ensure_generation(generation)?;
    *state.lock_pending()? = Some(PendingUpdate {
        update,
        channel,
        generation,
        downloaded_bytes: None,
    });
    Ok(data)
}

fn progress_percent(downloaded: u64, total: Option<u64>) -> Option<u64> {
    total
        .filter(|&total| total > 0)
        .map(|total| (downloaded.saturating_mul(100) / total).min(100))
}

#[tauri::command]
pub(crate) async fn app_update_download(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
) -> Result<Value> {
    require_main(&window)?;
    let _operation = UpdateOperation::start(&state.busy)?;
    let (update, channel, generation) = {
        let pending = state.lock_pending()?;
        let pending = pending
            .as_ref()
            .ok_or_else(|| err("validation", "请先检查更新"))?;
        state.ensure_generation(pending.generation)?;
        if let Some(bytes) = &pending.downloaded_bytes {
            return Ok(
                json!({ "status": "ready", "version": pending.update.version, "totalBytes": bytes.len() }),
            );
        }
        (pending.update.clone(), pending.channel, pending.generation)
    };
    let received = Mutex::new((0u64, None));
    let mut last_emit = None::<Instant>;
    let emit_progress = |downloaded, total| {
        let _ = window.emit(
            "vesper:app-update-progress",
            json!({
                "version": update.version,
                "downloadedBytes": downloaded,
                "totalBytes": total,
                "percent": progress_percent(downloaded, total),
            }),
        );
    };
    let bytes = update
        .download(
            |chunk, total| {
                let downloaded = {
                    let mut received = received.lock().unwrap();
                    received.0 += chunk as u64;
                    received.1 = total;
                    received.0
                };
                let now = Instant::now();
                if last_emit
                    .is_none_or(|last| now.duration_since(last) >= Duration::from_millis(120))
                {
                    emit_progress(downloaded, total);
                    last_emit = Some(now);
                }
            },
            || {
                let (downloaded, total) = *received.lock().unwrap();
                emit_progress(downloaded, total.or(Some(downloaded)));
            },
        )
        .await
        .map_err(updater_error)?;
    let data = json!({ "status": "ready", "version": update.version, "totalBytes": bytes.len() });
    state.ensure_generation(generation)?;
    *state.lock_pending()? = Some(PendingUpdate {
        update,
        channel,
        generation,
        downloaded_bytes: Some(Arc::new(bytes)),
    });
    Ok(data)
}

#[tauri::command]
pub(crate) async fn app_update_install(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<()> {
    require_main(&window)?;
    let _operation = UpdateOperation::start(&state.busy)?;
    let (update, bytes, channel, generation) = {
        let pending = state.lock_pending()?;
        let pending = pending
            .as_ref()
            .ok_or_else(|| err("validation", "尚未完成更新下载"))?;
        let bytes = pending
            .downloaded_bytes
            .as_ref()
            .ok_or_else(|| err("validation", "尚未完成更新下载"))?;
        (
            pending.update.clone(),
            Arc::clone(bytes),
            pending.channel,
            pending.generation,
        )
    };
    state.ensure_installable(channel, generation)?;

    #[cfg(windows)]
    crate::background::allow_exit_for_update(&app);
    // macOS may request authorization on the main thread during installation.
    let installed =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice())).await;
    if !matches!(installed, Ok(Ok(()))) {
        #[cfg(windows)]
        {
            crate::background::restore_close_behavior_after_update_error(&app);
            return Err(err("upstream", "无法启动更新安装，请重试"));
        }
        #[cfg(target_os = "macos")]
        return Err(err(
            "install",
            "无法安装更新，请确认 Vesper 已移到「应用程序」后重试",
        ));
    }
    *state.lock_pending()? = None;
    // Windows exits inside the plugin after handing off to the installer.
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARTIFACT: &str =
        "https://github.com/yingqianlan1234/Vesper/releases/download/v1.2.0/Vesper.exe";

    #[test]
    fn latest_location_requires_exact_repository_and_semver() {
        let prefix = "https://github.com/yingqianlan1234/Vesper/releases/tag/";
        for (tag, expected) in [("1.2.3", "1.2.3"), ("v1.2.3-pre.1+abc", "1.2.3-pre.1+abc")] {
            assert_eq!(
                release_version(&format!("{prefix}{tag}")).as_deref(),
                Some(expected)
            );
        }
        for tag in [
            "",
            "v1.2",
            "v01.2.3",
            "v1.2.3/asset",
            "v1.2.3?x",
            "../v1.2.3",
        ] {
            assert_eq!(release_version(&format!("{prefix}{tag}")), None);
        }
        for url in [
            "https://github.com.evil.org/yingqianlan1234/Vesper/releases/tag/v1.2.3",
            "https://github.com@evil.org/yingqianlan1234/Vesper/releases/tag/v1.2.3",
            "http://github.com/yingqianlan1234/Vesper/releases/tag/v1.2.3",
            "https://github.com/yingqianlan1234/Vesper/releases/download/v1.2.3",
            "https://github.com/other/Vesper/releases/tag/v1.2.3",
        ] {
            assert_eq!(release_version(url), None);
        }
    }

    #[test]
    fn windows_proxy_accepts_only_valid_https_routes() {
        for (raw, port) in [
            ("127.0.0.1:7890", 7890),
            ("http://127.0.0.1:7890", 7890),
            ("http=127.0.0.1:7890;https=127.0.0.1:7891", 7891),
            ("https=127.0.0.1:7891;http=127.0.0.1:7890", 7891),
        ] {
            assert_eq!(
                parse_proxy(raw).unwrap().as_str(),
                format!("http://127.0.0.1:{port}/")
            );
        }
        for raw in [
            "",
            " ",
            "invalid",
            ":7890",
            "host:0",
            "host:65536",
            "host:abc",
            "http=localhost:7890",
            "https=",
            "ftp://host:80",
            "a@host:80",
            "host:80/path",
            "host:80?x",
            "host:80#x",
            "bad host:80",
        ] {
            assert!(parse_proxy(raw).is_none(), "{raw}");
        }
    }

    #[test]
    fn update_proxy_bypasses_windows_and_environment_exceptions() {
        let mut config = UpdateProxy {
            url: parse_proxy("127.0.0.1:7890").unwrap(),
            overrides: "*.github.com; mirror.example.org; <local>;192.168.*.*".into(),
            no_proxy: "example.net, .internal.test, download.test:8443".into(),
        };
        for host in [
            "api.github.com",
            "mirror.example.org",
            "intranet",
            "192.168.1.2",
            "example.net",
            "cdn.example.net",
            "cdn.internal.test",
            "download.test:8443",
        ] {
            let target = Url::parse(&format!("https://{host}/latest")).unwrap();
            assert_eq!(config.route(&target), None, "{host}");
        }
        for host in [
            "github.com",
            "api.github.com.example.org",
            "otherexample.net",
            "download.test",
        ] {
            let target = Url::parse(&format!("https://{host}/latest")).unwrap();
            assert_eq!(config.route(&target).as_ref(), Some(&config.url), "{host}");
        }
        config.overrides.clear();
        config.no_proxy = "*".into();
        assert_eq!(config.route(&Url::parse(GITHUB_LATEST).unwrap()), None);
    }

    #[test]
    fn channel_cache_is_scoped_expires_and_honors_force() {
        let mut cache = VersionCache::default();
        let now = Instant::now();
        let key = (UpdateSource::Mirror, "https://one.example/".to_owned());
        let failed = || Err(err("network", "offline"));
        let empty = channel_versions_json(key.0, failed(), failed());
        cache.save(key.clone(), &empty, now);
        assert!(cache.get(&key, false, now).is_none());
        let partial = channel_versions_json(key.0, failed(), Ok("1.2.0-pre.1".into()));
        cache.save(key.clone(), &partial, now);
        assert_eq!(
            cache.get(&key, false, now + Duration::from_secs(59)),
            Some(partial)
        );
        assert!(cache.get(&key, true, now).is_none());
        assert!(cache
            .get(&key, false, now + Duration::from_secs(60))
            .is_none());
        assert!(cache
            .get(&(UpdateSource::Github, key.1.clone()), false, now)
            .is_none());
        assert!(cache
            .get(&(key.0, "https://two.example/".into()), false, now)
            .is_none());
        cache.refresh(&key, UpdateChannel::Stable, "v1.2.0");
        let value = cache.get(&key, false, now).unwrap();
        assert_eq!(value["stableVersion"], "1.2.0");
        assert!(value["stableError"].is_null());
        assert_eq!(value["betaRawVersion"], "1.2.0-pre.1");
        assert_eq!(value["betaVersion"], "1.2.0");
        cache.refresh(&key, UpdateChannel::Beta, "1.3.0-pre.1");
        assert_eq!(
            cache.get(&key, false, now).unwrap()["betaVersion"],
            "1.3.0-pre.1"
        );
    }

    #[test]
    fn mirror_prefix_normalizes_https_paths_and_templates() {
        for (raw, expected) in [
            (" \t ", ""),
            (
                " https://mirror.example.com ",
                "https://mirror.example.com/",
            ),
            (
                "https://mirror.example.com/proxy/",
                "https://mirror.example.com/proxy/",
            ),
            (
                "https://mirror.example.com/proxy/{url}",
                "https://mirror.example.com/proxy/{url}",
            ),
            (
                "https://mirror.example.com/get?url={url}",
                "https://mirror.example.com/get?url={url}",
            ),
        ] {
            assert_eq!(validate_mirror_prefix(raw).unwrap(), expected);
        }
    }

    #[test]
    fn mirror_prefix_rejects_invalid_addresses() {
        for invalid in [
            "http://mirror.example.com",
            "mirror.example.com",
            "https://",
            "https:///proxy",
            "https://mirror.example.com/a b",
            "https://mirror.example.com/a\u{007f}b",
            "https://user@mirror.example.com",
            "https://user:pass@mirror.example.com",
            "https://{url}/proxy",
            "https://mirror.example.com/{url}#ignored",
            "https://mirror.example.com/get?url=",
            "https://mirror.example.com\\proxy",
        ] {
            assert_eq!(
                validate_mirror_prefix(invalid).unwrap_err().kind,
                "validation",
                "{invalid:?}"
            );
        }
        let oversized = format!("https://mirror.example.com/{}", "路".repeat(240));
        assert_eq!(
            validate_mirror_prefix(&oversized).unwrap_err().message,
            "自定义镜像地址过长"
        );
    }

    #[test]
    fn both_update_urls_use_the_selected_route() {
        for raw in [GITHUB_LATEST_JSON_URL, GITHUB_BETA_JSON_URL, ARTIFACT] {
            assert_eq!(
                apply_mirror_url(raw, UpdateSource::Github, "ignored").unwrap(),
                raw
            );
            for (prefix, expected) in [
                (" ", format!("{DEFAULT_MIRROR_PREFIX}{raw}")),
                (
                    "https://mirror.example.com",
                    format!("https://mirror.example.com/{raw}"),
                ),
                (
                    "https://mirror.example.com/p/",
                    format!("https://mirror.example.com/p/{raw}"),
                ),
                (
                    "https://mirror.example.com/get?url={url}",
                    format!("https://mirror.example.com/get?url={raw}"),
                ),
            ] {
                assert_eq!(
                    apply_mirror_url(raw, UpdateSource::Mirror, prefix).unwrap(),
                    expected
                );
            }
        }
    }

    #[test]
    fn mirror_redirects_stay_on_https_and_the_selected_origin() {
        let mirror = Url::parse("https://mirror.example.com/proxy").unwrap();
        for (raw, allowed) in [
            ("https://mirror.example.com/cache/file", true),
            ("http://mirror.example.com/cache/file", false),
            ("https://mirror.example.com:8443/cache/file", false),
            ("https://mirror.example.com.evil.invalid/file", false),
            ("https://user@mirror.example.com/cache/file", false),
            (ARTIFACT, false),
        ] {
            assert_eq!(
                redirect_allowed(&Url::parse(raw).unwrap(), Some(&mirror)),
                allowed
            );
        }
        assert!(redirect_allowed(&Url::parse(ARTIFACT).unwrap(), None));
    }

    #[test]
    fn github_redirects_require_trusted_https_hosts() {
        for host in [
            "github.com",
            "raw.githubusercontent.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "github-releases.githubusercontent.com",
            "codeload.github.com",
            "assets.githubusercontent.com",
        ] {
            let url = Url::parse(&format!("https://{host}/asset")).unwrap();
            assert!(redirect_allowed(&url, None), "{host}");
        }
        for url in [
            "http://github.com/file",
            "https://user:password@github.com/file",
            "https://github.com.example.org/",
            "https://github.com@evil.invalid/",
            "https://notgithubusercontent.com/",
            "https://raw.githubusercontent.com.example.org/",
            "https://example.org/",
            "https://127.0.0.1/",
        ] {
            assert!(!redirect_allowed(&Url::parse(url).unwrap(), None), "{url}");
        }
    }

    #[test]
    fn channel_names_are_exact_and_lowercase() {
        for (name, channel) in [
            ("stable", UpdateChannel::Stable),
            ("beta", UpdateChannel::Beta),
        ] {
            assert_eq!(UpdateChannel::parse(name).unwrap(), channel);
            assert_eq!(json!(channel), name);
        }
        for invalid in ["", "Stable", "BETA", "beta ", "nightly"] {
            let error = UpdateChannel::parse(invalid).unwrap_err();
            assert_eq!((error.kind, error.message), ("validation", "更新通道无效"));
        }
    }

    #[test]
    fn legacy_settings_preserve_preferences_and_skips_are_independent() {
        let legacy = br#"{"version":1,"autoCheck":false,"source":"mirror","customMirror":"","skippedVersion":"1.6.2"}"#;
        let mut settings = decode_settings(legacy).unwrap();
        assert_eq!(settings.channel, UpdateChannel::Stable);
        assert_eq!(settings.source, UpdateSource::Mirror);
        assert!(!settings.auto_check);
        assert_eq!(settings.skipped(UpdateChannel::Beta), None);
        settings.channel = UpdateChannel::Beta;
        settings.set_skipped("V1.6.3-pre.1").unwrap();
        assert_eq!(settings.skipped(settings.channel), Some("1.6.3-pre.1"));
        assert_eq!(settings.skipped(UpdateChannel::Stable), Some("1.6.2"));
        let saved = json!(settings);
        assert_eq!(saved["skippedBetaVersion"], "1.6.3-pre.1");
        assert_eq!(
            decode_settings(saved.to_string().as_bytes()),
            Some(settings.clone())
        );
        settings.channel = UpdateChannel::Stable;
        settings.set_skipped("").unwrap();
        assert_eq!(settings.skipped_version, None);
        assert_eq!(settings.skipped(UpdateChannel::Beta), Some("1.6.3-pre.1"));
    }

    #[test]
    fn beta_checks_use_semver_precedence_and_tolerate_missing_or_invalid_versions() {
        let stable = Some("1.6.2");
        let beta = Some("1.6.3-pre.1");
        for (a, b, expected) in [
            (stable, beta, beta),
            (Some("1.6.3"), beta, Some("1.6.3")),
            (
                Some("1.6.3-pre.2"),
                Some("1.6.3-pre.10"),
                Some("1.6.3-pre.10"),
            ),
            (Some("1.6.3+aaa"), Some("1.6.3+zzz"), Some("1.6.3+aaa")),
            (stable, None, stable),
            (None, beta, beta),
            (Some("bad"), beta, beta),
            (stable, Some("bad"), stable),
            (None, None, None),
        ] {
            assert_eq!(beta_check_result(Ok(a), Ok(b), |v| *v).unwrap(), expected);
        }
        let failed = || Err(err("upstream", "unavailable"));
        assert_eq!(
            beta_check_result(Ok(stable), failed(), |v| *v).unwrap(),
            stable
        );
        assert_eq!(beta_check_result(failed(), Ok(beta), |v| *v).unwrap(), beta);
        assert_eq!(beta_check_result(Ok(None), failed(), |v| *v).unwrap(), None);
        assert!(beta_check_result(failed(), failed(), |v| *v).is_err());
    }

    #[test]
    fn manifest_versions_are_validated_and_report_errors_per_source() {
        for (raw, expected) in [
            ("v1.6.2", "1.6.2"),
            ("V1.6.3-pre.1+build", "1.6.3-pre.1+build"),
            ("1.0.0", "1.0.0"),
        ] {
            let body = json!({"version": raw}).to_string();
            assert_eq!(manifest_version(body.as_bytes()).unwrap(), expected);
        }
        for invalid in [
            r#"{"version":"1.2"}"#,
            r#"{"version":"vv1.2.3"}"#,
            r#"{"version":"1.0.0-pre.01"}"#,
            "{}",
            "404",
        ] {
            assert!(manifest_version(invalid.as_bytes()).is_err());
        }
        let failed = || Err(err("upstream", "unavailable"));
        let result = channel_versions_json(UpdateSource::Mirror, Ok("1.6.2".into()), failed());
        assert_eq!(
            result,
            json!({
                "source": "mirror", "stableVersion": "1.6.2", "betaRawVersion": null,
                "betaVersion": "1.6.2", "stableError": null, "betaError": "unavailable"
            })
        );
        let result =
            channel_versions_json(UpdateSource::Github, failed(), Ok("1.6.3-pre.1".into()));
        assert_eq!(result["betaVersion"], "1.6.3-pre.1");
        assert_eq!(result["stableError"], "unavailable");
        assert!(result["betaError"].is_null());
        let result = channel_versions_json(UpdateSource::Github, failed(), failed());
        assert!(result["betaVersion"].is_null());
        assert!(result["stableError"].is_string() && result["betaError"].is_string());
    }

    #[test]
    fn only_route_changes_require_idle_and_invalidate_the_generation() {
        let dir = std::env::temp_dir().join(format!("vesper-route-{:016x}", rand::random::<u64>()));
        let path = dir.join("update-settings.json");
        let state = UpdaterState {
            policies: policy::Policies::default(),
            versions: Mutex::default(),
            clients: Mutex::default(),
            path: Some(path.clone()),
            settings: Mutex::new(UpdateSettingsPreference::default()),
            pending: Mutex::new(None),
            busy: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            plugin_ready: false,
        };
        let mut settings = state.lock_settings().unwrap();
        let seed_cache = |settings: &UpdateSettingsPreference| {
            let value = channel_versions_json(
                settings.source,
                Ok("1.2.0".into()),
                Ok("1.3.0-pre.1".into()),
            );
            state.versions.lock().unwrap().save(
                (settings.source, settings.custom_mirror.clone()),
                &value,
                Instant::now(),
            );
        };
        seed_cache(&settings);
        let operation = UpdateOperation::start(&state.busy).unwrap();
        let mut next = settings.clone();
        next.auto_check = false;
        next.set_skipped("1.6.2").unwrap();
        state.save_settings(&mut settings, next.clone()).unwrap();
        state.ensure_generation(0).unwrap();
        next.channel = UpdateChannel::Beta;
        assert_eq!(
            state
                .save_settings(&mut settings, next.clone())
                .unwrap_err()
                .kind,
            "busy"
        );
        assert_eq!(read_settings(Some(&path)), *settings);
        assert_eq!(settings.channel, UpdateChannel::Stable);
        drop(operation);
        state.save_settings(&mut settings, next.clone()).unwrap();
        state.ensure_generation(1).unwrap();
        assert_eq!(state.versions.lock().unwrap().0.len(), 1);
        next.source = UpdateSource::Mirror;
        state.save_settings(&mut settings, next.clone()).unwrap();
        state.ensure_generation(2).unwrap();
        assert!(state.versions.lock().unwrap().0.is_empty());
        seed_cache(&settings);
        next.custom_mirror = "https://mirror.example.com/".into();
        state.save_settings(&mut settings, next.clone()).unwrap();
        assert!(state.versions.lock().unwrap().0.is_empty());
        state.save_settings(&mut settings, next).unwrap();
        drop(settings);
        state.ensure_installable(UpdateChannel::Beta, 3).unwrap();
        for (channel, generation) in [(UpdateChannel::Stable, 3), (UpdateChannel::Beta, 2)] {
            let error = state.ensure_installable(channel, generation).unwrap_err();
            assert_eq!(error.kind, "validation");
            assert_eq!(error.message, "更新通道或设置已变更，请重新检查更新");
        }
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn skipped_version_supports_clear_prefixes_and_length_boundary() {
        assert_eq!(validate_skipped_version(" \n ").unwrap(), None);
        assert_eq!(
            validate_skipped_version(" V1.2.3-rc.1+build ")
                .unwrap()
                .as_deref(),
            Some("1.2.3-rc.1+build")
        );
        assert_eq!(
            validate_skipped_version("v1.2.3").unwrap().as_deref(),
            Some("1.2.3")
        );
        let max = "a".repeat(64);
        assert_eq!(
            validate_skipped_version(&format!("v{max}"))
                .unwrap()
                .as_deref(),
            Some(max.as_str())
        );
        for invalid in [
            "v",
            "V",
            "1/2/3",
            "1.2 3",
            "1.2.测试",
            "1.2.3\ninjected",
            &"a".repeat(65),
        ] {
            assert_eq!(
                validate_skipped_version(invalid).unwrap_err().kind,
                "validation"
            );
        }
    }

    #[test]
    fn release_notes_override_version_based_classification() {
        for (current, next, notes, expected) in [
            ("1.1.0", "1.1.1", Some("[FeAtUrE] new"), "feature"),
            ("1.1.0", "1.1.1", Some("[major]"), "feature"),
            ("1.1.0", "1.1.1", Some("[IMPORTANT] [silent]"), "feature"),
            ("1.1.0", "2.0.0", Some("[PATCH] fix"), "patch"),
            ("1.1.0", "2.0.0", Some("[silent]"), "patch"),
            ("1.1.0", "2.0.0", Some("[bugfix]"), "patch"),
            ("V1.1.0+test", "v1.2.0-rc.1+build", None, "feature"),
            ("1.9.0", "2.0.0", None, "feature"),
            ("2.0.0", "1.99.0", None, "patch"),
            ("1.1.0", "1.1.1", None, "patch"),
            ("1.1.0-rc.1", "1.1.0", None, "patch"),
            ("invalid", "2.0.0", None, "patch"),
        ] {
            assert_eq!(classify_update_kind(current, next, notes), expected);
        }
    }

    #[test]
    fn settings_round_trip_and_bad_files_fall_back() {
        let dir = std::env::temp_dir().join(format!(
            "vesper-updater-test-{:016x}",
            rand::random::<u64>()
        ));
        let path = dir.join("update-settings.json");
        let defaults = UpdateSettingsPreference::default();
        assert_eq!(read_settings(Some(&path)), defaults);
        let prefix = "https://mirror.example.com/";
        let longest = format!("{prefix}{}", "路".repeat(MIRROR_LIMIT - prefix.len()));
        let settings = UpdateSettingsPreference {
            auto_check: false,
            source: UpdateSource::Mirror,
            custom_mirror: validate_mirror_prefix(&longest).unwrap(),
            skipped_version: validate_skipped_version("vv1.2.0").unwrap(),
            ..defaults.clone()
        };
        let raw = serde_json::to_vec(&settings).unwrap();
        assert!(write_if_changed(&path, &raw).unwrap());
        assert_eq!(read_settings(Some(&path)), settings);
        assert!(!write_if_changed(&path, &raw).unwrap());
        let invalid = [
            json!({ "version": 2, "autoCheck": true, "source": "github", "customMirror": "" }),
            json!({ "version": 1, "autoCheck": true, "source": "other", "customMirror": "" }),
            json!({ "version": 1, "autoCheck": true, "source": "github", "customMirror": "", "extra": true }),
            json!({ "version": 1, "autoCheck": true, "source": "mirror", "customMirror": "http://x" }),
            json!({ "version": 1, "autoCheck": true, "source": "github", "customMirror": "", "skippedVersion": "1/2" }),
            json!({ "version": 1, "autoCheck": false, "source": "github", "customMirror": "", "skippedBetaVersion": "1/2" }),
        ];
        for value in invalid {
            write_if_changed(&path, &serde_json::to_vec(&value).unwrap()).unwrap();
            assert_eq!(read_settings(Some(&path)), defaults);
        }
        write_if_changed(&path, b"{").unwrap();
        assert_eq!(read_settings(Some(&path)), defaults);
        let mut oversized = raw;
        oversized.resize(SETTINGS_LIMIT + 1, b' ');
        write_if_changed(&path, &oversized).unwrap();
        assert_eq!(read_settings(Some(&path)), defaults);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn configured_key_must_decode_as_a_tauri_minisign_public_key() {
        // RFC 8032 Ed25519 test vector public key in a minisign public key envelope.
        let key = "untrusted comment: minisign public key\nRWQBAgMEBQYHCNdamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea";
        assert!(valid_pubkey(&format!(" {} ", STANDARD.encode(key))));
        for invalid in [
            "",
            " \t",
            "not a public key",
            &STANDARD.encode("not a public key"),
            &STANDARD.encode(key.replace("RWQ", "RVQ")),
        ] {
            assert!(!valid_pubkey(invalid));
        }
    }

    #[test]
    fn operations_exclude_each_other_and_release_the_flag() {
        let busy = AtomicBool::new(false);
        let operation = UpdateOperation::start(&busy).unwrap();
        assert!(matches!(UpdateOperation::start(&busy), Err(error) if error.kind == "busy"));
        drop(operation);
        assert!(UpdateOperation::start(&busy).is_ok());
    }

    #[test]
    fn progress_handles_unknown_and_inaccurate_content_lengths() {
        for (downloaded, total, percent) in [
            (0, None, None),
            (10, Some(0), None),
            (0, Some(100), Some(0)),
            (1, Some(3), Some(33)),
            (5, Some(5), Some(100)),
            (6, Some(5), Some(100)),
        ] {
            assert_eq!(progress_percent(downloaded, total), percent);
        }
    }
}
