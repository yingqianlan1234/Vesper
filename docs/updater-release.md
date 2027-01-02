# Vesper 客户端更新与自动发版指南

Vesper 使用 Tauri 2 的 `tauri-plugin-updater` 在 Windows 和 macOS 上检查、下载和安装更新。应用内更新包用 minisign 签名，安装前由客户端校验。macOS 从 1.5.0 及更早的版本升级到首个支持应用内更新的版本时，需要手动下载 DMG 覆盖安装一次。

---

## 一、首次初始化（只需执行一次）

### 1. 生成 minisign 签名密钥对
在本地仓库根目录执行：

```powershell
npx tauri signer generate -w "$HOME\.tauri\vesper.key"
```

命令行会提示输入（或留空）私钥密码，并输出两段关键信息：
- **公钥（Public Key）**：一串 Base64 文本（可安全公开，需写入项目配置）
- **私钥文件**：保存在 `~\.tauri\vesper.key`（**绝对不要提交到 Git 仓库！**）

### 2. 将公钥填入客户端配置
打开 `src-tauri/tauri.conf.json`，找到 `plugins.updater.pubkey`，填入刚才生成的公钥字符串：

```json
"plugins": {
  "updater": {
    "endpoints": [
      "https://github.com/yingqianlan1234/Vesper/releases/latest/download/latest.json"
    ],
    "pubkey": "这里粘贴你生成的公钥",
    "requireSignedVersion": true,
    "windows": {
      "installMode": "passive"
    }
  }
}
```

提交并推送这次配置改动到 `main`。

### 3. 配置 GitHub 仓库 Secrets
打开 GitHub 仓库：**Settings → Secrets and variables → Actions → New repository secret**，添加以下 Secrets：

1. `TAURI_SIGNING_PRIVATE_KEY`：粘贴 `~\.tauri\vesper.key` 文件的完整内容
2. `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：生成密钥时设置的密码（如果当时直接回车无密码，请创建一个空串或留空处理；建议设置强密码）

---

## 二、日常发版流程

1. 同步更新以下 3 处版本号（保持一致，例如 `1.2.0`）：
   - `package.json` → `"version": "1.2.0"`
   - `src-tauri/tauri.conf.json` → `"version": "1.2.0"`
   - `src-tauri/Cargo.toml` → `version = "1.2.0"`
2. 更新仓库根目录的 [`RELEASE_NOTES.md`](../RELEASE_NOTES.md)，填写本次实际更新内容。
3. 提交变更并打版本标签推送：
   ```powershell
   git commit -am "release: v1.2.0"
   git tag v1.2.0
   git push origin main --tags
   ```
4. GitHub Actions（`.github/workflows/release.yml`）会自动：
   - 运行 `npm run test` 与 `cargo test`
   - 校验 `RELEASE_NOTES.md`，将同一份内容写入 GitHub Release 正文与 `latest.json` 的 `notes` 字段
   - Windows 构建并签名 NSIS 安装包，生成 `latest.json` 和 `.sig`，并创建 GitHub Release 草稿
   - macOS 构建 Apple Silicon 和 Intel 通用 DMG，发布 DMG 校验和与签名更新包 `Vesper.app.tar.gz` 及其 `.sig`
   - 在同一份 `latest.json` 里为 `darwin-aarch64` 与 `darwin-x86_64` 添加同一个通用更新包，保留 Windows 条目
5. 等两个平台的任务完成后，在 GitHub Releases 核对草稿正文、安装包和签名，再公开发布。事后编辑网页上的说明不会同步更改 `latest.json`。

---

## 三、普通更新通报

从 Vesper 1.8.3 起，Windows 和 macOS 使用相同的提醒规则。开启启动自动检查后，客户端发现当前通道有新版本时，会在窗口可见时显示通报。补丁版和功能版都适用。

- 同一目标版本在本机只自动通报一次。重启、换下载源或切换到提供同一版本的通道都不会重复提醒。本地存储不可用时，只能在本次运行中去重。
- 选择“稍后再说”会保留设置角标。选择“跳过此版本”会在当前通道忽略该版本。用户仍可在设置中手动检查更新。
- 下载和重启安装分别由用户确认。

旧版 Windows 客户端仍会按版本号和更新日志标签决定是否弹窗。发布补丁版本时，如需提醒这些客户端，可在发布说明中单独写一行 `[feature]`。1.8.3 起，分类标签不再决定是否弹窗。

## 四、强制更新

只有已安装了本机制的客户端才能执行最低版本要求。1.8.5 及更早的客户端仍可跳过更新。发布说明中的 `[important]` 等标签不会触发强制更新。

### 发布前设置最低版本

编辑仓库根目录的 [updater-policy.json](../updater-policy.json)，和版本号一起提交。默认值 `null` 表示不限制版本。例如，发布 1.9.0 时要停用低于 1.9.0 的客户端，写入以下内容。

```json
{
  "minimumVersion": "1.9.0"
}
```

- 最低版本使用三段正式版号，不带 `v`，不能高于本次正式版。等于最低版本的用户可以继续使用。
- 后续普通发版保留原值。例如 1.9.1 仍填写 1.9.0，则 1.9.0 用户可以跳过 1.9.1，低于 1.9.0 的用户需要升级。
- 如需解除限制，在**更高版本的正式版**中将该值改为 `null`，完成签名并发布。客户端联网收到新策略后即可恢复使用。重复发布同一版本、修改网页说明或删除字段都不能撤销已缓存的要求。
- 预览版不发布策略。预览通道的客户端同样检查正式版策略，强制安装目标只选符合要求的正式版。

发版工作流使用现有更新密钥单独签名最低版本要求，并将 `updatePolicy` 写入 `latest.json`。公开草稿前，核对其中的 `version`、`minimumVersion`、`signature` 和两端安装包。客户端校验策略签名和目标版本，另行验证安装包签名及其绑定的版本号。

### 客户端行为

启动时即使关闭普通更新检查，仍会查询正式版的最低版本要求。首次收到有效要求后，低于最低版本的客户端会暂停播放并保存进度，只能更新、重试、换源或退出。下载和安装分别需要用户确认。

已缓存的有效要求在离线重启时仍生效。未收到有效要求时，断网不会锁定应用。此机制依赖客户端和本地缓存，无法保证从未联网、缓存被删除或客户端被修改的设备执行限制。
