# 网易云播放上报修复报告

真机反馈已确认同步开关开启。此次补齐双事件、歌单来源、应用路由和本地回执。原始漏记原因仍未由真机回执锁定，未验证网易云时长、等级或最近播放是否变化。

## 改动与参考实现

- `src/hooks/usePlayback.js:1023–1039,1172–1182` 从当前网易云歌单的 `w.qqPlaylist.id` 取得真实 ID，保留在播放队列快照中。会话使用快照，不读取后来浏览的页面。搜索、FM、自建混合队列及缺少 ID 的恢复队列不猜来源。现有持久化队列只保存来源类型，重启后无法还原歌单 ID。本次未更改存储格式。未发现独立专辑播放队列，不把曲目的所属专辑当作播放来源。
- `src/listening.js` 建立合格且已授权、有许可的会话时发 startplay。暂停不结算，切歌或自然结束仍须有效收听至少 30 秒，play 只提交一次。短听可能只有开始事件。默认关闭、按账号保存和中途开启不补发保持不变。
- `src/hooks/useNeteaseListeningReport.js` 和 `src/providers.js` 复用原命令和账号复核，只转发对应事件所需字段。开始成功不显示结算成功提示。认证或权限失败沿用停报处理。
- `src-tauri/src/netease_listening.rs:54–180,289–318` 开始时将来源绑定到许可，防止重复开始，结算仍一次性消费许可。两类事件各自执行并发限制、5 秒间隔、每小时 60 次，避免切歌前后两类事件互相限流。快速切歌可能被限制开始事件，结算仍独立校验。保留账号、有效秒数、8 小时、实际经过时间和曲长向上取整加 1 秒的上限检查。
- 对照 [Enhanced scrobble.js](https://raw.githubusercontent.com/NeteaseCloudMusicApiEnhanced/api-enhanced/main/module/scrobble.js)，EAPI 编码路径为 `/api/feedback/weblog`，请求 Cookie 加入 `os=osx`。两次事件均含歌曲 id、type=song、字符串 mainsite 和 mainsiteWeb（均为 1），来源已知时带 content=id=来源ID。play 加入 source=list、可用的 sourceId、time、download=0、wifi=0、end=playend，切歌也使用该 end。缺来源省略 sourceId 和 content。按任务要求把参考中的连续请求拆到会话开始和结算两个时点。
- 对照 [YesPlayMusic Player.js](https://raw.githubusercontent.com/qier222/YesPlayMusic/master/src/utils/Player.js) 和 [track.js](https://raw.githubusercontent.com/qier222/YesPlayMusic/master/src/api/track.js)，歌曲 ID 取自许可，切歌用有效整秒。自然结束先校验有效秒数，再使用原生取流 time 毫秒向下取整的曲长。曲长缺失、低于 30 秒或超过真实经过时间时回退到有效整秒。未调用第三方 /scrobble 服务。
- `src-tauri/src/netease_listening.rs:355–506` 通过 main.rs 的 NeteaseHttp.send 和共享 Router 访问原 clientlog 端点。写请求按 retry_policy 使用 ConnectOnly，仅连接失败时允许切换出口，超时和业务失败不重发。保留 HTTP 与原始业务响应双重判断。

## 查回执

主窗口上报命令执行后追加到 Tauri 应用数据目录下的 `scrobble.jsonl`。每行包含 timestampMs（Unix 毫秒）、trackId、action、http、code、success、error（错误分类）。无响应或无法解析时相应字段为 null，无法匹配许可时歌曲 ID 也为空。不存账号、Cookie、许可、请求体或响应正文。文件写入失败仅输出固定错误提示。未进入原生命令的前端跳过不会产生回执。

真机可从有明确 ID 的在线歌单播放一首超过 30 秒后切歌，再自然播完另一首。按歌曲 ID 和时间核对两类事件及响应，并单独对照同账号官方时长。success 只表示接口确认收到。

## 检查结果

- `src/listening.test.mjs` 覆盖短听只开始、来源、重听与去重。`src/providers.test.mjs` 核对结算 IPC 白名单。`src/listening-integration.test.mjs` 区分两类模拟 IPC，核对开始、有效秒数、授权恢复与迟到不补报。
- `npm test` 退出 0，构建完成，单测摘要 `tests 18 / pass 18 / fail 0`，后续集成脚本执行至“通过：macOS 顶栏、三源自动连播、独立设置页、主题切换和批量加入歌单、导入写盘重试”。
- `npm run lint` 退出 0，`20 problems (0 errors, 20 warnings)`，包含 React Hook 依赖警告。
- `node --test src/listening.test.mjs src/providers.test.mjs src/listening-integration.test.mjs` 输出 `tests 3 / pass 3 / fail 0`。
- 在 src-tauri 中执行 `cargo +1.99.0 test --locked netease_listening` 退出 101，`The system library gdk-3.0 required by crate gdk-sys was not found.` 未进入仓库 Rust 测试。使用已安装的 1.99.0，未修改默认工具链。
- 补充隔离验证在 /tmp/vescheck 临时工程中进行，提取原生模块、路由和必要的主程序定义，排除 Tauri 窗口与命令封装。离线运行 5 项模块测试及 1 项临时文件写入检查，`test result: ok. 6 passed; 0 failed`。独立读回两行合成回执，分别为 startplay 200/200 成功和 play 403/-460 失败，仅有上述 7 个字段。未验证 Tauri 命令编译、实际应用目录权限、真实代理切换、网易云登录、网络请求或服务端入账。
- 相关文件 git diff --check 通过。未改版本、暂存、提交、推送或发版。

## 冷启动

保留 usePlayback.js 取流前最多 300 ms 的授权恢复等待。超时后首曲可能没有许可，两类事件均缺失。延长等待会影响首播，事后补签会改变授权边界，本次未修改。模拟集成检查覆盖迟到授权不补报。
