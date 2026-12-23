# Vesper 1.8.0-pre.7 流式优先实现报告

本地工作树已实现 LX 流式优先、同源 Blob 和迟到候选回退。版本号六文件七处仍为 1.8.0-pre.7。尚未推送，未触发 Actions，未操作 Release 或 Latest。

## 基线与范围

按仓库内 PRE7_REPORT.md 第一招和现有两招工作树修改。当前本地 HEAD 为 34ab0ab，缓存的 origin/main 为 7d87427，本地无法解析指定的 f1dbbd。大量文件此前就处于未提交或未跟踪状态。交付只选下列 13 个文件，不以整个 git diff 为交付范围。推送前仍需通过 GitHub 核对远端基线。本地 .github/workflows/ci.yml 监听 main 推送，提交消息需带 [skip ci]。

- 播放器与测试共 5 个文件，分别为 src/hooks/usePlayback.js、src/playback-session.js、src/source-plugins.js、src/lx-stream.js、src/source-plugins.test.mjs。
- 宿主共 6 个文件，分别为 src-tauri/src/main.rs、src-tauri/tauri.macos.conf.json、src-tauri/source-plugins/Cargo.toml 及该 crate 的 src/lib.rs、src/net.rs、src/stream.rs。
- 文档为 RELEASE_NOTES.md 和 PRE7_STREAM_REPORT.md。

## 设计与出口检查

1. 主窗口通过 src-tauri/src/main.rs 的 lx_stream 申请或关闭句柄，lx_blob 负责可取消的同源全量下载。插件只返回上游 URL。播放器只接收宿主返回且通过格式检查的回环地址，或本地 Blob。
2. source-plugins/src/stream.rs 的 open 先调用 net::parse。每个句柄绑定 127.0.0.1 随机端口和 128 位随机路径。只接受匹配路径的 HTTP/1.1 GET，允许单段 Range，包括开放尾端和后缀。最多 4 个在用操作，每个监听器最多 8 条并发连接。关闭时中止监听任务，JoinSet 随之释放并取消在途请求。30 分钟为句柄兜底寿命，超长曲目到期后再拖动可能需要重新取链。
3. serve 与原下载器共同调用 net.rs:146 的 request。每段每跳走同一 CALLS 计数器，每 60 秒最多 60 次。每跳解析全部地址，拒绝私网、回环、链路本地和元数据地址；沿用原合成地址 DoH 校验，resolve_to_addrs 固定连接目标。禁用系统代理和自动跳转，最多跟随 4 跳，每次 Location 经 redirect 和 parse 后再次检查 DNS。
4. 流式上游使用空选项，仅传校验后的 Range，不转发浏览器 Cookie、授权头和来源头。仅返回 200 或 206，过滤响应头，按块写回。沿用 32 MiB 上限，检查长度、已知分段总长和实际读取量。超限或违规直接断开，不向 WebView 转交跳转地址。Blob 再次走原受控下载器。
5. 未改内置 QQ、网易云提供方及全功能插件脚本。共享层变化为提取受控请求函数、启用 Tokio io-util、注册主窗口命令、给 macOS 单独覆盖的 media-src 补上 blob:。原全功能插件和后台预取继续走 source_plugin_download，不使用新监听器。

## 与底稿的差异及原因

- 宿主现有接口一次返回完整字节，因此采用回环 HTTP 按块传输，支持浏览器单段请求。没有增加多段 multipart 支持。上游忽略 Range 时保留其 200 全量响应。没有新增请求头协议，依赖专用头的链接可能两条路径都失败。
- src/source-plugins.js 的 supplement 用串行 Promise 链保存已完成和迟到的候选。第一条有效链接先交付播放事务，挂载后才开端口。src/playback-session.js 区分官方竞速结束和播放代次失效，前者不会丢掉已选 LX 的迟到候选。VIP 仍按官方与 LX 先交付可尝试结果的一方进入播放，LX 胜出后队列只含 LX 候选，不把迟到官方许可插进已切换的播放上下文。
- src/lx-stream.js 监听同一个 audio 的 playing 和 error，play() 成功返回本身不提交。格式不支持、媒体错误、非用户中断的播放拒绝或挂载后 4 秒未 playing，均关闭句柄并改用同源 Blob。开通句柄另设 4 秒上限，开通失败也可走 Blob。下载或解码失败才推进到下一候选。Blob 等待 playing 使用剩余总预算。首次 playing 后断流交由既有恢复逻辑处理。
- 从补链开始计时 60 秒，含排队、等待挂载、下载和试播。前台取链每家最多等 30 秒，宿主补链网络请求与媒体分段各限 30 秒，下载限 25 秒。总计时器不会随换源重置，前台按剩余时间截断并撤销在用句柄。原插件 VM 仍有 35 秒运行上限，已发出的 musicUrl IPC 无主动中止接口，迟到结果不能再启动媒体传输。已提交后的正常媒体读取不受起播总预算限制。
- usePlayback.js 在点播及自动播放恢复两处接入，切歌、暂停、清空当前条目、账号失效及卸载时关闭句柄。迟到开通的句柄立即关闭。暂停后恢复或回滚至已撤销的 LX 源时重新取链。非自动播放的准备和后台预取仍走 Blob，避免在没有播放意图时打开监听器。预取命中复用已有 Blob，流式事务及其句柄不写会话缓存。
- 继续按插件记录最终失败，沿用 supplement.jsonl 的 plugin、stage、category、quality 及时间字段，UI 依插件顺序汇总。流式失败但同源 Blob 成功按该源成功处理。用户取消不记作音源失败。

## 验证与局限

- npm test 全量通过，含 Vite 构建、18 个 Node 测试文件及后续集成脚本，结束于 Windows 和 macOS 设置页用例。首轮在 a11-integration.test.mjs:37 等待歌词跟随按钮超时，未改测试，下一轮通过。全量执行期间补齐队列移除时的撤销、已撤销来源的回滚与恢复失败处理，未再单独复现这些分支的真实桌面行为。
- node src/source-plugins.test.mjs 通过 28/28。新增 9 项覆盖首次 playing、error、格式不支持、播放拒绝、4 秒、候选排队及换源、迟到开通、60 秒截断和开通后取消。npm run lint 通过，0 错误、19 条 Hooks 警告。
- 另用队列集成夹具构建实际应用，模拟 IPC 和媒体事件，点播 B、暂停、恢复 B、切回官方 A，取链顺序为 2、2、1。两次开通与关闭的句柄逐一匹配，DOM 中始终只有一个 audio。
- src-tauri/source-plugins 下 cargo check --offline 通过，cargo test --offline 共 14 项通过、0 失败、1 项按原设置忽略（真实社区接口）。包括共享 redirect_policy、address_policy、fake_ip_policy、限额、私网与元数据拒绝、路径与 Range、取消时内存连接关闭。
- src-tauri 下 cargo check --offline 被 gdk-sys 缺少 gdk-3.0.pc 阻断。Windows MSVC 交叉检查在 ring 缺少 lib.exe 处停止。main.rs 通过 rustfmt 语法解析，桌面命令的类型检查和链接仍未验证。
- 沙箱无法绑定回环端口，沙箱外测试审批未通过。取消测试使用 Tokio 内存双工连接。未验证真实 TCP 分段、WebView 解码、真实 CDN 跳转、跨平台播放时延和实际日志落盘。未调用真实付费接口。
- 逐条读取 plugins/index.json 对应的本地字节并重算 SHA-256，9/9 相符。未改插件或索引。GitHub 连接器不可用，远端提交、Latest 实际值和远端工作流状态未核验。
