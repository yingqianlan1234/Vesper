use serde_json::{json, Value};
use source_plugins::{download, run};

fn call(script: &str, method: &str, input: Value) -> Result<Value, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(run(
            script.into(),
            json!({"type":"musicfree"}),
            method.into(),
            input,
        ))
}

const PLUGIN: &str = r#"
const track={id:7,title:'蓝',artist:'甲',duration:5.25,token:'private-field'}
module.exports={platform:'模拟',version:'1',author:'test',
 search:(q,page,type)=>({data:q==='蓝'&&type==='music'&&page===1?[track]:[]}),
 getLyric:t=>({rawLrc:'[00:00]'+t.title}),
 getMediaSource:(t,q)=>({url:'https://example.org/'+q+'/'+t.token}),
 getTopLists:()=>[{data:[{id:5,title:'热门'}]}],
 getTopListDetail:t=>({musicList:t.id===5?[track]:[]})}
"#;

#[test]
fn musicfree_contract() {
    assert_eq!(
        call(PLUGIN, "musicfree", Value::Null).unwrap()["platform"],
        "模拟"
    );
    let songs = call(PLUGIN, "search", json!({"query":"蓝"})).unwrap();
    assert_eq!(songs[0]["duration"], 5250);
    let input = json!({"id":songs[0]["id"]});
    assert_eq!(call(PLUGIN, "lyrics", input.clone()).unwrap(), "[00:00]蓝");
    assert_eq!(
        call(PLUGIN, "playback-url", input).unwrap(),
        "https://example.org/standard/private-field"
    );
    let lists = call(PLUGIN, "playlist", json!({})).unwrap();
    assert_eq!(
        call(PLUGIN, "playlist", json!({"id":lists[0]["id"]})).unwrap(),
        songs
    );
    for js in ["module.exports={}", "module.exports={", "require('fs')"] {
        assert!(call(js, "musicfree", Value::Null).is_err());
    }
}

#[test]
fn musicfree_dependencies() {
    let js = r#"
    const c=require('crypto-js'), hex=c.enc.Hex, utf=c.enc.Utf8
    if(c.MD5('abc').toString()!=='900150983cd24fb0d6963f7d28e17f72' ||
       c.SHA1('abc').toString()!=='a9993e364706816aba3e25717850c26c9cd0d89d' ||
       c.SHA256('abc').toString()!=='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' ||
       utf.parse('蓝').toString(c.enc.Base64)!=='6JOd') throw Error('hash')
    let rejected=false
    try { c.pad.NoPadding } catch { rejected=true }
    if(!rejected)throw Error('unsupported padding')
    const key=hex.parse('00'.repeat(16))
    for(const [mode,expected] of [[c.mode.CBC,'1de29a0fd42b9e73e72736c44fb71d72'],[c.mode.ECB,'976a995f94cf4c1e24b6e2fb067e7a69']]){
      const cfg={mode,iv:hex.parse('01'.repeat(16)),padding:c.pad.Pkcs7}
      const encrypted=c.AES.encrypt('abc',key,cfg)
      if(encrypted.ciphertext.toString()!==expected || c.AES.decrypt(encrypted.toString(),key,cfg).toString(utf)!=='abc') throw Error('AES')
    }
    const $=require('cheerio').load('<div><a class="x" href="a">A&amp;B</a></div>')
    if($('div a.x').attr('href')!=='a'||$('div').children().text()!=='A&B')throw Error('html')
    if(typeof document!=='undefined'||typeof fetch!=='undefined'||typeof __TAURI__!=='undefined')throw Error('host')
    "#;
    call(&format!("{js}\n{PLUGIN}"), "musicfree", Value::Null).unwrap();
}

#[test]
fn musicfree_network_and_errors() {
    for (code, reason) in [
        ("require('axios').get('http://127.0.0.1/')", "非公网"),
        ("require('axios').post('file:///tmp/x',{})", "HTTP(S)"),
        ("Promise.reject(Error('failed'))", "failed"),
        ("new Promise(()=>{})", "超时"),
    ] {
        let js = format!("{PLUGIN}\nmodule.exports.search=()=>{code}");
        let error = call(&js, "search", json!({"query":"蓝"})).unwrap_err();
        assert!(error.contains(reason), "{error}");
    }
}

#[test]
#[ignore = "真实网络，单独运行"]
fn musicfree_community() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    for url in [
        "https://raw.githubusercontent.com/ThomasBy2025/musicfree/refs/heads/main/plugins/kw.js",
        "https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/bilibili/index.js",
        "https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/audiomack/index.js",
    ] {
        match rt.block_on(download(url, false)) {
            Err(e) => println!("{url} {e}"),
            Ok(bytes) => println!(
                "{url} {} bytes sha256 {:?}",
                bytes.len(),
                ring::digest::digest(&ring::digest::SHA256, &bytes)
            ),
        }
    }
}

#[test]
fn musicfree_community_dependencies() {
    let vectors = r#"
    const c = require('crypto-js'), he = require('he'), dayjs = require('dayjs')
    const message = 'The quick brown fox jumps over the lazy dog'
    if (c.HmacSHA1(message,'key').toString(c.enc.Base64) !== '3nybhbi3iqa8ino29wqQcBydtNk=' ||
        c.HmacSHA256(message,'key').toString() !== 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8')
      throw Error('HMAC')
    if (he.decode('&lt;&amp;&#39;&#x84dd;&gt;&quot;&nbsp;&apos;') !== "<&'蓝>\"\u00a0'") throw Error('he')
    const noon = new Date(2024,1,29,12).getTime()/1000
    if (dayjs.unix(noon).format('YYYY-MM-DD') !== '2024-02-29') throw Error('dayjs')
    if (Object.keys(env.getUserVariables()).length) throw Error('env')
    "#;
    call(&format!("{vectors}\n{PLUGIN}"), "musicfree", Value::Null).unwrap();
}

#[test]
fn musicfree_kw_mapping() {
    let js = PLUGIN
        .replace("模拟", "酷我音乐")
        .replace("version:'1'", "version:'2025.09.16'")
        .replace("duration:5.25", "duration:5250");
    let songs = call(&js, "search", json!({"query":"蓝"})).unwrap();
    assert_eq!(songs[0]["duration"], 5250);
    assert_eq!(
        call(&js, "playback-url", json!({"id":songs[0]["id"]})).unwrap(),
        "https://example.org/high/private-field"
    );
}
