use serde_json::{json, Value};
use source_plugins::run;
fn call(js: &str, method: &str, input: Value) -> Result<Value, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(run(js.into(), json!({}), method.into(), input))
}

fn check(script: &str, mock: &str, lyric: &str) {
    assert_eq!(call(script, "source", Value::Null).unwrap(), true);
    let js = format!("vesper.request=async(url,options)=>{{{mock}\nthrow Error(url)}};\n{script}");
    let invoke = |method, input| call(&js, method, input).unwrap();
    let tracks = invoke("search", json!({"query":"Blue"}));
    let id = &tracks[0]["id"];
    assert!(!id.as_str().unwrap().is_empty());
    assert_eq!(tracks, json!([{"id":id,"name":"Blue","artists":["Test"],"album":"Jazz","duration":123000}]));
    let lists = invoke("playlist", json!({}));
    assert!(!lists[0]["name"].as_str().unwrap().is_empty());
    assert_eq!(invoke("playlist", json!({"id":lists[0]["id"]})), tracks);
    assert_eq!(invoke("lyrics", json!({"id":id})), lyric);
    assert_eq!(invoke("playback-url", json!({"id":id})), "https://example.org/a.mp3");
}

#[test]
fn kugou() {
    check(include_str!("../../../plugins/sources/kugou.js"), r#"
    const ok = body => ({statusCode:200,body});
    if(url.includes('special/list')) return ok({data:{info:[{specialid:8,specialname:'Jazz'}]}});
    if(url.includes('keyword=Blue') || url.includes('specialid=8')) return ok({data:{info:[
      {hash:'DEF',filename:'Test - Blue',duration:123,album_name:'Jazz'}]}});
    if(url.includes('search?') && url.includes('hash=DEF')) return ok({candidates:[{id:2,accesskey:'x'}]});
    if(url.includes('download?') && url.includes('id=2')) return ok({content:'WzAwOjAxLjI1XeatjA=='});
    if(options.body?.resource[0].hash==='DEF') return ok({data:[{relate_goods:[{hash:'ABC',info:{bitrate:128}}]}]});
    if(url.endsWith('hash=ABC&key=6ba7bcd8af909eff5343cf764daf82c1')) return ok({url:['https://example.org/a.mp3']});
    "#, "[00:01.25]歌");
}

#[test]
fn kuwo() {
    check(include_str!("../../../plugins/sources/kuwo.js"), r#"
    const ok = data => ({statusCode:200,body:{code:200,data}});
    const rows = [{rid:7,name:'Blue',artist:'Test',duration:123,album:'Jazz'}];
    if(url.includes('key=Blue')) return ok({list:rows});
    if(url.includes('getRcmPlayList')) return ok({data:[{id:8,name:'Jazz'}]});
    if(url.includes('pid=8')) return ok({musicList:rows});
    if(url.includes('musicId=7')) return ok({lrclist:[{time:'1.25',lineLyric:'歌'}]});
    if(url.includes('mid=7')) return ok({url:'https://example.org/a.mp3'});
    "#, "[00:01.25]歌");
}

#[test]
fn jamendo() {
    let original = include_str!("../../../plugins/sources/jamendo.js");
    assert_eq!(call(original,"source",Value::Null).unwrap(),true);
    assert!(call(original,"search",json!({"query":"Blue"})).unwrap_err().contains("CONFIG.client_id"));
    check(&original.replace("client_id: ''", "client_id: 'mock-only'"), r#"
    if(!url.includes('client_id=mock-only&')) throw Error('client');
    const ok = results => ({statusCode:200,body:{results}});
    const rows = [{id:'7',name:'Blue',artist_name:'Test',duration:123,album_name:'Jazz'}];
    if(url.includes('search=Blue')) return ok(rows);
    if(url.includes('/playlists/?')) return ok([{id:'8',name:'Jazz'}]);
    if(url.includes('/playlists/tracks/') && url.endsWith('id=8')) return ok([{tracks:rows}]);
    if(url.endsWith('id=7')) return ok([{audio:'https://example.org/a.mp3'}]);
    "#, "");
}

#[test]
fn migu() {
    let script = include_str!("../../../plugins/sources/migu.js");
    check(script, r#"
    const ok = body => ({statusCode:200,body});
    if(url.includes('text=Blue') || url.includes('text='+encodeURIComponent('钢琴')))
      return ok({songResultData:{result:[{contentId:'7',copyrightId:'C&8',songName:'Blue',
        singers:[{name:'Test'}],albums:[{name:'Jazz'}],duration:'02:03',rateFormats:[{resourceType:'3',formatType:'HQ'}]}]}});
    if(url.includes('contentId=7&copyrightId=C%268&resourceType=3&toneFlag=HQ&lowerQualityContentId=7'))
      return ok({data:{url:'https://example.org/a.mp3'}});
    "#, "");
    let mock = r#"vesper.request=async url=>{
      if(!url.endsWith('playlistId=9')) throw Error(url);
      return {statusCode:200,body:{data:{songList:[{name:'Blue',contentId:'7',copyrightId:'C'}]}}}
    };"#;
    let list = call(&format!("{mock}{script}"), "playlist", json!({"id":9})).unwrap();
    assert_eq!(list[0]["name"], "Blue");
}
