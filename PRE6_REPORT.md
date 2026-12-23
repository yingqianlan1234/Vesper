# Vesper 1.8.0-pre.6 补链竞速报告

## 变更范围

- src/hooks/usePlayback.js:289–300 未修改。网易和 QQ 仍先请求官方资源，仅失败时进入补链。无匹配源时仍抛原异常。
- src/source-plugins.js:152 起按 wy / tx 筛选已启用且声明对应音源的插件。所有候选同时启动，每个任务包含 lxPayload、run(musicUrl) 和 media(url)。media 等 Rust 下载完整字节并包装为原格式 Blob，Promise.any 才能选中该任务。没有新增解码或试听校验。
- Tauri invoke 没有暴露取消句柄。胜出后迟到的链接不再下载，已发出的请求可继续到结束，结果不进入播放。Rust 仍限制最多 4 个沙箱并发，超过 4 个可能排队，总计时包含排队时间。
- 失败时按发生顺序调用 log_supplement_failure，沿用 src-tauri/src/main.rs:918 的 supplement.jsonl 追加逻辑。保留 plugin、stage、category、quality。胜出后迟到的失败仅记日志。全部失败按插件列表顺序生成原 SupplementError，cause 取列表最后一家。到总上限仍未完成的任务按 run 或 audio 各记一次超时，后续结果丢弃。

## 超时

| 位置 | 调整 | 影响 |
| --- | --- | --- |
| src-tauri/source-plugins/src/net.rs:235–251 | 8 秒 → 30 秒 | 仅 musicUrl 内的单次网络请求。其他非音频仍 8 秒，下载音频仍 25 秒 |
| src-tauri/source-plugins/src/lib.rs:87–88 | 12 秒 → 35 秒 | 仅 musicUrl 沙箱，为请求外的脚本处理留 5 秒，其他方法仍 12 秒 |
| src/source-plugins.js:159–161 | 无统一上限 → 60 秒 | 35 秒取链加 25 秒下载，所有任务和阶段共享计时，不按源累加，不含官方请求 |

## 版本核对

全仓 rg --hidden 排除 .git 和 node_modules，旧版本仅见 PRE5_REPORT.md 和 RELEASE_NOTES.md 历史条目。以下六个文件七个位置均为 1.8.0-pre.6。

- package.json:3
- package-lock.json:3,9（顶层和根包）
- src-tauri/Cargo.toml:3
- src-tauri/Cargo.lock:4917（vesper）
- src-tauri/tauri.conf.json:1
- src/updater.js:2（FALLBACK_APP_VERSION）

## 验证
- npm test 全量通过，Vite 构建成功，Node 测试文件 18 通过、0 失败，后续集成脚本全部通过，末项为 macOS 模拟设置页测试。

- npm run lint 结果为 0 errors、20 warnings，补链文件无警告。
- src-tauri/source-plugins 下 RUSTUP_TOOLCHAIN=1.99.0 cargo test --offline 通过 12 项，失败 0 项，忽略 1 项真实社区接口测试。
- src/source-plugins.test.mjs 覆盖多源并发、首个完整下载胜出、卡住的下载、迟到失败仅留痕、迟到链接不下载、全失败汇总及日志、模拟时钟下跨阶段共用 60 秒。
- 未做真机 QQ VIP、四源冷启动、真实音频播放及应用数据目录落盘验证。JS 单测验证到模拟 IPC 调用及参数，未测实际网络耗时。

## 推送

目标为 yingqianlan1234/Vesper 的 main。GitHub 未连接，实际推送 0 个文件，新提交哈希暂无，未回读远端。未触发 Actions，未发布 Release，未修改 Latest。仓库 CI 监听 main 推送，推送时需在提交消息中使用 [skip ci]。

待推送共 12 个文件，包括上列六个版本文件和以下六个文件。

- src/source-plugins.js
- src/source-plugins.test.mjs
- src-tauri/source-plugins/src/lib.rs
- src-tauri/source-plugins/src/net.rs
- RELEASE_NOTES.md
- PRE6_REPORT.md
