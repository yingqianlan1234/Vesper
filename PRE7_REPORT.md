# Vesper 1.8.0-pre.7 播放加速报告

以工作区 `vesper/` 的 pre.6 为基线。第二、三招已落地。第一招触发停手规则，只交方案。LX 前台仍以完整 Blob 就绪为成功条件。未推送、未发版、未改 Latest，未触发 Actions。

## 第一招 · 流式优先（停手）

两个卡点需要一起解决。

1. `docs/source-plugins.md:64` 规定宿主检查全部 DNS 地址、固定连接地址并逐跳检查重定向。`src-tauri/source-plugins/src/lib.rs:151` 对 musicUrl 返回值仅调用 parse，域名和重定向检查在 `net.rs:87、206` 的真实请求中完成。把第三方插件返回的 HTTP(S) 直接赋给 WebView 会失去这些检查及现有请求计数。当前接口只交付 URL 字符串，没有必需请求头的描述，无法从字符串区分依赖专用请求头的源。官方 QQ 的本地句柄也无法直接用于任意 LX URL。
2. `src/hooks/usePlayback.js:1321、1331、1819` 的唯一播放器在歌词、队列和回滚上下文已切换后才挂载并播放，点播在途时 error 处理让位给 play()。仅改解析函数会在真正发声前丢失候选，后续失败进入整曲回滚或重新解析。完整实现涉及新增宿主流式协议和改造播放事务，超过本轮局部改动范围。

建议后续为 LX 建立受控、短期的本地媒体句柄，复用宿主公网校验、逐跳检查、限额和无 Cookie 请求，支持 Range 和取消。取链结果按完成顺序排队，保留迟到候选。单播放器在同一播放代次下逐个尝试，首次 playing 作为提交点。建议直接播放在 error、格式不支持、非用户中断的 play() 拒绝或 4 秒未 playing 时转同源 Blob，下载或解码失败再换下一家。暂停、切歌、账号变更应作废尝试，禁止自动续播。无法安全流式代理但宿主能下载的链接直接走 Blob。单请求仍为 30 秒，全部尝试共用从补链开始算的 60 秒，按剩余时间截断，禁止重置。以上为方案参数，本版未启用，未执行直连成功、转 Blob 和换源三项测试。

## 第二招 · VIP 并行起跑

- QQ 用 `vip === true`，来自 `src-tauri/src/qq_track.rs:70` 的 pay_play / payplay。网易云搜索、歌单透传上游歌曲（`main.rs:474、873`），按数字 fee 为 1 或 4 判会员或付费，缺失时读 privilege.fee。8 和缺标记走普通路径。未对真实账号各入口的字段覆盖率做抽样。
- `src/playback-session.js` 同时启动官方和 LX。官方返回非空 URL 且现有状态码检查通过，或任一家 LX 音频下载成功，取先成功方。无标记先等官方，无有效资源才补链。无可用插件保留官方错误。两路全败将官方原因及各 LX 取链或下载分类合并，前台仍经 log_supplement_failure 留痕。
- 官方获胜或播放代次失效后，迟到链接不再开始下载。已发出的 Tauri 调用不能撤回，结果不能覆盖前台。保留宿主 LX 单次网络 30 秒、音频下载 25 秒（`net.rs:241`）、补链取链和下载合计 60 秒。普通歌从官方失败开始计补链时限，VIP 从并行启动开始计。原播放器启动和断流恢复的外层计时策略未改。

## 第三招 · 下一首预取和会话缓存

- 播放且不在缓冲状态持续 2.5 秒后检查实际播放队列，只取 index + 1 的网易云或 QQ 曲目。不跨队尾、不猜随机顺序、不预取歌词、本地文件或独立插件平台。账号不明、切换中、前台解析或恢复中均让路。混合队列采用对应平台当前账号。
- 最多一个后台任务。VIP 同时走官方和 LX，后台 LX 逐家串行，只占一个插件运行槽；前台仍并行，不排在预取 Promise 后。暂停、切歌或队列失效会阻止后续下载、下一家和写缓存。已发出的宿主请求可能继续占用资源，后台忙时跳过本次预取。后台失败不发 UI 提示、不写补链日志。
- 按平台、身份代次、账号、曲目、mediaMid、音质隔离内存缓存。最长 5 分钟，若 expi 更短按其秒数，到期在下一次查询淘汰。最多 64 条，Blob 总量最多 64 MiB，超限先移除最早写入项。缓存 Blob 本身，不缓存 object URL。试听不缓存，网易云一次性听歌同步许可只允许从预取交给前台一次。
- QQ 官方候选只有一个槽（`qq_web_auth.rs:182–218`），新 QQ 解析开始时淘汰旧 QQ 官方句柄，保留独立 Blob。点播失败清理对应条目，手动重载音质和断流恢复强制重新解析。默认参数可按真机结果调整。

## 文件清单

下列路径相对 `vesper/`，另见同级 PUSH_MANIFEST.md。

- 新增 `src/playback-session.js`。修改 `src/hooks/usePlayback.js`、`src/source-plugins.js`、`src/App.jsx`。App 仅给三个现有音质重载回调传入刷新标记，无界面变化。
- 测试涉及 `src/source-plugins.test.mjs`、`src/platforms.test.mjs`、`src/queue-plans-integration.test.mjs`、`src/queue-skip-integration.test.mjs`。需模拟重复取链或版权变化的旧夹具使用 expi 为 0 的即时过期链接，保留原回归场景。跨平台续播验证真实缓存命中。
- 版本与说明涉及 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src/updater.js`、`RELEASE_NOTES.md`。根目录新增本报告和推送清单。

## 验证证据

在 `vesper/` 下使用 Node v24.22.1。

- `npm test` 最终退出码 0。Vite 构建通过，Node 单测 18 个文件通过、0 失败、0 跳过，随后 33 条集成命令全部完成，末项为 macOS 自建歌单设置。构建仍有大于 500 kB 的分块提示。临时日志位于 `/tmp/pre7-final.log`。
- `src/source-plugins.test.mjs:184–275` 新增 6 项，覆盖双路先胜、普通歌顺序和失败汇总、下一首与缓存到期、后台静默和暂停、QQ 候选淘汰、同步许可及试听隔离。`src/platforms.test.mjs:218` 起验证浏览 QQ 时只预取网易云原队列下一首，续播不重复取链，且实际 audio.src 切到预取结果。
- `npm run lint` 退出码 0，0 errors / 20 warnings，与任务基线一致。临时日志位于 `/tmp/p7lintfinal`。
- 独立读取 JSON、TOML、Cargo.lock 和 updater 回退常量确认六文件七处均为 1.8.0-pre.7。按 plugins/index.json 的 URL 逐个重新计算 9 个本地文件的 SHA-256，9/9 一致。未修改插件和索引。回读 Markdown，核对发布说明、报告与清单 15 条仓库路径，无重复或缺失。

## 未验证

前端测试使用模拟 IPC、模拟媒体事件及 DOM。未实测 Windows/macOS 真机、真实付费账号及 LX 网络、实际首声耗时、冷启动、后台下载竞争或长时间内存表现。未构建原生安装包，未运行 Rust 测试，未做 Markdown 视觉渲染检查。建议真机核对 VIP 官方先胜与 LX 先胜、预取时暂停或切歌、QQ 候选替换、缓存过期和同步许可。第一招未落地，LX 首次播放仍可能受整首下载耗时影响。
