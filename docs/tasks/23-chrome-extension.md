# 任务 23：Chrome 扩展（Manifest V3 侧边栏 ChatGPT 全量/增量导入助手）

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 7 节）和已确认的交互原型 `prototype/chrome-extension-sidepanel.html`，以及现有截图逻辑参考 `scripts/chatgpt-to-bnki.user.js`。

本任务只在 `extension/` 目录下新建这些文件：
- `extension/manifest.json`
- `extension/background.js`
- `extension/content.js`
- `extension/lib.js`
- `extension/lib.test.mjs`
- `extension/sidepanel.html`
- `extension/sidepanel.css`
- `extension/sidepanel.js`

不要修改已预置的文件 `extension/vendor/modern-screenshot.js` 和 `extension/icons/icon-*.png`，也不要修改 `shared/`、`server/`、`web/`、`scripts/`、`package.json`。git 提交由编排者处理。

## 背景

在 `extension/` 实现一个零构建、可直接通过 Chrome「加载已解压的扩展程序」加载的 Manifest V3 扩展。点击浏览器右上角扩展图标打开 Chrome 原生侧边栏（Side Panel）：左侧保持 ChatGPT 真实页面，右侧侧边栏展示卡片集/目录两级选择器、原地新建目录、消息勾选列表（支持用户消息与 AI 回答均勾选、搜索、只选新增、全选、仅 AI、连选 / Shift+点击、隐藏已保存、点击定位左侧消息）以及按需截图并调用本地 bnki（`http://localhost:18420`）导入。

## 第一步：实现纯逻辑模块 `extension/lib.js` 与单元测试 `extension/lib.test.mjs`

`extension/lib.js` 为标准 ESM 模块（供 `sidepanel.js` 浏览器 `<script type="module">` 与 Node 测试共同导入，不依赖 DOM 或 `chrome.*`），导出以下纯函数：

1. `extractConversationMessages(conversation)`：
   - 从 ChatGPT `/backend-api/conversation/:id` 的原始 JSON 中提取主线消息数组：
     - 支持 `conversation.mapping`（从 `current_node` 沿 `parent` 回溯再反转为正序；若无有效 `current_node` 则回退按 `create_time` 排序）；
     - 支持 `conversation.messages`；
   - 跳过 `metadata.is_visually_hidden_from_conversation === true`、非 `user`/`assistant` 角色、非 `text` 类型及 `text.trim()` 为空的消息；
   - 每项返回：
     ```js
     {
       id: string,
       index: number,        // 从 1 开始递增
       role: 'user' | 'assistant',
       createTime: number | null, // 秒级时间戳（来自 message.create_time）
       timeLabel: string,    // 格式化为 HH:MM，缺省为空字符串
       text: string,         // 原始文本
       snippet: string,      // 去掉 DIL 标签与多余空白后的简洁预览（最多 160 字）
       hasWidget: boolean,   // AI 回答正文包含非纯文本 DIL 组件标签（如 <box|<card|<svg|<grid|<row|<column|<chart|mermaid）
       hasCode: boolean,     // 包含围栏代码块 ```
     }
     ```
2. `groupDecksByFolder(decks, folders, query)`：
   - 将卡片集按 `folderId` 对应的分类名分组（无分类归入 `'未分类'`），支持按卡片集标题或分类名大小写不敏感模糊搜索 `query`，返回 `Array<{ folderName: string, decks: Deck[] }>`。
3. `buildSectionList(items)`：
   - 从 `GET /api/decks/:id/items` 返回的扁平 `items` 数组中提取全部 `kind === 'section'` 条目，同时统计每个目录下直接归属及子目录内的卡片总数 `count`（遇到下一个 `level <= 当前目录.level` 的目录时结束），返回 `Array<{ id, level, title, count }>`。
4. `filterMessages(messages, { savedIds, query, hideSaved })`：
   - 过滤消息列表：`hideSaved` 为 true 时隐藏 `savedIds.has(m.id)` 的条目；`query` 非空时按 `m.text` 和 `m.snippet` 大小写不敏感匹配。
5. `selectRangeBetween(messages, idA, idB, currentSelectedIds)`：
   - 返回新的 `Set<string>`，在 `currentSelectedIds` 基础上把 `idA` 与 `idB`（含两端，顺序不限）之间所有消息的 `id` 加入集合。
6. `computeSelectionSummary(messages, selectedIds, savedIds)`：
   - 返回 `{ total, selectedCount, aiCount, userCount, newCount, existingCount, unsavedTotal }`。

在 `extension/lib.test.mjs` 中使用 Node 内置 `node:test` 与 `node:assert/strict`，为上述 6 个导出函数编写完整单元测试（覆盖分支回溯去重、隐藏消息过滤、DIL/代码块识别、未分类卡片集、嵌套 H1/H2/H3 目录计数、搜索+隐藏已保存、正反向区间连选、底部计数汇总）。

```sh
node --test extension/lib.test.mjs
```

应全部通过、退出码为 0。

## 第二步：实现 `extension/manifest.json` 与 `extension/background.js`

1. `extension/manifest.json`（Manifest V3）：
   - `manifest_version`: `3`
   - `name`: `"bnki 导入助手"`
   - `version`: `"1.0.0"`
   - `description`: `"在 ChatGPT 侧边栏全量或增量保存对话到 bnki，保留学习模式交互与图示组件"`
   - `permissions`: `["sidePanel", "activeTab", "storage"]`
   - `host_permissions`: `["https://chatgpt.com/*", "https://chat.openai.com/*", "http://localhost:18420/*", "http://127.0.0.1:18420/*", "<all_urls>"]`
   - `icons` 与 `action.default_icon` 指向 `icons/icon-16.png`、`icons/icon-48.png`、`icons/icon-128.png`
   - `action.default_title`: `"打开 bnki 导入侧边栏"`
   - `background`: `{ "service_worker": "background.js", "type": "module" }`
   - `side_panel`: `{ "default_path": "sidepanel.html" }`
   - `content_scripts`: 匹配 `["https://chatgpt.com/*", "https://chat.openai.com/*"]`，`js`: `["vendor/modern-screenshot.js", "content.js"]`，`run_at`: `"document_idle"`
2. `extension/background.js`：
   - 安装与启动时调用 `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`（包裹 try/catch 防异常）；
   - 监听 `chrome.runtime.onMessage`：
     - `type === 'FETCH_IMAGE_DATA_URL'`：用 `fetch(msg.url)` 拉取跨域图片字节并转 base64 `data:<mime>;base64,...` 返回 `{ ok: true, dataUrl }`（失败返回 `{ ok: false, error }`）；注意在 Service Worker 中不能用 `FileReader`，用 `arrayBuffer()` + 分块 `String.fromCharCode` + `btoa` 转换；
   - 监听 `chrome.tabs.onActivated` 与 `chrome.tabs.onUpdated`（`changeInfo.url` 或 `status === 'complete'`），向侧边栏广播 `{ type: 'ACTIVE_TAB_CHANGED', tabId, url }`（忽略接收端不存在时的报错）。

```sh
node --check extension/background.js && node -e "const m=JSON.parse(require('fs').readFileSync('extension/manifest.json','utf8')); if(m.manifest_version!==3 || !m.side_panel?.default_path) process.exit(1); console.log('manifest OK');"
```

应输出 `manifest OK`、退出码为 0。

## 第三步：实现 `extension/content.js`（会话拉取、定位消息、按需组件截图）

参考 `scripts/chatgpt-to-bnki.user.js` 中经过验证的选择器、伪元素实体化（`materializePseudo` / `resolveCounter`）、背景色回溯（`pageBackground`）及块级组件/WritingBlock/徽章/Mermaid 截图顺序规则，注意以下区别：

- **不要**在 ChatGPT 页面中插入右下角悬浮按钮（入口完全在 Chrome 侧边栏）。
- 使用 `globalThis.modernScreenshot.domToPng`（已由 `vendor/modern-screenshot.js` 挂出）。
- 跨域图片内联改通过 `chrome.runtime.sendMessage({ type: 'FETCH_IMAGE_DATA_URL', url })` 完成（取代 `GM_xmlhttpRequest`）。
- 监听 `chrome.runtime.onMessage`，处理 3 类消息（均需 `return true` 以支持异步 `sendResponse`）：
  1. `type === 'GET_CONVERSATION'`：
     - 从 `location.pathname` 匹配 `/\/c\/([0-9a-f-]+)/i` 取 `conversationId`（非会话页返回 `{ ok: false, code: 'NOT_CONVERSATION', error: '当前标签页不是 ChatGPT 会话页' }`）；
     - 请求 `/api/auth/session` 取 `accessToken`，再带 `Authorization: Bearer ${token}` 请求 `/backend-api/conversation/${conversationId}`；
     - 返回 `{ ok: true, conversationId, title: conv.title || document.title || 'ChatGPT 会话', url: location.href, conversation: conv }`。
  2. `type === 'SCROLL_TO_MESSAGE'`（参数 `{ messageId }`）：
     - 查找目标节点：优先 `[data-message-id="${CSS.escape(messageId)}"]`，其次 `[data-response-body="${CSS.escape(messageId)}"]`；
     - 找到则 `scrollIntoView({ behavior: 'smooth', block: 'center' })`，给元素加上 1.2 秒的蓝色高亮边框（`outline: 2px solid #3b82f6; outline-offset: 4px; border-radius: 10px;` 后还原），返回 `{ ok: true, found: true }`；找不到返回 `{ ok: true, found: false }`。
  3. `type === 'CAPTURE_FIGURES'`（参数 `{ messageIds }`）：
     - **按需采集**：只针对 `targetSet = new Set(messageIds)` 中的消息采集图示（跳过不在 `targetSet` 里的 `[data-response-body]`）；
     - 先直接检查当前 DOM 已挂载的 `[data-response-body]` 是否已经覆盖 `targetSet` 中全部消息：
       - 若已全部挂载（增量保存最新几条时的常见情况），直接截目标节点即可，**完全不撑高滚动容器**；
       - 若仍有未挂载的目标消息，再找到可见且最高的 `[class*="thread-scroll-container"]`，注入 `Reveal-` 强制可见样式并逐步撑高（每次 `+2000px` 间隔 `1000ms`），一旦目标消息全部挂载或连续 2 轮已挂载数不再增长就提前停止，截完在 `finally` 中严格恢复 `height`、`maxHeight`、`scrollTop` 并移除临时样式；
     - 单个 `[data-response-body]` 内部的块级组件（跳过 `text`/`title`/`list`/`table`/`blockquote`/`divider`/`math`/`badge`/`radio-group`/`radio`/`button` 及含 radio 的节点 + `writing-block-editor`）、行内徽章（`scale: 1`）、Mermaid（`mermaid-preview`）采集顺序与 `scripts/chatgpt-to-bnki.user.js` 保持一致；
     - 返回 `{ ok: true, images }`（`images` 项格式为 `{ messageId, domIndex, type, dataUrl }`）。

```sh
node --check extension/content.js
```

应无输出、退出码为 0。

## 第四步：实现侧边栏页面 `extension/sidepanel.html`、`extension/sidepanel.css`、`extension/sidepanel.js`

严格对照 `prototype/chrome-extension-sidepanel.html` 的右侧 `.sidepanel` 视觉风格、文案与交互实现（**不要**搬入原型顶部的演示切换条、模拟浏览器工具栏和左侧 ChatGPT 模拟区）：

1. **样式与主题（`extension/sidepanel.css`）**：
   - 复用原型的 CSS 变量（浅色与 `:root[data-theme="dark"]` 深色主题），铺满整个 Side Panel 视口（`width: 100%; height: 100vh;`），自适应侧边栏被用户拖拽调宽后的各种宽度（300px–720px）。
   - 支持浅色/深色切换（默认跟随系统 `prefers-color-scheme`，顶部提供小切换图标并记进 `chrome.storage.local`）。
2. **状态视图与连接检测**：
   - 本地 bnki 地址常量 `const BNKI_BASE = 'http://localhost:18420'`；
   - 连不上 bnki 时显示离线提示卡与「重试连接」按钮；
   - 当前标签页不是 ChatGPT 会话页（或未打开 `chatgpt.com` / `chat.openai.com`）时，显示清晰的引导空状态（如「请切换到 ChatGPT 会话标签页」）与刷新按钮；
   - 监听 `ACTIVE_TAB_CHANGED` 自动刷新当前会话。
3. **目标位置两级选择（卡片集 → 目录 + 原地新建目录）**：
   - 启动/刷新时并行请求 `GET /api/folders` 和 `GET /api/decks?view=all&sort=updated`；
   - 记住每个 `conversationId` 上次选过的 `deckId`（存 `chrome.storage.local`），若无记录则记住全局上次选过的 `deckId`；
   - 选定卡片集后并行请求：
     - `GET /api/decks/:deckId/items` → 用 `buildSectionList` 渲染 `H1–H5` 层级目录下拉（顶部第一项固定为「卡片集末尾（不放入目录）」）；
     - `GET /api/import/chatgpt/status?deckId=...&conversationId=...` → 获取 `savedMessageIds`、`lastSectionId`、`lastSyncedAt`；若 `lastSectionId` 有效则自动预选该目录；
   - 目录选择器底部提供「＋ 在「卡片集名」中新建目录…」内联表单（选层级 `H1 / H2 / H3` + 填目录名），点击「创建并选中」调用 `POST /api/items`（`{ deckId, kind: 'section', level, title }`），成功后自动刷新目录列表并选中新建目录。
4. **消息清单与交互（对照原型逐条还原）**：
   - 首次打开一个尚未导入过的会话：默认全选全部消息；
   - 增量场景（`savedMessageIds.length > 0`）：自动标出「已保存」与「新增」（并在首个新增条目上方显示「新增消息（未保存）」分割线），若存在新增消息则**默认自动勾选所有新增消息**；
   - 搜索框实时过滤（带清空按钮）；
   - 快捷按钮行：`只选新增 (N)`（有已保存项时显示）、`全选 / 取消全选`、`仅 AI`、`连选`（开启后顶部出现橙色连选提示条，点首条再点尾条自动选中区间，同时原生支持 `Shift + 点击` 区间连选）、`隐藏已保存` 复选框；
   - 用户消息和 ChatGPT 消息均带复选框、序号、角色、时间、2 行摘要及 `🧩 图示组件` / `</> 代码块` 小标签；
   - 点击复选框只切换勾选；点击消息主体文字区域时，向当前标签页发送 `SCROLL_TO_MESSAGE` 滚动定位左侧 ChatGPT 消息并切换勾选。
5. **保存流程（全量 / 增量）**：
   - 底部左侧显示已选数量及细分统计（AI 数、用户数、新增数、已存在数）；按钮文案随场景显示 `全量保存 (N)` / `增量保存 (N)` / `保存选中 (N)`；
   - 点击保存后：
     1. 展示进度条 `1/3 正在对已选的 N 条消息采集组件…`，仅对选中的 **AI 回答 `messageId`** 发送 `CAPTURE_FIGURES` 给 `content.js`（若选中项全是用户消息则跳过截图）；
     2. 展示进度条 `2/3 正在写入「卡片集 / 目录」…`，调用 `POST /api/import/chatgpt`（传 `{ deckId, source: 'json', conversation, images, messageIds, sectionId }`）；
     3. 成功后显示绿色结果横幅（展示新增数、更新数、跳过数、组件数，若有体检异常给出温和提示），附带「打开卡片集 ↗」按钮（调用 `chrome.tabs.create({ url: `${BNKI_BASE}/deck/${deckId}` })`），并重新拉取同步状态与目录计数，清空已选集合。
   - 若发送 `CAPTURE_FIGURES` 失败（如页面未刷新未注入脚本），提示用户刷新 ChatGPT 页面或降级继续纯 JSON 保存，避免静默卡死。

```sh
node --check extension/sidepanel.js && node --test extension/lib.test.mjs
```

应全部通过、退出码为 0。

## 最后一步：收尾检查

```sh
node --test extension/lib.test.mjs
node --check extension/background.js && node --check extension/content.js && node --check extension/sidepanel.js && node --check extension/lib.js
node -e "const fs=require('fs'), m=JSON.parse(fs.readFileSync('extension/manifest.json','utf8')); for (const p of [m.background.service_worker, m.side_panel.default_path, ...m.content_scripts[0].js, ...Object.values(m.icons)]) { if (!fs.existsSync('extension/' + p)) throw new Error('missing ' + p); } console.log('all manifest paths OK');"
```

通过的标准：
- `node --test extension/lib.test.mjs` 全部通过；
- 所有 JS 文件 `node --check` 无语法错误；
- `manifest.json` 引用的所有脚本、页面、图标文件均存在，输出 `all manifest paths OK`；
- 未改动 `extension/` 允许列表之外的文件，也未修改预置的 `extension/vendor/modern-screenshot.js` 与 `extension/icons/*`。

全部通过后最后一行输出 `DONE`。
