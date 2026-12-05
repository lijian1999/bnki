# 交接：ChatGPT 增量导入与 Chrome 原生侧边栏扩展（已完成）

## 完工报告

- **目标逐条核对**：
  1. **交互原型与设计文档**：已完成，制作 `prototype/chrome-extension-sidepanel.html`（含原生拖拽调宽模拟、全量/增量/离线三场景、卡片集 → 目录两级选择与原地新建目录）并经用户确认，同步更新 `docs/design.md`（§2.3、§8.1、§12.1）与 `docs/contracts.md`（§1、§3.8、§7）。
  2. **服务端全量/增量导入与目录插入（`t22-chatgpt-incremental-api`）**：已完成，`server/src/import/chatgpt.ts`、`server/src/routes/io.ts`、`server/src/routes/chatgpt.test.ts`：
     - 新增 `GET /api/import/chatgpt/status?deckId=&conversationId=`，自动过滤已软删除卡片与目录，兼容旧 `displayCfg.chatgptImport`；
     - 扩展 `POST /api/import/chatgpt`，支持 `messageIds`（同时支持用户消息与 AI 回答）、`sectionId`（插到指定目录块末尾，含嵌套子目录边界与小数 position 均匀切分）、多会话映射 `displayCfg.chatgptImports` 与 `created / updated / skipped` 统计，向后兼容旧油猴脚本。
  3. **Chrome Manifest V3 侧边栏扩展（`t23-chrome-extension`）**：已完成，`extension/` 零构建可直接加载：
     - `manifest.json` + `background.js`：点击扩展图标打开 Chrome 原生 Side Panel（支持原生左边缘拖拽调宽），代理跨域图片转 data URL，监听活动标签页切换；
     - `content.js` + `vendor/modern-screenshot.js`：拉取会话 JSON、滚动定位并闪烁高亮消息、**按需仅对选中 AI 消息采集组件/徽章/Mermaid 截图**（已挂载时零撑高快速截取）；
     - `sidepanel.{html,css,js}` + `lib.js` + `lib.test.mjs`：对照确认原型实现连接检测、浅色/深色切换、卡片集/目录两级搜索选择、原地新建目录、自动标出「已保存 / 新增」、搜索、只选新增、全选、仅 AI、连选（含 Shift+点击）、隐藏已保存及保存进度/结果反馈。
  4. **验收与修复**：
     - 全仓测试 `npm test`（44 files / 444 tests 全通过）、`npm run typecheck`（0 报错）、`npm run build`（成功）、`node --test extension/lib.test.mjs`（13/13 通过）、`extension/*.js` 语法检查与 `manifest.json` 路径检查全部通过。
     - 验收代码通读并顺手修复 4 处真实运行边界：`io.ts` 显式传 `sectionId: null` 更新 `lastSectionId` 与跳过卡保留原 `frontHash`、`sidepanel.js` 新建目录内联表单防冒泡关闭及同会话不冲勾选、`background.js` 仅广播活动标签页更新、`content.js` 快速截图路径补 `Reveal-` 可见样式。

- **分工说明**：
  - **派给本地模型（`pi`，`mlx-serve-local` / `ddalcu--DeepSeek-V4.1-Flash-1017-MLX-Serve-iQ-MLX-3.0bpw`，`low`）**：
    - `t22-chatgpt-incremental-api`：`DONE`（17 轮 / 6.4 分）
    - `t23-chrome-extension`：`DONE`（29 轮 / 11.0 分）
  - **编排者直接处理（按 `orchestrate-local-pi` 第 1、7 节）**：
    - 制作交互原型、更新 `docs/design.md` 与 `docs/contracts.md`、预提取 `extension/vendor/modern-screenshot.js` 与生成 `extension/icons/icon-*.png`；
    - 验收通读并修复上述 4 处确定小 bug、运行全量回归测试与构建。

## 当前代码状态与使用方式
- 全仓测试、类型检查、前端构建、扩展单测全部通过；未修改 `data/`，无残留后台进程。
- **在 Chrome 中启用新插件**：
  1. 重启本地 bnki 服务（使最新 `server` 增量接口生效）；
  2. 打开 Chrome 访问 `chrome://extensions/` → 打开右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `/Users/kris/projects/bnki/extension`；
  3. 建议在油猴里停用旧的「ChatGPT → bnki」脚本（避免页面右下角再出现悬浮按钮）；
  4. 打开任意 ChatGPT 对话页，点击 Chrome 右上角 `bnki 导入助手` 图标即可展开侧边栏（拖动左边缘可自由调宽）。
