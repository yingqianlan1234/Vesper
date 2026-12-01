//! Verify a Tauri updater artifact against the public key shipped in its app.

#[cfg(any(windows, target_os = "macos"))]
fn main() -> std::process::ExitCode {
    match verifier::run() {
        Ok(()) => {
            println!("Updater signature verified.");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    println!("Updater signature verification is supported on Windows and macOS.");
}

#[cfg(any(windows, target_os = "macos"))]
mod verifier {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use minisign_verify::{PublicKey, Signature};
    use serde_json::Value;
    use std::{env, fs};

    pub(super) fn run() -> Result<(), String> {
        let args: Vec<_> = env::args_os().skip(1).collect();
        let [config_path, artifact_path, signature_path] = args.as_slice() else {
            return Err(
                "Usage: verify_updater_sig <tauri.conf.json> <artifact> <signature>".into(),
            );
        };
        let config = fs::read(config_path)
            .map_err(|error| format!("Cannot read Tauri configuration: {error}"))?;
        let config: Value = serde_json::from_slice(&config)
            .map_err(|error| format!("Invalid Tauri configuration JSON: {error}"))?;
        let pubkey = config
            .pointer("/plugins/updater/pubkey")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .ok_or("Missing plugins.updater.pubkey in Tauri configuration")?;
        let artifact =
            fs::read(artifact_path).map_err(|error| format!("Cannot read artifact: {error}"))?;
        let signature = fs::read_to_string(signature_path)
            .map_err(|error| format!("Cannot read signature file: {error}"))?;
        verify(pubkey, &artifact, &signature)
    }

    fn decode_base64_text(input: &str) -> Result<String, &'static str> {
        let bytes = STANDARD
            .decode(input.trim())
            .map_err(|_| "invalid Base64")?;
        String::from_utf8(bytes).map_err(|_| "invalid UTF-8")
    }

    fn verify(pubkey: &str, artifact: &[u8], signature: &str) -> Result<(), String> {
        let key = decode_base64_text(pubkey)
            .map_err(|error| format!("Invalid updater public key: {error}"))?;
        let key = PublicKey::decode(&key)
            .map_err(|error| format!("Invalid minisign public key: {error}"))?;

        let signature = signature.trim();
        let decoded;
        let signature = if signature.contains('\n') {
            signature
        } else {
            decoded = decode_base64_text(signature)
                .map_err(|error| format!("Invalid updater signature: {error}"))?;
            &decoded
        };
        let signature = Signature::decode(signature)
            .map_err(|error| format!("Invalid minisign signature: {error}"))?;
        key.verify(artifact, &signature, false)
            .map_err(|error| format!("Updater signature verification failed: {error}"))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        // Prehashed signature for b"test" from minisign-verify's test vectors.
        const KEY: &str = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
        const SIGNATURE: &str = concat!(
            "untrusted comment: signature from minisign secret key\n",
            "RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/",
            "z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n",
            "trusted comment: timestamp:1556193335\tfile:test\n",
            "y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==",
        );

        fn tauri_pubkey(key: &str) -> String {
            STANDARD.encode(format!("untrusted comment: minisign public key\n{key}\n"))
        }

        #[test]
        fn accepts_raw_and_tauri_wrapped_signatures() {
            let key = tauri_pubkey(KEY);
            verify(&key, b"test", SIGNATURE).unwrap();
            verify(&key, b"test", &STANDARD.encode(SIGNATURE)).unwrap();
        }

        #[test]
        fn rejects_mismatched_key_id() {
            let mut key = STANDARD.decode(KEY).unwrap();
            key[2] ^= 1;
            let key = tauri_pubkey(&STANDARD.encode(key));
            assert!(verify(&key, b"test", SIGNATURE).is_err());
        }

        #[test]
        fn rejects_tampered_artifact() {
            assert!(verify(&tauri_pubkey(KEY), b"Test", SIGNATURE).is_err());
        }

        #[test]
        fn rejects_invalid_public_key_and_signature() {
            assert!(verify("invalid", b"test", SIGNATURE).is_err());
            assert!(verify(&tauri_pubkey(KEY), b"test", "invalid").is_err());
        }
    }
}
