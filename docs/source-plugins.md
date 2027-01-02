# Vesper 音源插件一期

入口在「设置 → 插件」。全功能源进入顶部平台菜单，共用搜索框、侧栏歌单、曲目行、歌词和播放器。内置在线源仍为网易云和 QQ 音乐。本地曲库保留原有入口。LX 脚本仅在内置平台解析抛错、缺少链接或返回失败码时补链，按启用列表的安装顺序尝试。内置成功、试听片段和后续播放中断均不触发这条补链分支。

## 单文件与安装

插件是一份不超过 1 MiB 的 UTF-8 JS。原生源和 LX 开头的文档注释是 manifest，每行一个字段。

```js
/**
 * @type source
 * @id itunes-preview
 * @name iTunes 试听
 * @description 搜索 iTunes 公开试听片段，歌词来自 LRCLIB。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
 */
```

- name、description、version、author、homepage 为非空文本，单项最多 512 个 UTF-16 码元。解析失败拒绝安装。主页只作为元数据。
- 全功能源必须声明 type 为 source 和稳定的 id，匹配 `^[a-z0-9][a-z0-9.-]{0,63}$`，保留前缀 `lx-`。内部平台 ID 为 `plugin:<id>`。
- 省略 type 的既有 LX 头按 LX 导入。LX 的 id 为 `lx-` 加脚本原始 SHA-256 小写十六进制的前 16 位，文件改变会产生新 ID。
- 本地和市场共用读取、大小限制、SHA-256、头部解析、弹窗确认、沙箱握手和保存流程。市场强制比对清单摘要和身份。本地文件没有独立的可信预期值，弹窗展示计算结果供人工核对。确认前不执行代码，同 ID 仅在确认且握手成功后替换。
- 主窗口用 localStorage 的 `vesper.sourcePlugins.v1` 保存已确认的脚本、摘要、元数据、握手结果及开关。启用时重新握手，每次调用前校验脚本摘要。停用和删除撤下平台、作废请求结果并停止该全功能源播放。已启动的沙箱任务可能运行至结束或超时。LX 已补给的音频可继续播放。脚本无法访问宿主存储。

## 全功能源契约

调用一次 `vesper.register({...})`，传入下列四个函数。参数和结果均须可 JSON 序列化，同步返回与 Promise 都可以。失败时抛出 Error。每次调用在新 VM 中重新加载脚本，跨调用需要的信息应编码进 id。

| 方法 | 单个参数 | 返回值 |
| --- | --- | --- |
| search | `{query: string}` | Track[] |
| playlist | `{}` 或 `{id: ID}` | 无 id 返回 Playlist[]，有 id 返回 Track[] |
| lyrics | `{id: ID}` | LRC 字符串，无歌词返回空串 |
| playback-url | `{id: ID}` | 单个 HTTP(S) 音频文件地址 |

ID 是非空字符串或安全整数。Playlist 为 `{id, name}`。Track 为 `{id, name, artists: string[], album?: string, duration: number}`，时长单位毫秒，非负。列表最多 1000 项，一期只返回一页。适配器将歌手和专辑映射为宿主的 name 对象，宿主负责标记来源。额外字段如封面 URL、HTML、账号、播放地址不会带入曲目渲染。本机混合收藏、插播、账号和推荐接口未开放给插件。

`await vesper.request(url, options)` 返回 `{statusCode, statusMessage, headers, body}`，body 尝试 JSON 解析，失败则保留文本。支持 GET、HEAD、POST，POST 支持 form、字符串 body 和 JSON body。允许 Accept、Content-Type、User-Agent、Referer、Range、Authorization、X-API-Key、Origin 请求头。调试日志使用 `vesper.log(...values)`，单条截取 512 个字符。不要记录凭据或带签名的地址。

[样例脚本](../plugins/examples/itunes.js) 通过 iTunes Search 查询可试听歌曲，用固定关键词生成两个歌单，按 trackId 调用 Lookup 取得 previewUrl，使用歌曲名与歌手名向 LRCLIB 请求 syncedLyrics。试听长度按 30 秒估计，完整歌词与试听片段时间轴可能不一致。样例不在发行包内。

## MusicFree 兼容层（一期）

单文件 CommonJS。已有 source 和 LX 头优先，无 type、name 标签且含 `module.exports =` 的脚本进入候选流程。本地以摘要前 16 位生成 `mf-<hex>`，确认前只显示候选名和原件摘要，市场另校验清单 SHA-256、类型、摘要派生 ID。确认后在 QuickJS 中校验非空字符串 platform、version、author 及 search、getMediaSource 函数，市场还核对导出名称及版本，成功才保存。description 可选，appVersion、srcUrl、env、userVariables 不作为权限、升级或配置入口。变更字节会产生新 ID。

| MusicFree 接口 | 宿主映射及降级 |
| --- | --- |
| search(keyword,1,'music') | search，取 data 或数组，title、artist、album、duration 秒转歌曲名、单个歌手、专辑、毫秒 |
| search 的 album、artist、sheet、其他类型 | 不支持。统一搜索只显示曲目，不发非曲目搜索请求 |
| getMediaSource(musicItem,'standard') | playback-url，取 url，由 Rust 校验并下载。缺链接走播放器失败分支，不传自定义播放头、音质列表 |
| getLyric(musicItem) | lyrics，取 rawLrc 或字符串，无方法或无歌词返回空串。翻译、逐字、远程歌词地址不转换 |
| getTopLists() | playlist({})，展开分组 data 或平铺榜单。缺榜单或详情接口返回空列表 |
| getTopListDetail(item,1) | playlist({id})，榜单 ID 为 JSON 字符串 `["top",item]`，取 musicList、data 或数组 |
| getAlbumInfo(item,1) | 部分映射，详情 ID 为 `["album",item]` |
| getMusicSheetInfo(item,1) | 部分映射，详情 ID 为 `["sheet",item]` |
| importMusicSheet(link) | 部分映射，详情 ID 为 `["import",link]`，只读曲目 |
| getArtistInfo 及其他接口 | 不支持，未知详情类型返回空列表 |

MusicFree 沙箱的 env.getUserVariables() 返回空对象，不读取宿主环境。仅酷我音乐 2025.09.16 使用 high，数字时长按毫秒，分秒字符串转毫秒。此分支仅经合成测试，该原件第 138 行存在语法错误。

侧栏只生成榜单入口。专辑、歌单、导入需调用方提供上述 JSON 字符串，当前 UI 没有生成入口。缺少可选详情方法返回空数组，插件异常、超时和网络错误走已有失败处理。每次调用独立 VM，曲目 ID 为带 platform 的原始曲目 JSON，包含额外字段，可能随队列持久化，插件不应在其中放凭据。单 ID 上限 16384 个 UTF-16 码元，超长曲目或榜单跳过。取第一页至多 1000 项，仍受 1 MiB 总返回限制。

### 沙箱依赖与差异

仅 MusicFree 工厂收到 module、exports、require。五个模块均支持 default 访问，未知模块报错。

- axios 支持函数调用、request、get、post、baseURL、扁平 params 与数组、headers、字符串或 JSON body、responseType text/json、validateStatus、响应 data/status/statusText/headers/config。默认尝试 JSON，失败保留文本。仅使用 vesper.request，头按 Rust 白名单过滤。无二进制响应、流、Cookie、实例、拦截器、取消、自定义适配器、嵌套参数或自定义超时。未消费的配置不会改变宿主行为。
- dayjs 仅支持 dayjs.unix(秒).format('YYYY-MM-DD')，使用本地日期，无通用构造、加减或其他格式。
- he.decode 支持带分号的 amp、lt、gt、quot、apos、nbsp 和十进制、十六进制数字实体。无完整 HTML5 实体表和 encode。
- cheerio.load 解析常规静态片段，支持标签、通配符、#id、.class、属性存在与简单等值、后代、直接子级、逗号分组，find/children/parent/each/map/get/toArray/eq/first/last/length/数字下标、attr/text/html 读取。仅处理常见实体与数字实体。无完整 HTML5 纠错、脚本原文规则、完整 CSS、伪类、修改器或浏览器 DOM。
- crypto-js 提供 MD5、SHA1、SHA256、enc.Hex/Utf8/Base64 的 parse/stringify、WordArray 的 words/sigBytes/toString、AES.encrypt/decrypt。原始 WordArray 密钥 128/192/256 位，mode.CBC（需 IV）及 ECB，pad.Pkcs7，密文对象 ciphertext 或 Base64。复用 Rust AES 与编码桥，ring 计算 SHA、HmacSHA1 与 HmacSHA256（消息、密钥，返回 WordArray）。无口令派生、其他模式和填充、流式更新及完整 WordArray API。UTF-8 非法序列采用宿主替换字符。

仍经 main 窗口命令、QuickJS 限额和同一 Rust 出口，HTTP(S)、地址过滤、fake-ip 的 DoH 回退、逐跳校验、体积及频率限制不变。没有文件系统、通用模块加载、Tauri 或主窗口 DOM。启用后进入现有平台和全部搜索，不参与 LX 补链。

## LX 映射

`globalThis.lx` 提供 version 为 2.0.0、env 为 desktop、currentScriptInfo（含 rawScript）、EVENT_NAMES、on、send、request 和 utils。

- `on('request', handler)` 注册解析器，`send('inited', {sources})` 声明平台。仅保留 kw、kg、tx、wy、mg、local，要求 name 非空、type 为 music、actions 为单项 musicUrl。qualitys 过滤为 128k、320k、flac、flac24bit 后至少剩一项。updateAlert 仅写调试日志，不自动下载。
- 网易云映射 wy，QQ 音乐映射 tx。standard、exhigh、lossless、hires 依次映射上述四档，优先选不高于偏好的最高可用档，否则取最低档。仅传歌曲 ID、songmid、mediaMid、名称、歌手和专辑名。handler 接收 `{source, action:'musicUrl', info:{type, musicInfo}}`，必须返回或 resolve HTTP(S) 字符串。
- `lx.request(url, options, (err, resp, body) => {})` 共用同一网络出口，返回取消函数。buffer.from 与 bufToString 支持 UTF-8、hex、base64。crypto 提供 md5、randomBytes、aesEncrypt（AES-128/192/256 CBC、ECB，PKCS#7）和 rsaEncrypt（LX 兼容用 1024 位 PEM 公钥、无填充）。zlib 的 inflate、deflate 返回 Promise。字节表示使用 Uint8Array，不提供 Node 全套 Buffer 接口。

## 市场

[清单样例](../plugins/index.json) 是 JSON 数组。每项字段为唯一 id、name、version、type（source、musicfree 或 lx）、url、sha256（下载文件原始字节的 64 位小写十六进制摘要）、description。版本作为字符串精确匹配。修改脚本或换行后需重算摘要。摘要只能校验清单所承诺的内容，清单来源仍需信任。

默认占位地址为 `https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/index.json`。本期没有发布文件。待 muse 建仓后，将清单中的 url 指向实际 raw 文件，更新 src/source-plugins.js 的 registryUrl 或在市场页输入新地址。加载成功后地址保存为 `vesper.pluginRegistry`。

## 隔离与网络

采用方案 C，在 Rust 独立包中嵌入 rquickjs 0.15.0。主程序和插件独立测试使用各自的 Cargo.lock，均需将 rquickjs-sys 保持在 0.15.0 或更高版本，详见 [RUSTSEC-2026-0709](https://rustsec.org/advisories/RUSTSEC-2026-0709.html)。QuickJS 不需要额外 WebView、跨窗口消息和页面导航权限，能在无图形环境验证真实 JS、Promise 和宿主桥。代价是增加原生编译依赖、每次冷启动、需要自行实现计时器和兼容工具。VM 与宿主在同一进程，不能提供进程级崩溃隔离。

- Tauri 命令只接受 main 窗口。脚本只在 QuickJS 求值，无浏览器 DOM、fetch、XHR、Tauri、文件系统、模块加载器和存储绑定。脚本不能指定 IPC 命令。宿主用 JSON 传参，禁止把任意返回地址交给 WebView 直接联网。
- 最多四个并行 VM，每个限制 32 MiB JS 堆、512 KiB 栈、12 秒执行时间、512 次桥调用、8 个并发网络任务。停止 VM 会取消未完成的网络任务。工具二进制结果上限 256 KiB。
- Rust 出口只允许 HTTP(S)，禁系统代理、自动重定向与宿主 Cookie。解析并检查所有 DNS 地址，拒绝非公网、回环、私网、链路本地、共享、元数据及特殊地址，用检查过的地址建立连接。每个重定向都重新解析和检查，最多四次，不转发原请求头和请求体。全局滚动一分钟最多 60 跳。
- 清单、脚本及普通响应上限 1 MiB、8 秒。音频走同一 Rust 出口，最多 32 MiB、25 秒。下载完成后仅交给 audio 一个 Blob URL，CSP 仅为媒体增加 blob:。整文件缓冲会增加起播延迟，大文件和 HLS 不适用。

## 复核

根目录运行 `npm test`、`npm run lint`、`npm run build`。用 `cargo test --manifest-path src-tauri/source-plugins/Cargo.toml` 验证独立运行时。公开服务联调另用 `cargo test --manifest-path src-tauri/source-plugins/Cargo.toml community -- --ignored --nocapture`，该探针打印实际返回或报错，退出成功仅表示采集完成。

两个 MIT 样本仅在 tests/fixtures/lx，来自 [HYWmusic](https://raw.githubusercontent.com/pdone/lx-music-source/main/hyw/latest.js) 和 [轻量音源](https://raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js)。通过网页文本行重建，未核对上游原始字节。轻量音源原头缺 homepage，测试版补了仓库主页，原样导入会被拒绝。以下是 2026-12-22 运行记录，网络权限阻断，未取得远端音频。HYWmusic 过滤后保留 kw、kg、tx、wy、mg，轻量音源保留 kg、kw、tx、wy。

```text
hyw inited {"Ok":{"bili":{"actions":["musicUrl"],"name":"bili","qualitys":["128k","320k"],"type":"music"},"kg":{"actions":["musicUrl"],"name":"kg","qualitys":["128k","320k","flac","flac24bit"],"type":"music"},"kw":{"actions":["musicUrl"],"name":"kw","qualitys":["128k","320k","flac","flac24bit"],"type":"music"},"mg":{"actions":["musicUrl"],"name":"mg","qualitys":["128k","320k","flac","flac24bit"],"type":"music"},"qs":{"actions":["musicUrl"],"name":"qs","qualitys":["128k","320k","flac"],"type":"music"},"tx":{"actions":["musicUrl"],"name":"tx","qualitys":["128k","320k","flac","flac24bit"],"type":"music"},"wy":{"actions":["musicUrl"],"name":"wy","qualitys":["128k","320k","flac","flac24bit"],"type":"music"},"xm":{"actions":["musicUrl"],"name":"xm","qualitys":["128k","320k"],"type":"music"},"ytb":{"actions":["musicUrl"],"name":"ytb","qualitys":["128k","320k"],"type":"music"}}}
hyw {"action":"musicUrl","info":{"musicInfo":{"id":186016,"name":"晴天","singer":"周杰伦","songmid":186016},"type":"128k"},"source":"wy"} => Err("Error: HTTP: reqwest::Error { kind: Request, source: hyper_util::client::legacy::Error(Connect, ConnectError(\"tcp open error\", Os { code: 1, kind: PermissionDenied, message: \"Operation not permitted\" })) }\n    at <anonymous> (eval_script:69:40)\n")
qingliang inited {"Ok":{"kg":{"actions":["musicUrl"],"name":"酷狗音乐","qualitys":["128k","320k","flac"],"type":"music"},"kw":{"actions":["musicUrl"],"name":"酷我音乐","qualitys":["128k","320k","flac"],"type":"music"},"tx":{"actions":["musicUrl"],"name":"QQ音乐","qualitys":["128k"],"type":"music"},"wy":{"actions":["musicUrl"],"name":"网易云音乐","qualitys":["128k","320k","flac"],"type":"music"}}}
qingliang {"action":"musicUrl","info":{"musicInfo":{"id":186016,"name":"晴天","singer":"周杰伦","songmid":186016},"type":"128k"},"source":"wy"} => Err("Error: 当前歌曲未找到可播链接：wy-yutang:128k: 网络请求失败；wwwweb:wy:128k: 网络请求失败；gd:128k: 网络请求失败；wy-kangqi:128k: 网络请求失败；netease-free: 网络请求失败；wy-qjqq:128k: 网络请求失败；same-song:wwwweb:128k: 网络请求失败；same-song:kuwo-direct:128k: 网络请求失败\n    at fail (eval_script:44:21)\n    at <anonymous> (eval_script:432:92)\n")
```

### 本轮验证边界

| 项目 | 2026-12-22 实测 |
| --- | --- |
| npm test | 退出 0。Node 24.22.1 的汇总为 18 个文件通过、0 失败。将同一清单逐文件独立执行，共 125 个用例通过、0 失败。后续集成脚本有 35 条通过记录。 |
| npm run lint / npm run build | 依次退出 0、0。0 errors、20 warnings。Vite 提示存在大于 500 kB 的分块。 |
| 独立 Rust 包 | 退出 0。3 个网络策略测试、4 个运行时测试通过。默认忽略的社区探针已单独执行，结果见上。 |
| Tauri | 提取 main.rs 两个新命令和注册宏后，以项目编译的依赖执行 rustc --emit metadata 通过。Linux 常规检查缺少 GDK 等开发包。手动指定系统库名并提供已装 D-Bus 运行库元数据后，cargo check 退出 101，现有 keyring、local_library、qq_web_auth 受平台配置限制。没有链接、启动 Windows 或 macOS 应用。 |
| 界面 | jsdom 执行生产构建，模拟 IPC、音频和弹窗，检查导入取消、安装前确认、启停、删除、歌单、搜索、歌词请求和音频 Blob 挂载。QuickJS 独立执行样例，模拟公开接口响应。未验证真实服务、音频解码和真机布局。 |
| 对比度 | 以主题变量计算 nr-ink 对底色、卡片、对话框、按钮和悬停色，透明层按 night-0 合成。obsidian 最低 12.64:1，crystal 最低 14.46:1。无浏览器截图，未实测渐变背景与控件几何。 |
