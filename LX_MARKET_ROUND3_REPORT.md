# LX 市场第三轮验收 · 2026-12-23

星海已通过激活，Dialen 恢复 wy，Huibq 仍保留五源。**真实取链未验证（VM fake-ip，留待真机）。** 三份原件均未调用 `musicUrl`。

## 过滤与测试

`src/source-plugins.js:33–36` 的 `normalizeSources()` 仅第 34 行有改动。此前要求 actions 长度为 1 且首项为 `musicUrl`，现在用 `!item.actions.includes('musicUrl')` 跳过缺少该动作的源。仍要求数组，输出固定为 `actions: ['musicUrl']`，忽略 lyric、pic 等其他动作。

保留 kw、kg、tx、wy、mg、local 白名单、music 类型、名称和音质交集检查。无可用源仍抛出“LX 未声明可用音源”。摘要校验、安装确认、manifest 和全功能插件逻辑不变。

`src/source-plugins.test.mjs:48–58` 新增三例，既有用例未调整。

1. 接受 `["musicUrl","lyric","pic"]` 及 musicUrl 位于中间的声明，输出只含 musicUrl。
2. 唯一源只声明 lyric、pic 时抛错。
3. 唯一源 qs 即使声明 musicUrl 也被拒绝。

## 沙箱实测

通过 `registry()` 与 `inspect(bytes, entry)` 核对本地清单和原件。临时 Rust 测试使用实际元数据、方法 `lx` 和 `Value::Null` 调用 `source_plugins::run`，将各自的 inited 结果交给 `activate()` 和 `normalizeSources()`。逐份断言启用状态、五个源键及每源动作。星海握手返回的 qs 已被过滤。临时测试已移出仓库。

| 原件 | inited | 激活 | 保留源 | 每源保留音质 |
|---|---|---|---|---|
| 星海 xinghai.js | 成功 | 成功 | kw、kg、tx、wy、mg | 128k、320k、flac |
| dialen.js | 成功 | 成功 | kw、kg、tx、wy | 128k、320k、flac |
| dialen.js | 成功 | 成功 | mg | 128k、320k |
| huibq.js | 成功 | 成功 | kw、kg、tx、wy、mg | 128k、320k |

## 原件复核

`plugins/index.json` 前后摘要一致。用 `sha256sum` 重算 `plugins/lx/` 下三份原件，均与任务基准逐字一致。

| 文件 | SHA-256 |
|---|---|
| huibq.js | `a9adeb456690b523008038224091cee31977606302d79082eb06adb3c75c9146` |
| xinghai.js | `32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee` |
| dialen.js | `1898df1d8158da486392ee1954936a88e1d669521d437f0a4467e3f293255e62` |

## 回归检查

1. `npm test` 通过。Node 阶段 18 项通过，后续 33 条集成测试命令全部通过，0 失败。Vite 有 1 条压缩后分块超过 500 kB 的警告。
2. `npm run lint` 通过，0 错误、20 警告，与第二轮数量一致。
3. 在 `src-tauri/source-plugins` 使用 Rust 1.99.0 运行 `cargo test --offline`，12 项通过、0 失败、1 项忽略、0 警告。

本轮仅本地修改，未提交、未推送、未发版、未升版本号，仍为 1.8.0-pre.3。
