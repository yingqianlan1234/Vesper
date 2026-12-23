# Vesper 1.8.0-pre.5 本地交付报告

本次以当前工作树和《QQ_VIP_SUPPLEMENT_DIAG_2026-12-23.md》第 2、4 条为准。保留了 `src-tauri/source-plugins/src/bridge.js:8` 的 `group: log, groupEnd() {}` 和 `net.rs:184` 的首跳白名单项 `"x-request-key"`。未操作 Git 远端、推送、触发 CI 或发布。

## 1. LX 补链失败记录

- `src/source-plugins.js:136–182` 在 supplement 内分开等待取链和下载。每次失败都发出一条记录，即使下一源成功。未尝试插件时原样抛出原错误。未修改全局 errorText、其他源、选档或重试策略。
- 全部失败时抛出原生 Error，`name` 为 `SupplementError`，`message` 汇总各次失败，`failures` 按尝试顺序保存下列结构，`cause` 保留最后一次原始异常供调试。原始异常不参与日志和 UI 拼接。
- 插件名只接受不超过 64 字符的常规名称，超出范围用「未知插件」。音质取实际传入的档位，无法识别时为 unknown。错误只取已识别的类别或 HTTP 状态码，其余归为未知错误。未记录请求头、链接、歌曲信息或堆栈。

```json
[
  {"plugin":"长青","stage":"audio","category":"HTTP 403","quality":"flac"},
  {"plugin":"Huibq","stage":"run","category":"TypeError","quality":"320k"}
]
```

沿用 `src/App.jsx` 的 errorText 和 `src/hooks/usePlayback.js` 的播放失败前缀。上述模拟输入的提示由「播放失败：操作失败，请稍后重试」变为「播放失败：长青 下载失败（HTTP 403）；Huibq 取链失败（TypeError）」。403 仅为测试输入。

`src-tauri/src/main.rs:918,1127` 通过现有 Tauri invoke 通道新增并注册主窗口命令 `log_supplement_failure`，追加到 `app_data_dir()/supplement.jsonl`（应用标识 `app.vesper.music`）。每行仅有 `time`（Unix 毫秒）、`plugin`、`stage`（run 取链、audio 下载）、`category`、`quality`。JS 不等待日志返回，IPC 拒绝、目录或写入失败均静默降级。异常退出前未完成的记录可能丢失。

## 2. 顶部搜索遮罩

`src/App.jsx:1239` 已有全屏遮罩。原先侧栏被提高到 z-index 46，位于遮罩 45 上方，菜单另有直接的 6px 模糊。主页面在层级 1，仅依赖带透明度过渡的全屏 backdrop-filter。因此侧栏发糊并不能证明全屏背景采样生效。代码可确认两处路径不同，尚无法确定原机 WebView 只变暗的具体合成原因。

`src/styles/night-radio.css:603–648` 将 12px 背景模糊和主题底色限定到 `.nr-search-scrim[data-open='true']`，去掉遮罩透明度过渡。顶部搜索时侧栏回到层级 2，与主页面共用同一静态遮罩。顶栏 55 和搜索宿主 56 在其上，输入框和联想列表不被该层覆盖。空页面搜索保留原侧栏专用规则。没有给主内容加 filter 或逐帧滤镜动画。

`src/search-suggest.test.mjs:68` 用 JSDOM 加载真实 tokens 和 night-radio CSS，检查 obsidian 和 crystal 的遮罩变量、层级、唯一匹配的模糊规则与收起状态。深浅遮罩分别为 rgba(6,9,15,0.56) 和 rgba(235,241,250,0.66)。按搜索框展开态文字与底色变量计算，深色 #F2F4F8 / #121620 为 16.42∶1，浅色 #0F172A / #FFFFFF 为 17.85∶1。此项仅覆盖输入文字与底色。

## 3. 版本与发布说明

逐项解析 JSON、TOML 和 updater 回退常量，七个值一致。

| 文件与行号 | 核对项 | 结果 |
|---|---|---|
| package.json:3 | version | 1.8.0-pre.5 |
| package-lock.json:3,9 | 顶层和根包 | 均为 1.8.0-pre.5 |
| src-tauri/Cargo.toml:3 | package.version | 1.8.0-pre.5 |
| src-tauri/Cargo.lock:4917 | vesper 包 | 1.8.0-pre.5 |
| src-tauri/tauri.conf.json:1 | version | 1.8.0-pre.5 |
| src/updater.js:2 | FALLBACK_APP_VERSION | 1.8.0-pre.5 |

### RELEASE_NOTES.md 顶部新增原文

```markdown
# Vesper 1.8.0-pre.5

预发布版：本版重点请实测 QQ VIP 歌曲补链播放和顶部搜索展开效果。

## 本版变化（相对上一预发布版）

- QQ VIP 补链：桌面沙箱补齐 `console.group` 和 `console.groupEnd`，允许首跳请求携带 `x-request-key` 请求头。
- LX 补链：分插件记录取链和下载阶段的脱敏失败信息，全部失败时提示插件名、阶段和错误类别。
- 顶部搜索：展开时统一模糊主页面和侧栏，搜索框与联想列表保持清晰。
```

## 4. 检查结果

| 命令 | 最终退出码 | 关键结果 |
|---|---:|---|
| npm test | 0 | Vite 构建成功，Node 测试文件 18 通过、0 失败，后续 33 次集成脚本调用全部通过，含搜索聚焦、联想、遮罩交互和双平台模拟 |
| npm run lint | 0 | ESLint 0 错误、20 警告 |
| cargo test --offline（src-tauri/source-plugins） | 0 | 网络规则、运行时、音源各 4 通过，合计 12 通过、0 失败、1 忽略（community 真实接口） |

Cargo 初始环境缺少默认工具链，切换到已有 stable 工具链及 ~/.cargo 缓存后，临时构建曾占满 /tmp，导致 Cargo 和 npm 集成中断。将本次 Cargo 产物移至仓库外的 ../pre5target 后重跑通过。以上均为最终完整命令结果。

新增 `src/source-plugins.test.mjs:89` 模拟取链字符串异常与下载 HTTP 403，核对错误结构、脱敏 IPC 参数、实际选档及日志拒绝后换源成功。另将 Rust 命令的写入段提取到临时程序，向临时目录追加两行并读取 JSONL，确认仅五个字段，目录指向普通文件时静默返回。

## 5. 未验证项

- 真机搜索观感未验证。Chromium 启动被沙箱拒绝，沙箱外截图申请未获批准。JSDOM 不渲染像素，层级和规则通过不能证明目标 WebView 一定采样成功。需在深浅主题分别确认主页面、侧栏同时模糊，输入框和结果清晰，收起恢复正常。
- QQ VIP 真机补链未复测。未使用真实账号或音源请求，长青下载失败的真实原因仍未知。需用原歌曲、原音质分别单开两个源及双开，核对起播、进度和失败时的本地记录。
- 未编译完整 Tauri 桌面应用，未验证真实 WebView 到应用数据目录的 IPC 写入。插件 crate 测试不覆盖主程序命令注册。

## 顺带发现

构建仍提示部分压缩后分块超过 500 kB，lint 警告数量与诊断报告一致。本轮未改动相关功能。
