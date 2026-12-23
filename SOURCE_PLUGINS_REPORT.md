# Vesper 音源插件验证报告

应用版本仍为 1.8.0-pre.3。三个任务交付四个单文件插件。宿主为每次注册分配一个 plugin:<id>，酷狗和酷我拆开后可独立启停、筛选，歌单和曲目 ID 也无需再附带平台标识。正式源放在 plugins/sources/，与 examples/ 样例、lx/ 解析器并列。

## 能力矩阵

| 平台 | search | playlist | lyrics | playback-url |
| --- | --- | --- | --- | --- |
| 酷狗 | 已实现 | 已实现，精选及详情 | 已实现 | 受限，匿名 tracker |
| 酷我 | 已实现 | 已实现，推荐及详情 | 已实现 | 受限，匿名访问 |
| Jamendo | 已实现 | 已实现 | 无，返回空串 | 已实现 |
| 咪咕 | 已实现 | 受限，关键词与已知 ID | 无，返回空串 | 受限，仅 JSON 直链 |

能力按代码和模拟响应评定。所有列表只取首页。测试见 src-tauri/source-plugins/tests/sources.rs。沿用 runtime.rs 的 example_contract，在真实 QuickJS 中以原脚本握手，再替换 vesper.request 模拟响应。每次调用重新加载脚本，搜索 Blue 断言非空字符串 ID、歌名 Blue、歌手数组 [Test]、专辑 Jazz、时长 123000 毫秒。用歌单列表首项查详情并比较 Track，再把搜索 ID 交给歌词和取链，断言歌词及模拟地址 https://example.org/a.mp3。未下载音频。

## 酷狗音乐

- plugins/sources/kugou.js，id 为 kugou。移植 refs/meting/providers/kugou.js 匿名分支，脚本内保留 Meting 的 MIT 全文和版权声明。
- kugou 测试通过。握手、搜索、歌单两种调用、歌词、取链均通过。文件 hash 跨 VM 传递，模拟音质返回另一个 hash，纯 JS 的 tracker MD5 与 md5sum 独立计算值一致。Base64 中文 LRC 解码通过。
- 真实搜索、歌单、歌词及取链未验证（VM fake-ip 环境）。沿用上游 HTTP 接口，传输未加密。精选列表接口和旧版匿名 tracker 是否仍可用待确认，不支持登录态。

## 酷我音乐

- plugins/sources/kuwo.js，id 为 kuwo。移植 refs/meting/providers/kuwo.js，脚本内保留 Meting 的 MIT 全文和版权声明。
- kuwo 测试通过。握手、搜索、推荐列表与详情、歌词、取链均通过。rid 作为字符串跨调用，1.25 秒歌词转为 [00:01.25]。
- 真实搜索、歌单、歌词及取链未验证（VM fake-ip 环境）。推荐列表的嵌套字段需实测。宿主不允许 Cookie 和 csrf 头，若服务端要求这些字段，匿名请求会失败。

## Jamendo

- plugins/sources/jamendo.js，id 为 jamendo。依据 [官方曲目接口](https://developer.jamendo.com/v3.0/tracks) 和 [歌单曲目接口](https://developer.jamendo.com/v3.0/playlists/tracks) 自行实现，使用曲目 ID 重新查询 audio。
- 原文件 CONFIG.client_id 为空。到 jamendo.com 开发者门户申请个人 client_id，在本地副本顶部填写并重新导入。修改后摘要与市场原件不同，勿提交个人配置。
- jamendo 测试通过。空配置原件握手成功，搜索报错指向 CONFIG.client_id。内存中填入模拟值后，搜索、歌单两种调用、空歌词、取链均通过。
- 真实搜索、歌单及取链未验证（VM fake-ip 环境）。未验证个人额度和实际授权范围。无歌词，由应用兜底。

## 咪咕音乐

- plugins/sources/migu.js，id 为 migu。仅参考 refs/musicdl/migu.py 的接口行为，独立编写 JS。musicdl 使用 PolyForm Noncommercial 1.0.0，与 Meting 的 MIT 许可不同，未复制或逐行翻译其代码。
- migu 测试通过。握手、搜索、关键词合集及详情、已知歌单 ID 首页、空歌词和取链均通过。ID 序列化 contentId、copyrightId、resourceType、toneFlag，模拟回放检查含特殊字符的参数转义。
- 真实搜索、歌单及取链未验证（VM fake-ip 环境）。无远端歌单目录，已知 ID 需调用方提供。缺时长时返回 0。宿主仅提供文本或 JSON，不处理二进制响应、加密音频或专用客户端请求头，接口若依赖这些条件则无法取链。歌词交给应用兜底。

## 市场清单

plugins/index.json 保留 iTunes 和 LX 长青原条目，追加以下 type=source 条目。沿用原清单的 main 分支 raw 地址，尚未推送，远端安装未验证。宿主 registry 和 inspect 校验四份原始文件通过，另行比较 description 一致。.gitattributes 为新目录固定 LF，git check-attr 对四个文件均返回 lf。

| id | 文件 | SHA-256 |
| --- | --- | --- |
| kugou | plugins/sources/kugou.js | 158feffeb09371baf50696458155da701c5dc28732f61b398330b94a5d4725d9 |
| kuwo | plugins/sources/kuwo.js | c4af277df75b31d7d32f6056f9d6c7f5a634a7196e3ccdde665023233218f915 |
| jamendo | plugins/sources/jamendo.js | 1f3717a1650e232a8bdad7cb390c259b6f223b2b8b866b06e55452dbade0db2e |
| migu | plugins/sources/migu.js | bb635521a345d16eed789298f6e4e86832c78d64d2806c4aaa70feeb8a6dc7c5 |

## 回归结果

- `cargo test --offline --manifest-path src-tauri/source-plugins/Cargo.toml --test sources` 通过 4 项，失败 0 项。使用本机离线缓存。工具链未安装 rustfmt，未自动格式化测试文件。
- `npm test` 退出 0，构建和集成测试通过，包括最后的 Windows、macOS 设置页用例。
- `npm run lint` 退出 0，0 errors、20 warnings。项目脚本范围为 src，插件自身由上面的 QuickJS 测试覆盖。
