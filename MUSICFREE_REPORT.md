# Vesper MusicFree 一期复核记录

2026-12-23，工作区 1.8.0-pre.7，旧 HEAD 34ab0ab。兼容层已通过合成测试，**社区原件验收 0/3，市场新增 0**。第一轮未获得原件字节。第二轮已核对 3 件，握手 2 件，详见文末。

## ① 接口映射

| 接口 | 结论 | Vesper 行为 |
|---|---|---|
| module.exports | 已映射 | platform、version、author、search、getMediaSource 必需，description 可选 |
| search music | 已映射 | search(query,1,'music') → Track[]，时长秒转毫秒 |
| search album | 降级 | 搜索只接收曲目，未请求专辑 |
| search artist | 降级 | 未请求歌手 |
| search sheet 及其他类型 | 降级 | 未请求歌单等非歌曲结果 |
| getMediaSource | 已映射 | playback-url，standard，取 url，不转发播放头 |
| getLyric | 已映射 | lyrics，rawLrc 或字符串，缺失返回空串 |
| getTopLists | 已映射 | playlist({})，分组展平，无详情能力时返回空列表 |
| getTopListDetail | 已映射 | playlist({id})，top 类型，第一页 |
| getAlbumInfo | 部分映射 | album 类型详情，需指定专辑对象 |
| getMusicSheetInfo | 部分映射 | sheet 类型详情，需指定歌单对象 |
| importMusicSheet | 部分映射 | import 类型详情，需指定链接，仅读取 |
| getArtistInfo | 不支持 | 无歌手模型，未知详情类型返回空列表 |
| appVersion、env、srcUrl、userVariables | 不支持 | 不执行版本约束、环境注入、自动更新或变量配置 |

仅榜单有可发现的侧栏入口。另三类详情 ID 见 [兼容文档](docs/source-plugins.md#musicfree-兼容层一期)。曲目 JSON 作为 ID 保留跨 VM 字段，单项 16384 码元，过长跳过，总结果仍限 1 MiB。字段变化会影响去重，敏感字段可能进入队列存储。

## ② 依赖子集

| 模块 | 已实现 | 未实现或差异 |
|---|---|---|
| axios | 函数、request/get/post、baseURL、headers、扁平与数组 params、JSON/字符串、text/json、validateStatus、响应对象 | 头按白名单过滤，无二进制、流、实例、Cookie、拦截器、取消、嵌套参数、定制超时或转换器 |
| cheerio | load、标签、通配符、类、ID、简单属性、后代、直接子级、分组、find/children/parent/each/map/get/toArray/eq/first/last、下标、length、attr/text/html | 静态片段解析，非完整 HTML5/CSS，缺复杂实体、伪类、脚本原文处理、修改器 |
| crypto-js | MD5/SHA1/SHA256，Hex/Utf8/Base64，WordArray 基础字段和 toString，AES 128/192/256 CBC/ECB 加解密、PKCS7 | 无口令派生、其他模式或填充、流式 API、HMAC、完整 WordArray，非法 UTF-8 替换字符 |

只提供上述模块及 default 别名。其他 require 报错。没有另开 HTTP 通道。原 Rust 地址过滤、DoH 回退、重定向、限流、体积限制、音频下载与 VM 限额沿用。原件未到手，无法根据样本实际运行补齐依赖。

## ③ 文件清单

相对开工时工作树记录，旧 HEAD 的差异不等于本轮改动。

新增

- src-tauri/source-plugins/src/musicfree.js — CommonJS 工厂、依赖白名单、axios 和四件套。
- src-tauri/source-plugins/src/mf-html.js — 静态 HTML 查询。
- src-tauri/source-plugins/src/mf-crypto.js — CryptoJS 外观和编码。
- src/musicfree.test.mjs — 合成模块和前端接线测试。
- src-tauri/source-plugins/tests/musicfree.rs — QuickJS、受控出口、已知向量与单独运行的下载探针。
- MUSICFREE_REPORT.md — 本报告。

修改

- src/source-plugins.js:12–147 — 识别候选、清单校验、握手、MusicFree ID 上限、enabledSources 共用源列表和聚合搜索。确认前不执行脚本，本地只有计算摘要供人工比对，市场另验原件哈希、派生 ID，确认后检查导出名和版本。
- src/components/PluginSettings.jsx:6 — 复用确认弹窗和列表，避免把新增类型标作 LX。
- src-tauri/source-plugins/src/lib.rs:83、113 — 增加握手方法，仅为 musicfree 加载工厂。
- src-tauri/source-plugins/src/bridge.js — 同一请求回调保留原文，提供初始化编码桥和元信息握手。
- src-tauri/source-plugins/src/utils.rs — 复用原编码与加密，补齐二进制摘要、AES 解密。
- src-tauri/source-plugins/Cargo.toml、src-tauri/source-plugins/Cargo.lock、src-tauri/Cargo.lock — 将原锁定的 ring 0.17.14 声明为直接依赖。
- package.json — npm test 接入新增 Node 文件。Rust 测试由独立包 cargo test 自动发现。
- docs/source-plugins.md — 契约、市场、依赖、降级、安全边界。

## ④ 测试证据

Node v24.22.1，计数按 Node 输出的测试文件及后续集成日志分开记录。

| 命令 | 改前 | 改后 |
|---|---|---|
| npm test | 退出 1，文件 18 通过 / 0 失败，集成 28 条成功后 src/a11-integration.test.mjs:37:1326 等待超时，后续未执行 | 退出 0，文件 19 通过 / 0 失败，集成 37 条成功，含原超时项 |
| npm run lint | 退出 0，0 errors，19 warnings | 退出 0，0 errors，19 warnings |
| npm run build | 未单跑，npm test 内置构建通过 | 独立退出 0，Vite 提示存在超过 500 kB 的分块 |
| node src/musicfree.test.mjs | 无 | 5 项通过、0 失败 |
| cargo test --offline --locked（src-tauri/source-plugins） | 未做基线统计 | 退出 0，17 通过、0 失败、2 默认忽略，含新增 3 项 |

编译使用本机 Rust 1.99.0 工具链。第一次预编译临时盘空间不足，移到工作区后成功。全量 npm 执行期间补充了沙箱异常配置处理，此后单跑新增 Node 文件及完整 Rust 套件通过。未修改原超时用例，不能据单次复跑确定基线超时原因。

合成验证（仅模拟通过）

- 真实 QuickJS 执行自建模块，握手 platform=模拟。search('蓝',1,'music') 返回一首，id 7，5.25 秒转 5250 ms。下一 VM 对该项 getMediaSource(item,'standard') 得到 example.org 测试 URL，getLyric(item) 得到 [00:00]蓝。getTopLists() 得到热门，getTopListDetail({id:5,title:'热门'},1) 与搜索曲目一致。另用 Node 合成对象验证 album、sheet、import 和缺失接口。
- 真实 Rust 出口拒绝 axios GET 回环、POST file 协议。成功 POST 的参数和文本响应仅模拟。QuickJS 对 abc 验证 MD5、SHA1、SHA256，AES-128 全零密钥 CBC（IV 全 01）密文 1de29a0fd42b9e73e72736c44fb71d72，ECB 密文 976a995f94cf4c1e24b6e2fb067e7a69，均解回 abc。AES-192/256 未单测。Node 限时循环与 Rust 永不返回 Promise 分别覆盖中断和未返回分支。
- jsdom 使用生产构建，以合成清单和模拟 IPC 执行已有集成流程，确认前零调用，确认弹窗类型、启停、菜单、聚合首次播放、歌单、歌词、Blob 和删除通过。没有真实桌面、截图、几何、双主题对比度或音频解码实测，未改样式。

## ⑤ 社区样本逐项结论

下表所有“未验”均为**被网络环境挡住未验**。每个地址都经 curl 及 Vesper 的 source_plugins::download 实际尝试。原件未下载，SHA-256 不可计算、不能比对，未执行插件，故无真实方法入参或返回值。未把合成模块算作原件模拟。

| 样本与原件地址 | 许可 | SHA-256 / 比对 | 装载 | search | getMediaSource | getLyric | 歌单 |
|---|---|---|---|---|---|---|---|
| [酷我](https://raw.githubusercontent.com/ThomasBy2025/musicfree/refs/heads/main/plugins/kw.js) | [分发仓](https://github.com/ThomasBy2025/musicfree)未核得授权，单件未知 | 未取得 / 未比对 | 未验 | 未验 | 未验 | 未验 | 未验 |
| [Bilibili](https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/bilibili/index.js) | [上游仓](https://github.com/maotoumao/MusicFreePlugins)标 GPL-3.0，分发单件待核 | 未取得 / 未比对 | 未验 | 未验 | 未验 | 未验 | 未验 |
| [Audiomack](https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/audiomack/index.js) | [上游仓](https://github.com/maotoumao/MusicFreePlugins)标 GPL-3.0，分发单件待核 | 未取得 / 未比对 | 未验 | 未验 | 未验 | 未验 | 未验 |

[社区订阅](https://github.com/ThomasBy2025/musicfree/blob/main/plugins/plugins.json)提供酷我和 Bilibili 地址，酷我使用其中指向的原始 GitHub URL。[插件订阅](https://github.com/maotoumao/MusicFreePlugins/blob/master/plugins.json)提供 Audiomack。另见 [Audiomack 网页代码](https://github.com/maotoumao/MusicFreePlugins/blob/v0.1/dist/audiomack/index.js) 引用了 dayjs，一期未实现，若分发版相同会在装载时失败。网页展示不足以证明原件字节一致。

三次终端下载均为 curl (7) Failed to connect to hatch-egress-proxy port 3128。申请联网执行返回 approval request failed，未提供进一步原因。独立包中运行以下命令，仅采集下载结果，退出 0 不代表下载通过。

```text
cargo test --offline --locked --test musicfree musicfree_community -- --ignored --nocapture
kw.js          DNS: failed to lookup address information: Temporary failure in name resolution
bilibili       DNS: failed to lookup address information: Temporary failure in name resolution
audiomack      DNS: failed to lookup address information: Temporary failure in name resolution
```

## ⑥ 市场

plugins/index.json 未修改，无新增 id/type/名称，plugins/musicfree/ 未落原件。三者均因缺原件、许可及冒烟证据不满足上架条件。通过后才可使用 musicfree 类型、mf- 加摘要前 16 位、author/homepage/description 及许可说明，本仓 raw 占位地址随文件发布后才能访问。

## ⑦ 未验证项与下一步

一期尚欠原件实测和许可核验。网络可用后重取字节、核对摘要和分发许可，确认后在 QuickJS 逐项记录实参、返回摘要与音频可用性，再决定上架。未验证真实公网成功响应、真实 fake-ip 回退及桌面主流程。二期根据原件补依赖、评估稳定曲目 ID 和专辑、歌单入口。

## ⑧ 边界

未 commit、未 push、未发版、未升版本号、未改自动更新、未改内置网易云和 QQ 两源与 LX 兼容层既有行为。没有 checkout、reset、stash 或新建仓库。

## 第二轮：社区原件冒烟

2026-12-23，1.8.0-pre.7。直接从 `~/workspace/codex-accounts/mf-samples/` 复制到 `plugins/musicfree/`，未重新下载。以下 SHA-256 在复制前、复制后及最终复核均与交接值逐字一致。

| 文件与分发源 | 仓库及许可 | SHA-256 |
| --- | --- | --- |
| [kw.js](https://raw.githubusercontent.com/ThomasBy2025/musicfree/refs/heads/main/plugins/kw.js) | ThomasBy2025/musicfree，许可未核 | `7a29b21630ee8c79094dfc411a2a7160144e69ddb47968fbdacae469ed2cbe4f` |
| [bilibili.js](https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/bilibili/index.js) | maotoumao/MusicFreePlugins，GPL-3.0 上游 | `3e49093f80d553d96439745891812c848388a32ae7dca346c1c3282748783be1` |
| [audiomack.js](https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/audiomack/index.js) | maotoumao/MusicFreePlugins，GPL-3.0 上游 | `1b1f49fc1e0aa5933c3b45ce999d975e4f7fc5f69df2a487dd87830555cf01d5` |

### 实测记录

独立包 source_plugins::run 以 type=musicfree 启动真实 QuickJS。临时探针仅为推荐标签、推荐列表、sheet 搜索增加调用入口，并在 Rust 出口记录去掉查询串的请求路径和异常。已撤去探针，最终垫片复核握手、音乐搜索和榜单主路径。未模拟响应。以下 K 表示装载失败，D 表示被网络环境挡住未验。

| 原件 | 握手 platform / version / author | search | getMediaSource | getLyric | 歌单 |
| --- | --- | --- | --- | --- | --- |
| kw | K。静态声明为酷我音乐 / 2025.09.16 / 反馈Q群@365976134 | 晴天，1，music → K | 未调用，无曲目 | 有导出，K 未调用 | 全部 K |
| bilibili | bilibili / 0.3.0 / 猫头猫 | 晴天，1，music → D | D 无首条，未调用 | 未导出 | 榜单、详情、收藏夹均 D |
| audiomack | Audiomack / 0.0.2 / 猫头猫 | Drake，1，music → D | D 无首条，未调用 | 未导出 | 本地榜单 28 项，首项 All Genres，其余 D |

- K 的完整错误为 `Error converting from js 'script' into type 'JS': Error: invalid redefinition of parameter name at eval_script:249:10`（最终包装位置）。独立运行 node --check 指向 kw.js:138，`SyntaxError: Identifier 'z' has already been declared`。第 137 行 R(x,z) 的 z 又在第 138 行用 let 声明。未改写源码或在装载时替换文本。
- D 的完整错误链为原件 axios → vesper.request → net::get → tokio::net::lookup_host → `DNS: failed to lookup address information: Temporary failure in name resolution` → `Error: DNS: failed to lookup address information: Temporary failure in name resolution at <anonymous> (eval_script:71:40)`。独立 socket.getaddrinfo 对 search.kuwo.cn、api.bilibili.com、api.audiomack.com 均报 `[Errno -3] Temporary failure in name resolution`。酷我仅独立探测 DNS，原件未发请求。
- HTTP_PROXY、HTTPS_PROXY、ALL_PROXY 已注入。src/net.rs 先校验解析地址并显式 no_proxy()。独立 curl -I https://api.bilibili.com/ 经环境代理报 `curl: (7) Failed to connect to hatch-egress-proxy port 3128 after 0 ms: Couldn't connect to server`。沙箱外同一冒烟命令被审批拒绝 `approval request failed`，未放宽出口限制。

### 逐项输入及返回

以下详情页均传第 1 页。无上游返回时的固定 ID、链接及 slug 仅用于触发请求，未验证资源存在。没有拿固定歌曲替代搜索首条。

- 酷我尝试 getTopLists()、getTopListDetail({id:"16"},1)、getRecommendSheetTags()、getRecommendSheetsByTag({id:""},1)、search("晴天",1,"sheet")、getMusicSheetInfo（下述同一详情对象）、importMusicSheet("https://www.kuwo.cn/playlist_detail/1")。均在进入函数前 K。
- Bilibili 音乐搜索、getTopLists()、getTopListDetail({id:"ranking/v2?rid=0&type=all"},1) 都在 api.bilibili.com/x/frontend/finger/spi 遇 D。importMusicSheet("1") 在 api.bilibili.com/x/v3/fav/resource/list 遇 D，插件捕获并打印错误后返回 []，不计成功。
- Audiomack 的 search("Drake",1,"music") 和 search("Drake",1,"sheet") 都在 api.audiomack.com/v1/search 遇 D。getTopLists() 本地返回两组，展开 28 项。用首项 `{"title":"All Genres","url_slug":null,"type":"trending","id":"All Genres"}` 调 getTopListDetail(item,1)，api.audiomack.com/v1/music/trending/page/1 遇 D。getRecommendSheetTags() 在 audiomack.com/playlists 遇 D，getRecommendSheetsByTag({id:""},1) 在 api.audiomack.com/v1/playlist/categories 遇 D。getMusicSheetInfo({id:"1",artistItem:{url_slug:"audiomack"},url_slug:"trending"},1) 在 audiomack.com/ 遇 D。

### 改动和上架判定

- src-tauri/source-plugins/src/musicfree.js 增加 dayjs.unix(seconds).format('YYYY-MM-DD')、he.decode 常见六种命名实体和数字实体、env.getUserVariables() 空配置。原件未用 dayjs 直接构造、add、valueOf 或 he.encode，未实现。仅酷我音乐 2025.09.16 数字时长按毫秒、分秒转毫秒，播放档位 high。该分支只通过合成验证。
- 同目录 mf-crypto.js 与 utils.rs 通过 ring 补 Audiomack 的 HmacSHA1 和 Bilibili 的 HmacSHA256。tests/musicfree.rs 新增已知向量和酷我映射两项测试。docs/source-plugins.md 同步五模块范围。
- 上架需装载成功，且搜索到播放、可用歌词接口有真实成功证据或完整逻辑验证。缺失歌词能力单列。酷我语法错误，另两件均未得到曲目，未验证媒体解析、音频、歌词及联网歌单响应。未验桌面端。真实请求通过 0，市场新增 0，plugins/index.json 未修改。后续通过后才写本仓 raw 地址，随文件推送发布后生效。本轮未提交、推送、发版或升版本。

### 全量回归

| 命令 | 本轮结果 |
| --- | --- |
| npm test | 退出 0，19 文件通过、0 失败，集成 37 条成功（36 条“通过”加 Moments OK） |
| npm run lint | 0 errors，19 warnings |
| npm run build | 退出 0，100 模块，954 ms，保留分块大小警告 |
| src-tauri/source-plugins 下 cargo test --offline --locked | 19 通过、0 失败、2 忽略，较基线增 2 |

独立按字节比较三个副本与交接文件，一致。用 rustdoc 转换新增来源表、冒烟表和依赖清单，JSDOM 核对两表每行各 3、6 列及摘要和依赖名。Chromium 截图受沙箱限制，外部截图审批返回 approval request failed，未核对视觉排版。
