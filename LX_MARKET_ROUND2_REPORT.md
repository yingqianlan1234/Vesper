# LX 市场第二轮核查 · 2026-12-23

Vesper 1.8.0-pre.3 仅更新本地清单，未推送、未发版。三份原件均通过清单校验并发送 `inited`。Huibq 和 Dialen 可激活，**星海无法激活**。

**真实取链未验证（VM fake-ip，留待真机）。** 三份原件均未调用 `musicUrl`，未验证远端下载或播放。

## 宿主解析

- `src/source-plugins.js:11–16` 的 `manifest()` 区分 `/**` 与 `/*!`，沿用原标签提取方式。
- 第 17–26 行沿用默认 LX 类型，仅 LX 接受 `/*!` 和空主页。缺失主页返回空字符串。非空主页仍限 512 字符，名称、简介、作者、版本仍必填且各限 512 字符。全功能插件仍要求 `/**`、五项字段和有效 ID。LX ID 沿用摘要前 16 位加 `lx-` 前缀。
- 第 55–63 行的 `inspect()` 直接调用上述解析器，无需修改。大小限制、SHA-256、身份比对和安装确认均未变。检索宿主 JS、界面及 Rust 代码，未发现下游直接读取主页。确认框展示版本、作者和简介，主页缺失无需额外渲染。

## 沙箱握手与过滤

逐份读取本地原件，用 `registry()` 和 `inspect(bytes, entry)` 校验。临时 Rust 测试参照 `src-tauri/source-plugins/tests/runtime.rs`，以实际元数据、方法 `lx` 和空输入调用 `source_plugins::run`。将每份返回值交给 `activate()`，由 `normalizeSources()` 过滤。临时测试已移出仓库。

| 原件 | inited | 激活 | 保留源 | 保留音质 |
|---|---|---|---|---|
| huibq.js | 成功 | 成功 | kw | 128k、320k |
| huibq.js | 成功 | 成功 | kg | 128k、320k |
| huibq.js | 成功 | 成功 | tx | 128k、320k |
| huibq.js | 成功 | 成功 | wy | 128k、320k |
| huibq.js | 成功 | 成功 | mg | 128k、320k |
| xinghai.js | 成功 | 激活失败 | 无 | 无 |
| dialen.js | 成功 | 成功 | kw | 128k、320k、flac |
| dialen.js | 成功 | 成功 | kg | 128k、320k、flac |
| dialen.js | 成功 | 成功 | tx | 128k、320k、flac |
| dialen.js | 成功 | 成功 | mg | 128k、320k |

`src/source-plugins.js:29–38` 只接受白名单内且 actions 恰为 `["musicUrl"]` 的源。本轮未改此规则。

- 星海在 `plugins/lx/xinghai.js:611–612` 上报 kw、kg、tx、wy、mg、qs。qs 在白名单外，其余五项均声明 `["musicUrl","lyric","pic"]`，全部被过滤。激活报“LX 未声明可用音源”。按 `src/components/PluginSettings.jsx:48–50`，确认安装后会在保存前失败。
- Dialen 在 `plugins/lx/dialen.js:628–632` 为 wy 同时声明上述三项动作，因此无法用该插件补充网易云取链。其余四项通过。

## 原件复核

上架前用 `sha256sum` 核对，上架后按原始字节用 Python hashlib 复算，与基准、清单逐项一致。

| 路径 | 字节 | SHA-256 |
|---|---:|---|
| `plugins/lx/huibq.js` | 2727 | `a9adeb456690b523008038224091cee31977606302d79082eb06adb3c75c9146` |
| `plugins/lx/xinghai.js` | 25535 | `32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee` |
| `plugins/lx/dialen.js` | 37943 | `1898df1d8158da486392ee1954936a88e1d669521d437f0a4467e3f293255e62` |

## 本地新增条目全文

摘自 `plugins/index.json` 第 56 行起。

```json
[
  {
    "id": "lx-a9adeb456690b523",
    "name": "Huibq_lxmusic源",
    "version": "v1.2.0",
    "type": "lx",
    "author": "Huibq",
    "homepage": "",
    "description": "Github搜索“洛雪音乐音源”，禁止批量下载！",
    "sha256": "a9adeb456690b523008038224091cee31977606302d79082eb06adb3c75c9146",
    "url": "https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/lx/huibq.js"
  },
  {
    "id": "lx-32354bd9c539e15c",
    "name": "星海音乐源",
    "version": "v3.2.23",
    "type": "lx",
    "author": "万去了了 / 科学大魔王",
    "homepage": "https://zddyr.top/",
    "description": "GDAPI | 聚合 | ChKSz API | 全平台支持 24bit FLAC；QQ 音源部分时段不可用（会尽量维持）｜建议与反馈：https://yy.kxwa.top/survey.php?k=192ee708d4721bc9077f8f1738296c1b。qs 仅为兜底通道，会被宿主过滤，不作为独立音源。",
    "sha256": "32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee",
    "url": "https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/lx/xinghai.js"
  },
  {
    "id": "lx-1898df1d8158da48",
    "name": "Dialen音源",
    "version": "v1.0.14",
    "type": "lx",
    "author": "Dialen",
    "homepage": "",
    "description": "按平台实测优选的多线回退音源：每条播放链接交付前先验真（状态/类型/大小对时长），拒绝占位与试听片段",
    "sha256": "1898df1d8158da486392ee1954936a88e1d669521d437f0a4467e3f293255e62",
    "url": "https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/lx/dialen.js"
  }
]
```

## 回归验证

- `src/source-plugins.test.mjs:19–35` 新增三例，覆盖 LX 的 `/*!`、省略主页与超长主页、全功能插件拒绝 `/*!` 及逐项缺失名称、简介、作者、主页、版本或 ID。
- 在 `src-tauri/source-plugins` 用 Rust 1.99.0 运行 `cargo test --offline`，12 项通过，0 失败。既有真实社区接口联调 1 项忽略。
- `npm test` 通过。Node 测试阶段 18 项通过、0 失败，包含上述校验文件。后续集成测试通过至末项 macOS 设置页与歌单导入。构建提示部分分块超过 500 kB。
- `npm run lint` 通过，0 错误、20 警告，与上轮数量一致，未涉及本次修改文件。
