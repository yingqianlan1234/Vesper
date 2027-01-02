use super::{
    read_limited, write_if_changed, Deserialize, Engine, File, Mutex, Path, PathBuf, Serialize,
    Value, Version, STANDARD,
};
use minisign_verify::{PublicKey, Signature};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    version: String,
    minimum_version: Option<String>,
    signature: String,
}

fn stable(raw: &str) -> Option<Version> {
    Version::parse(raw)
        .ok()
        .filter(|v| v.pre.is_empty() && v.build.is_empty())
}

pub(super) fn meets_minimum(target: &str, minimum: &str) -> bool {
    matches!((stable(target), stable(minimum)), (Some(v), Some(floor)) if v >= floor)
}

fn decode(raw: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(raw.trim()).ok()?).ok()
}

impl Policy {
    fn verify(self, key: &str) -> Option<Self> {
        let target = stable(&self.version)?;
        if let Some(minimum) = &self.minimum_version {
            if stable(minimum)? > target {
                return None;
            }
        }
        let message = format!(
            "vesper-update-v1|{}|{}",
            self.version,
            self.minimum_version.as_deref().unwrap_or("-")
        );
        let public = PublicKey::decode(&decode(key)?).ok()?;
        let signature = Signature::decode(&decode(&self.signature)?).ok()?;
        public.verify(message.as_bytes(), &signature, false).ok()?;
        Some(self)
    }
}

// Keep the newest signed decision, including revocations, across offline restarts.
#[derive(Default)]
pub(super) struct Policies {
    path: Option<PathBuf>,
    latest: Mutex<Option<Policy>>,
}

impl Policies {
    pub(super) fn load(settings: Option<&Path>, key: Option<&str>) -> Self {
        let path = settings.map(|p| p.with_file_name("update-policy.json"));
        let latest = path.as_ref().and_then(|p| {
            let data = read_limited(File::open(p).ok()?, 4096).ok()?;
            serde_json::from_slice::<Policy>(&data).ok()?.verify(key?)
        });
        Self {
            path,
            latest: Mutex::new(latest),
        }
    }

    pub(super) fn observe(&self, manifest: &Value, target: &str, key: &str) {
        let Some(policy) = manifest
            .get("updatePolicy")
            .and_then(|value| serde_json::from_value::<Policy>(value.clone()).ok())
            .filter(|p| p.version == target && p.signature.len() <= 1024)
            .and_then(|p| p.verify(key))
        else {
            return;
        };
        let mut latest = self.latest.lock().unwrap_or_else(|e| e.into_inner());
        if latest
            .as_ref()
            .is_some_and(|old| stable(&old.version) >= stable(target))
        {
            return;
        }
        if let Some(path) = &self.path {
            if write_if_changed(path, &serde_json::to_vec(&policy).unwrap()).is_err() {
                eprintln!("无法保存更新策略，本次运行仍会执行");
            }
        }
        *latest = Some(policy);
    }

    pub(super) fn required(&self, current: &Version) -> Option<String> {
        let latest = self.latest.lock().unwrap_or_else(|e| e.into_inner());
        let minimum = latest.as_ref()?.minimum_version.as_ref()?;
        current
            .cmp_precedence(&stable(minimum)?)
            .is_lt()
            .then(|| minimum.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_stable_targets_at_or_above_the_floor_are_eligible() {
        assert!(meets_minimum("1.9.0", "1.9.0"));
        assert!(meets_minimum("1.10.0", "1.9.0"));
        for target in ["1.8.9", "1.10.0-pre.1", "1.10.0+local", "invalid"] {
            assert!(!meets_minimum(target, "1.9.0"));
        }
        assert!(!meets_minimum("1.10.0", "invalid"));
    }

    #[test]
    fn only_signed_matching_stable_policies_can_lock_or_unlock() {
        let fixture: Value = serde_json::from_str(include_str!("test-policy.json")).unwrap();
        let key = fixture["pubkey"].as_str().unwrap();
        let required = json!({"updatePolicy":{"version":"1.9.1","minimumVersion":"1.9.0","signature":fixture["required"]}});
        let revoked = json!({"updatePolicy":{"version":"1.9.2","minimumVersion":null,"signature":fixture["revoked"]}});
        let path =
            std::env::temp_dir().join(format!("vesper-policy-{:016x}", rand::random::<u64>()));
        let settings = path.join("update-settings.json");
        let load = || Policies::load(Some(&settings), Some(key));
        let policies = load();
        let current = Version::parse("1.9.0-pre.1").unwrap();
        let mut forged = required.clone();
        forged["updatePolicy"]["minimumVersion"] = json!("1.9.1");
        policies.observe(&forged, "1.9.1", key);
        policies.observe(&required, "1.9.2", key);
        policies.observe(&required, "1.9.1", "invalid");
        assert!(policies.required(&current).is_none());
        policies.observe(&required, "1.9.1", key);
        assert!(policies.required(&stable("1.9.0").unwrap()).is_none());
        assert!(policies.required(&stable("1.10.0").unwrap()).is_none());
        let restored = load();
        restored.observe(&json!({"notes":"[important]"}), "1.9.2", key);
        forged["updatePolicy"]["minimumVersion"] = Value::Null;
        restored.observe(&forged, "1.9.1", key);
        assert_eq!(restored.required(&current).as_deref(), Some("1.9.0"));
        restored.observe(&revoked, "1.9.2", key);
        let restored = load();
        restored.observe(&required, "1.9.1", key);
        assert!(restored.required(&current).is_none());
        std::fs::remove_file(path.join("update-policy.json")).unwrap();
        std::fs::remove_dir(path).unwrap();
    }
}
