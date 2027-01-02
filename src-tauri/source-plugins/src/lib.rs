pub mod stream;
mod net;
mod utils;
use rquickjs::{CatchResultExt, Context, Function, Runtime};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
type Result<T> = std::result::Result<T, String>;

pub async fn download(url: &str, audio: bool) -> Result<Vec<u8>> {
    let (meta, data) = net::get(url, &Value::Null, audio, false).await?;
    if !matches!(meta["statusCode"].as_u64(), Some(200..=299)) {
        return Err(format!("HTTP {}", meta["statusCode"]));
    }
    Ok(data)
}

// Pending requests belong to one VM. Dropping it cancels outstanding network work.
#[derive(Default)]
struct Requests(std::collections::HashMap<u64, tokio::task::JoinHandle<Result<Value>>>);
impl Drop for Requests {
    fn drop(&mut self) {
        for task in self.0.values() {
            task.abort();
        }
    }
}
fn bridge(op: &str, input: &str, pending: &mut Requests, supplement: bool) -> Result<Value> {
    if input.len() > 1 << 20 {
        return Err("参数过大".into());
    }
    let args: Value = serde_json::from_str(input).map_err(|_| "参数无效")?;
    match op {
        "log" => {
            #[cfg(debug_assertions)]
            eprintln!(
                "插件 {}",
                args[0]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(512)
                    .collect::<String>()
                    .escape_debug()
            );
            Ok(Value::Null)
        }
        "cancel" => {
            if let Some(task) = pending.0.remove(&args[0].as_u64().ok_or("无效请求")?) {
                task.abort();
            }
            Ok(Value::Null)
        }
        "request" => {
            if pending.0.len() >= 8 {
                return Err("请求并发超限".into());
            }
            let id = args[0].as_u64().ok_or("请求编号无效")?;
            let task = tokio::spawn(async move {
                let url = args[1].as_str().ok_or("地址无效")?;
                let (mut meta, bytes) = net::get(url, &args[2], false, supplement).await?;
                meta["body"] = json!(String::from_utf8_lossy(&bytes));
                Ok(meta)
            });
            pending.0.insert(id, task);
            Ok(Value::Null)
        }
        _ => utils::call(op, &args),
    }
}

pub async fn run(
    script: String,
    mut metadata: Value,
    method: String,
    input: Value,
) -> Result<Value> {
    static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let permit = LIMIT.acquire().await.map_err(|_| "运行时关闭")?;
    let response = tokio::task::spawn_blocking(move || {
        if script.len() > 1 << 20
            || !matches!(
                method.as_str(),
                "musicfree" | "source" | "lx" | "musicUrl" | "search" | "playlist" | "lyrics"
                    | "playback-url"
            )
        {
            return Err("脚本或方法无效".into());
        }
        let supplement = method == "musicUrl";
        let deadline = Instant::now() + Duration::from_secs(if supplement { 35 } else { 12 });
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        rt.set_memory_limit(32 << 20);
        rt.set_max_stack_size(512 << 10);
        rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        metadata["rawScript"] = json!(script);
        let output = ctx
            .with(|ctx| -> rquickjs::Result<String> {
                let setup: Function = ctx.eval(include_str!("bridge.js"))?;
                let count = std::cell::Cell::new(0);
                let pending = std::rc::Rc::new(std::cell::RefCell::new(Requests::default()));
                let network = pending.clone();
                let native = Function::new(ctx.clone(), move |op: String, args: String| {
                    count.set(count.get() + 1);
                    let result = if count.get() > 512 || Instant::now() > deadline {
                        Err("调用超限".to_owned())
                    } else {
                        bridge(&op, &args, &mut network.borrow_mut(), supplement)
                    };
                    serde_json::to_string(&result).unwrap_or_default()
                })?;
                let dispatch: Function = setup.call((native, metadata.to_string()))?;
                let script = if metadata["type"] == "musicfree" {
                    format!("({})(function(module,exports,require){{\n{}\n}}, {}, {})",
                        include_str!("musicfree.js"), script, include_str!("mf-html.js"), include_str!("mf-crypto.js"))
                } else { script };
                ctx.eval::<(), _>(script).catch(&ctx).map_err(|e| {
                    rquickjs::Error::new_from_js_message("script", "JS", e.to_string())
                })?;
                dispatch.call::<_, ()>((method.clone(), input.to_string()))?;
                while Instant::now() < deadline {
                    // Settle promises before deciding whether the bridge has work left.
                    let jobs = ctx.drain_jobs();
                    if Instant::now() >= deadline {
                        break;
                    }
                    jobs.map_err(|e| {
                        rquickjs::Error::new_from_js_message("job", "JS", e.to_string())
                    })?;
                    let state: String = dispatch.call(("poll", ""))?;
                    match state.as_str() {
                        "" => break,
                        "again" | "timer" => {}
                        _ => return Ok(state),
                    }
                    let ready = pending
                        .borrow()
                        .0
                        .iter()
                        .find(|(_, task)| task.is_finished())
                        .map(|(id, _)| *id);
                    if let Some(id) = ready {
                        let task = pending.borrow_mut().0.remove(&id).unwrap();
                        let result = tokio::runtime::Handle::current()
                            .block_on(task)
                            .unwrap_or_else(|e| Err(e.to_string()));
                        dispatch.call::<_, ()>(("reply", json!([id, result]).to_string()))?;
                        continue;
                    }
                    if state == "timer" {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                }
                Ok(String::new())
            })
            .map_err(|e| e.to_string())?;
        if output.is_empty() || output.len() > 1 << 20 {
            return Err("脚本超时、未返回或结果过大".into());
        }
        let mut data: Value = serde_json::from_str(&output).map_err(|_| "结果格式无效")?;
        if let Some(err) = data["error"].as_str() {
            return Err(err.to_owned());
        }
        if matches!(method.as_str(), "musicUrl" | "playback-url") {
            net::parse(data["value"].as_str().ok_or("播放链接必须是字符串")?)?;
        }
        Ok(data["value"].take())
    })
    .await
    .map_err(|e| e.to_string())?;
    drop(permit);
    response
}
