use serde_json::{json, Value};
use source_plugins::run;
fn call(js: &str, method: &str, input: Value) -> Result<Value, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(run(js.into(), json!({}), method.into(), input))
}
#[test]
fn isolated_lx() {
    let script = r#"
 const {buffer,crypto,zlib}=lx.utils
 for(const name of ['__TAURI__','__TAURI_INTERNALS__','window','document','fetch','XMLHttpRequest','localStorage','process','require','std','os']) if(name in globalThis) throw Error(name)
 lx.send('inited',{sources:{wy:{type:'music',name:'网易云',actions:['musicUrl'],qualitys:['128k']}}})
 lx.on('request', async ({source,info})=>{
 if(buffer.bufToString(await zlib.inflate(await zlib.deflate('你好')))!=='你好' || crypto.md5('abc')!=='900150983cd24fb0d6963f7d28e17f72') throw Error('utils')
 if(crypto.aesEncrypt('a','aes-128-cbc',crypto.randomBytes(16),crypto.randomBytes(16)).length!==16)throw Error('aes')
 return 'https://example.org/'+source+'/'+info.type
 })
 "#;
    assert_eq!(
        call(script, "lx", Value::Null).unwrap()["wy"]["type"],
        "music"
    );
    for key in ["wy", "tx"] {
        assert_eq!(
            call(
                script,
                "musicUrl",
                json!({"source":key,"action":"musicUrl","info":{"type":"128k"}})
            )
            .unwrap(),
            format!("https://example.org/{key}/128k")
        );
    }
}
#[test]
fn rejects_unsafe_urls() {
    for url in ["http://127.0.0.1", "file:///etc", "data:text/plain,x"] {
        assert!(call(
            &format!("lx.on('request',()=>'{url}')"),
            "musicUrl",
            Value::Null
        )
        .is_err())
    }
}
#[test]
#[ignore = "真实社区接口联调"]
fn community() {
    for (name, script) in [
        ("hyw", include_str!("../../../tests/fixtures/lx/hyw.js")),
        (
            "qingliang",
            include_str!("../../../tests/fixtures/lx/qingliang.js"),
        ),
    ] {
        let result = call(script, "lx", Value::Null);
        println!("{name} inited {}", serde_json::to_string(&result).unwrap());
        let input = json!({"source":"wy","action":"musicUrl","info":{"type":"128k","musicInfo":{"songmid":186016,"id":186016,"name":"晴天","singer":"周杰伦"}}});
        println!(
            "{name} {input} => {:?}",
            call(script, "musicUrl", input.clone())
        );
    }
}

#[test]
fn example_contract() {
    let script = concat!(
        r#"
 vesper.request=async url=>{
 if(url.startsWith('https://lrclib.net/'))return {statusCode:200,body:{syncedLyrics:'[00:00.00]歌词'}};
 if(!url.startsWith('https://itunes.apple.com/'))throw Error('unexpected endpoint');
 return {statusCode:200,body:{results:[{trackName:'Blue',artistName:'Test',trackId:7,collectionName:'Jazz',previewUrl:'https://example.org/audio.m4a'}]}};
 };
 "#,
        include_str!("../../../plugins/examples/itunes.js")
    );
    assert_eq!(call(script, "source", Value::Null).unwrap(), true);
    assert_eq!(
        call(script, "search", json!({"query":"Blue"})).unwrap()[0]["name"],
        "Blue"
    );
    let list = call(script, "playlist", json!({})).unwrap();
    assert_eq!(
        call(script, "playlist", json!({"id":list[0]["id"]})).unwrap()[0]["id"],
        7
    );
    assert_eq!(
        call(script, "lyrics", json!({"id":7})).unwrap(),
        "[00:00.00]歌词"
    );
    assert_eq!(
        call(script, "playback-url", json!({"id":7})).unwrap(),
        "https://example.org/audio.m4a"
    );
}
#[test]
fn async_handshake_and_cancel() {
    let script = r#"
 const cancel=lx.request('file:///tmp',{},()=>{throw Error('cancel failed')})
 cancel()
 lx.on('request',()=>Promise.resolve('https://example.org/song'))
 lx.request('https://127.0.0.1',{},error=>{
 if(error)lx.send('inited',{sources:{wy:{name:'wy'}}})
 })
 "#;
    assert_eq!(call(script, "lx", Value::Null).unwrap()["wy"]["name"], "wy");
}

#[test]
fn last_timer_can_complete_lx_handshake_and_async_request() {
    let script = r#"
        setTimeout(() => {
            lx.on('request', async () => {
                await new Promise(resolve => setTimeout(resolve, 0))
                return 'https://example.org/ready'
            })
            lx.send('inited', {sources: {wy: {name: 'wy'}}})
        }, 0)
    "#;
    assert_eq!(call(script, "lx", Value::Null).unwrap()["wy"]["name"], "wy");
    assert_eq!(
        call(script, "musicUrl", Value::Null).unwrap(),
        "https://example.org/ready"
    );
}
