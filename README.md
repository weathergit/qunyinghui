# 群英会

把人物蒸馏成可对话的角色，拉进群聊让他们自主接龙、辩论的 Android App。

> **在线 Demo**：https://weathergit.github.io/qunyinghui/ —— 无需安装 APK，直接在浏览器里体验人物接龙辩论、自定义角色和主题切换。Demo 使用预置脚本，不调用真实模型、不消耗 API 额度。

## 功能

- **人物库**：内置巴菲特、芒格、马化腾、孔子、庄子、孙宇晨、马斯克、乔布斯、任正非、张一鸣等角色，每人有基于公开发言风格蒸馏的提示词
- **自定义角色**：自己编写角色设定，搜索 / 入群 / 接龙 / 辩论全支持
- **发一句就自动接龙**：第一位回应你，第二位回应第一位，第三位回应第二位……A→B→C→A 持续运行，直到输入「停止」
- **持续辩论**：自动分配正反方，按「立论 → 交叉质询 → 自由辩论 → 深度追问」循环推进，停止时主持人总结
- **主题切换**：浅色（默认）/ 深色 / 跟随系统，状态栏同步
- **本地数据**：群聊与角色存本机，可导出 JSON 备份

## 技术

- `web/` — 前端源码（原生 HTML/CSS/JS，无构建步骤）：`index.html`、`styles.css`、`app.js`、`characters.js`、`server.js`（浏览器调试代理）
- `android/` — WebView 壳工程，Java 原生桥接 `NativeBridge.chat()` 用 HttpURLConnection 直连模型接口，绕开 WebView 跨域
- 当前为 **BYOK 模式**：API Key 由用户在设置里填写，零后端成本

## 构建

1. 安装 JDK 17 与 Android SDK（platform 34 + build-tools 34.0.0）
2. 在 `android/local.properties` 写入 `sdk.dir=/你的/Android/Sdk`（或设置 `ANDROID_HOME` 环境变量）
3. 执行：

   ```bash
   gradle -p android assembleDebug
   ```

4. APK 产物：`android/app/build/outputs/apk/debug/app-debug.apk`

浏览器调试：在 `web/` 目录运行 `node server.js`，访问 `http://localhost:8787`。

## 使用

安装 APK → 设置 → 填 DeepSeek API Key（Base URL 默认 `https://api.deepseek.com`，模型 `deepseek-flash`）→ 人物页拉人入群 → 进群说一句开场 → 人物自动接龙 → 输入「停止」结束。

发言间隔默认 2.5 秒，可在设置里调到 1–8 秒。**不喊停会一直调用 API、持续产生费用。**

## 版本

v1.4（versionCode 5）。安装包见 GitHub Releases。

## 说明

角色均为基于公开资料的角色化演绎，不代表本人观点，也不提供投资、医疗或法律建议。自定义角色的设定内容由创建者自行负责。

这是 Debug 包，未做正式签名与应用市场上架处理。
