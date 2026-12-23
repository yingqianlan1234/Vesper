use super::Result;
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyInit, KeyIvInit};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::{ZlibDecoder, ZlibEncoder};
use num_bigint::BigUint;
use rand::RngCore;
use serde_json::{json, Value};
use std::io::Read;

fn der<'a>(s: &mut &'a [u8], tag: u8) -> Option<&'a [u8]> {
    if *s.first()? != tag {
        return None;
    }
    let size = match *s.get(1)? {
        0..=127 => (2, s[1] as usize),
        129 => (3, *s.get(2)? as usize),
        130 => (4, u16::from_be_bytes([*s.get(2)?, *s.get(3)?]) as usize),
        _ => return None,
    };
    let data = s.get(size.0..size.0 + size.1)?;
    *s = &s[size.0 + size.1..];
    Some(data)
}
fn rsa(input: &[u8], pem: &str) -> Option<Vec<u8>> {
    let raw = STANDARD
        .decode(
            pem.lines()
                .filter(|s| !s.starts_with("---"))
                .collect::<String>(),
        )
        .ok()?;
    let mut seq = der(&mut raw.as_slice(), 48)?;
    if seq.first() == Some(&48) {
        der(&mut seq, 48)?;
        let bits = der(&mut seq, 3)?;
        seq = der(&mut bits.get(1..)?, 48)?;
    }
    let n = BigUint::from_bytes_be(der(&mut seq, 2)?);
    let e = der(&mut seq, 2)?;
    if n.bits() != 1024 || e.len() > 4 || input.len() > 128 {
        return None;
    }
    let m = BigUint::from_bytes_be(input);
    if m >= n {
        return None;
    }
    let bytes = m.modpow(&BigUint::from_bytes_be(e), &n).to_bytes_be();
    let mut out = vec![0; 128];
    out[128 - bytes.len()..].copy_from_slice(&bytes);
    Some(out)
}
fn encrypt(data: &[u8], mode: &str, key: &[u8], iv: &[u8]) -> Result<Vec<u8>> {
    macro_rules! aes {
        ($cipher:ty) => {{
            if mode.ends_with("-cbc") {
                cbc::Encryptor::<$cipher>::new_from_slices(key, iv)
                    .map_err(|_| "AES 参数错误")?
                    .encrypt_padded_vec_mut::<Pkcs7>(data)
            } else {
                let mut cipher = <$cipher>::new_from_slice(key).map_err(|_| "AES 密钥错误")?;
                let mut out = data.to_vec();
                let pad = 16 - out.len() % 16;
                out.resize(out.len() + pad, pad as u8);
                for chunk in out.chunks_exact_mut(16) {
                    cipher.encrypt_block_mut(chunk.into())
                }
                out
            }
        }};
    }
    Ok(match mode {
        "aes-128-cbc" | "aes-128-ecb" => aes!(aes::Aes128),
        "aes-192-cbc" | "aes-192-ecb" => aes!(aes::Aes192),
        "aes-256-cbc" | "aes-256-ecb" => aes!(aes::Aes256),
        _ => return Err("AES 模式不支持".into()),
    })
}
fn decrypt(data: &[u8], mode: &str, key: &[u8], iv: &[u8]) -> Result<Vec<u8>> {
    macro_rules! aes {
        ($cipher:ty) => {{
            if mode == "cbc" {
                cbc::Decryptor::<$cipher>::new_from_slices(key, iv)
                    .map_err(|_| "AES 参数错误")?
                    .decrypt_padded_vec_mut::<Pkcs7>(data)
                    .map_err(|_| "AES 密文无效".into())
            } else if mode == "ecb" && !data.is_empty() && data.len() % 16 == 0 {
                let mut cipher = <$cipher>::new_from_slice(key).map_err(|_| "AES 密钥错误")?;
                let mut out = data.to_vec();
                for chunk in out.chunks_exact_mut(16) {
                    cipher.decrypt_block_mut(chunk.into());
                }
                let pad = out[out.len() - 1] as usize;
                if !(1..=16).contains(&pad) || !out.ends_with(&vec![pad as u8; pad]) {
                    return Err("AES 填充无效".into());
                }
                out.truncate(out.len() - pad);
                Ok(out)
            } else {
                Err("AES 参数错误".into())
            }
        }};
    }
    match key.len() {
        16 => aes!(aes::Aes128),
        24 => aes!(aes::Aes192),
        32 => aes!(aes::Aes256),
        _ => Err("AES 密钥错误".into()),
    }
}

pub fn call(op: &str, args: &Value) -> Result<Value> {
    let bytes = |i: usize| -> Result<Vec<u8>> {
        serde_json::from_value(args[i].clone()).map_err(|_| "字节格式错误".into())
    };
    let s = args[0].as_str().unwrap_or_default();
    let data = match op {
        "hmac" => {
            use ring::hmac;
            let algorithm = match s {
                "HmacSHA1" => hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
                "HmacSHA256" => hmac::HMAC_SHA256,
                _ => return Err("不支持的 HMAC 算法".into()),
            };
            let key = hmac::Key::new(algorithm, &bytes(2)?);
            hmac::sign(&key, &bytes(1)?).as_ref().to_vec()
        }
        "digest" => {
            use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
            let input = bytes(1)?;
            match s {
                "SHA1" => digest(&SHA1_FOR_LEGACY_USE_ONLY, &input).as_ref().to_vec(),
                "SHA256" => digest(&SHA256, &input).as_ref().to_vec(),
                "MD5" => md5::compute(input).0.to_vec(),
                _ => return Err("摘要算法不支持".into()),
            }
        }
        "decrypt" => decrypt(
            &bytes(0)?,
            args[1].as_str().unwrap_or_default(),
            &bytes(2)?,
            &bytes(3)?,
        )?,
        "md5" => return Ok(json!(format!("{:x}", md5::compute(s)))),
        "randomBytes" => {
            let n = args[0].as_u64().filter(|n| *n <= 65536).ok_or("长度错误")?;
            let mut buf = vec![0; n as usize];
            rand::rngs::OsRng
                .try_fill_bytes(&mut buf)
                .map_err(|_| "随机数不可用")?;
            buf
        }
        "from" => match args[1].as_str() {
            Some("hex") => {
                if s.len() % 2 != 0 || !s.is_ascii() {
                    return Err("hex 格式错误".into());
                }
                (0..s.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&s[i..i + 2], 16))
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .map_err(|_| "hex 格式错误")?
            }
            Some("base64") => STANDARD.decode(s).map_err(|_| "base64 格式错误")?,
            _ => s.as_bytes().to_vec(),
        },
        "string" => {
            let data = bytes(0)?;
            return Ok(json!(match args[1].as_str() {
                Some("hex") => data.iter().map(|v| format!("{v:02x}")).collect::<String>(),
                Some("base64") => STANDARD.encode(data),
                _ => String::from_utf8_lossy(&data).into_owned(),
            }));
        }
        "aes" => encrypt(
            &bytes(0)?,
            args[1].as_str().unwrap_or_default(),
            &bytes(2)?,
            &bytes(3)?,
        )?,
        "rsa" => rsa(&bytes(0)?, args[1].as_str().unwrap_or_default()).ok_or("RSA 参数错误")?,
        "inflate" | "deflate" => {
            let input = bytes(0)?;
            let codec: Box<dyn Read> = if op == "inflate" {
                Box::new(ZlibDecoder::new(input.as_slice()))
            } else {
                Box::new(ZlibEncoder::new(input.as_slice(), Default::default()))
            };
            let mut out = vec![];
            codec
                .take(262145)
                .read_to_end(&mut out)
                .map_err(|_| "压缩数据错误")?;
            out
        }
        _ => return Err("未知操作".into()),
    };
    if data.len() > 262144 {
        return Err("结果过大".into());
    }
    Ok(json!(data))
}
