# LX 市场核查 · 2026-12-23

本地清单新增 1 项，保留原有 iTunes 试听。长青通过安装校验与初始化，其余三份原件在头部校验时被拒绝，未进入沙箱。未发布。

## 原件与安装结果

对协调者提供的本地原件执行 `wc -c` 和 `sha256sum`。四份长度均与交接值一致。下列摘要按原始字节计算，未另行下载上游文件。

| 上游 | 本地路径 | 字节 | SHA-256 | 写入 plugins/index.json | musicUrl |
|---|---|---:|---|---|---|
| [Huibq](https://raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js) | `plugins/lx/huibq.js` | 2727 | `a9adeb456690b523008038224091cee31977606302d79082eb06adb3c75c9146` | 否 | 未验证，留待真机 |
| [长青](https://raw.githubusercontent.com/pdone/lx-music-source/main/changqing/latest.js) | `plugins/lx/changqing.js` | 27645 | `6a942987c1e111a113376fbf8ff9fb677c487058f16ce792779c72f69c4ed6de` | 是 | 未验证，留待真机 |
| [星海](https://raw.githubusercontent.com/pdone/lx-music-source/main/xinghai/latest.js) | `plugins/lx/xinghai.js` | 25535 | `32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee` | 否 | 未验证，留待真机 |
| [Dialen](https://raw.githubusercontent.com/dialen2/lx-music-source/main/lx-source.js) | `plugins/lx/dialen.js` | 37943 | `1898df1d8158da486392ee1954936a88e1d669521d437f0a4467e3f293255e62` | 否 | 未验证，留待真机 |

## 头部与兼容性判断

逐份调用 `src/source-plugins.js:11–23` 的 manifest() 和 :52–60 的 inspect()，结果一致。第 12 行仅识别以 `/**` 起始的头部（允许前导空白）。第 9、17 行要求 name、description、author、homepage、version 均非空且各不超过 512 个字符。遇到 `/*!` 时五项均未被解析，报“脚本头无效，请检查名称、简介、作者、主页和版本”。以下字段缺失情况按原件首段注释另行核对。

- **Huibq_lxmusic源 v1.2.0**（Huibq）拒绝。开头为 `/*!`，还缺 @homepage。保留原件需宿主兼容该开头，并允许 LX 省略主页。维持现有规则则需上游换成 `/**` 并补真实主页。
- **长青SVIP音源 1.3.0**（SVIP）通过。`/**` 头部五项齐全，主页“微信公众号: 元力菌”符合非空文本规则。未声明 type，按 LX 生成摘要前 16 位对应的 ID。
- **星海音乐源 v3.2.23**（万去了了 / 科学大魔王）拒绝。五项齐全，主页为 https://zddyr.top/ 。仅开头 `/*!` 不匹配。宿主兼容该开头或上游改用 `/**` 即可通过头部检查。后续上架时简介须注明 qs 是兜底通道，会被宿主过滤，不作为独立音源。
- **Dialen音源 v1.0.14**（Dialen）拒绝。开头为 `/*!` 且缺 @homepage。保留原件需宿主兼容该开头并将 LX 主页改为可选。若宿主不变，上游需换成 `/**` 并补真实主页。

以上放行建议仅涉及头部，未改脚本或宿主。VM 使用 fake-ip，四份均未发起真实取链，无法据此判断播放可用性。

## 长青清单与握手

```json
{
  "id": "lx-6a942987c1e111a1",
  "name": "长青SVIP音源",
  "version": "1.3.0",
  "type": "lx",
  "description": "音源更新，关注微信公众号: 元力菌",
  "sha256": "6a942987c1e111a113376fbf8ff9fb677c487058f16ce792779c72f69c4ed6de",
  "url": "https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/lx/changqing.js"
}
```

重新读取清单，registry() 和 inspect(bytes, entry) 均通过。参照 tests/runtime.rs 调用 source_plugins::run，以 lx 方法、实际元数据和空输入加载原件。脚本检查更新时 DNS 解析失败，随后仍成功发送 inited。将返回值传入 activate()，经 normalizeSources() 保留 **kw、kg、tx、wy、mg**，均仅声明 musicUrl，音质均为 128k、320k、flac。未声明 local。

## 回归

- `cargo test --offline --manifest-path src-tauri/source-plugins/Cargo.toml -- --nocapture` 使用本地 Rust 1.99.0，9 项通过，0 失败，既有真实社区接口测试 1 项忽略。已清理临时 tests/market_probe.rs。
- `npm test` 全部通过，末项为 macOS 设置页集成测试。
- `npm run lint` 通过，0 errors、20 warnings，与上轮记录一致。
