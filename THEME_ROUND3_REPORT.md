# Vesper 第三轮主题调整

## 底栏上方的雾气

目标是 App.jsx:1209–1215 环境层内的 `.nr-ambient-orbs > .nr-orb.is-tide`。FloatingDock 的 .nr-dock-shell 和雾带共用 --nr-dock-bottom。按 night-radio.css:90–91、174–188、2702–2720 的默认尺寸，700px 高窗口里，底栏上沿在 y=616，雾带从 y=515 延伸到 683，中心约 y=606（未计上下浮动）。因此雾心在上沿附近，雾向上露出。另两层 warm、cool 是大范围底光。RadioStage.jsx:411 的 .nr-stage-halo 则跟随封面居中、原地呼吸。

原实现是 CSS 径向渐变，非 Canvas。颜色已取各主题 --nr-horizon-lead，浅色中心强度 37%，深色 56%。形态共用 49% × 48% 椭圆，单程均为 6.8 秒。黑曜和暖炭原本整层隐藏。

## 八套表现

以下是 PostCSS 解析出的雾心色、横纵半径、中心混色比例和单程时长。边缘沿用各自的地平线色，43% 色标处的混色比例为中心的 48%。描述为设计意图。

|主题|雾心|半径|比例|单程|表现及其他变化|
|---|---|---|---|---|---|
|深空黑曜|#78E7FB|47% × 19%|16%|8s|冰青窄光带，衬黑底冷光边|
|暖炭玄岩|#D99A65|49% × 27%|15%|14s|低亮琥珀余温，沿纸纹慢移|
|深夜雨窗|#91C8EC|44% × 48%|44%|9s|宽厚灰蓝水汽，边缘融入雨蓝|
|白昼冷晶|#A4E6FF|39% × 25%|34%|6s|短薄冰蓝反光，移动最快|
|星夜蓝调|#829EFF|36% × 47%|53%|7s|蓝心紫缘，较集中的星雾|
|樱雾初晴|#F9A5BA|40% × 41%|33%|10s|浅樱粉柔雾向玫粉散开|
|梅绒暮幕|#BD365E|32% × 48%|51%|12s|酒红雾心收窄，衬竖向帷幕|
|青瓷汀影|#77BDAF|49% × 36%|33%|11s|宽缓青绿水雾，卡片上沿加一道釉光，投影稍柔|

night-radio.css:6284 仅为黑曜和暖炭放开雾带，网格和两团底光继续隐藏。两套相比此前多运行一条动画。其余主题没有新增动画。共用原 nr-tide-flow（5782 行），横移 ±23vw，只动画 transform，未增加模糊、DOM 或逐帧脚本。保留暂停、强度及关闭环境光规则。

## 青瓷改前与改后

以下直接比较动手前工作区副本与当前 src/styles/tokens.css 的青瓷段。除雾带外仅换一行共享卡片阴影，原色板、封面和播放岛阴影不变。

```diff
@@ -34,2 +34,6 @@
   --nr-horizon-lead: #4F9C8E;
+  --nr-tide-core: #77BDAF;
+  --nr-tide-radius: 49% 36%;
+  --nr-tide-strength: 33%;
+  --nr-tide-duration: 11s;
   --nr-horizon-cool: rgba(114, 170, 161, 0.22);
@@ -65,3 +69,3 @@
   --shadow-cover: 0 22px 44px -14px rgba(15, 51, 55, 0.22), 0 0 0 1px rgba(15, 51, 55, 0.08);
-  --shadow-card: 0 6px 14px -6px #0c4c482e, inset 0 0 0 1px #ffffffaa;
+  --shadow-card: 0 7px 16px -7px #0c4c482e, inset 0 1px 0 #ffffffcc, inset 0 0 0 1px #ffffff88;
 
```

## 检查证据

复跑 src/theme-prefs.test.mjs，在内存中沿用原 contrast 函数和断言记录每套 5 种文字 × 5 种实底及强调按钮一组。6 项通过，208/208 ≥ 4.5∶1。下列为主题、组数、最低比值。

```text
obsidian 26 8.648
warm 26 7.620
night-radio 26 8.856
crystal 26 6.167
starlight-blue 26 7.219
sakura-mist 26 5.227
plum-velvet 26 7.678
celadon 26 5.809
```

- npm run lint 退出 0，原文为 20 problems (0 errors, 20 warnings)。范围为 eslint src。两份 CSS 经 PostCSS 解析，git diff --check 限这两份样式无输出。
- 修改前后 sha256sum -c 对 src-tauri/src/netease_listening.rs、src/hooks/useNeteaseListeningReport.js、src/listening.js、src/hooks/usePlayback.js 和 package.json 均返回 OK。版本 1.8.0-pre.2，HEAD 保持 34ab0abc7256d9acbcfd8edd47b1eb4d7f0904ff，未推送或发版。
- npm test 退出 0，首段 tests 18、pass 18、fail 0，后续集成脚本全部通过，含 Windows 和 macOS 模拟主题切换。

## 未验证部分

沙箱内 Chromium 启动报 Operation not permitted，沙箱外截图审批请求失败。没有浏览器或真机渲染截图。上述位置为 CSS 推算，未实测动态叠色后的文字与图形对比度、不同窗口下的遮挡、合成层和帧率。肉眼观感待用户装包实测，尤其是黑曜和暖炭新增雾带的亮度。
