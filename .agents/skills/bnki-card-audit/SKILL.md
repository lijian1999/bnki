---
name: bnki-card-audit
description: 比对 bnki 导入的一批卡片：逐卡对照「对话中截图封面」与「卡片查看器实时组件」，找出渲染/导入问题，产出带截图对比、卡片链接和完整受影响清单的临时问题报告（md）。当用户说「比对导入的卡片」「看看哪些有问题」「出一份问题报告」「按批次 1/2/3 那样展示」时使用。
---

# bnki 卡片导入体检

用户把一批卡片导入 bnki（ChatGPT 对话导入）后，要求逐卡比对对话效果、找出问题、出报告。本 skill 只做体检和报告，不做修复。

## 前置条件

- bnki 服务在 `http://localhost:18420`（launchd `dev.kris.bnki`；重启用 `launchctl kickstart -k gui/$(id -u)/dev.kris.bnki`）。
- browse 插件可用：`browse status` 显示 Relay running + Extension connected。relay 没起时后台跑 `browse serve`。
- `reports/` 已 gitignore，报告和截图放这里；`data/` 是真实用户数据，只读，绝不修改。
- 网页截图采集现在跑在 Chrome Side Panel 扩展里（`extension/content.js`），用户脚本 `scripts/chatgpt-to-bnki.user.js` 仍在。两者都会给截图带上页面背景色（`backgroundColor`），所以新导入的封面可能是不透明的；旧的透明封面仍然存在，合成对比图时按透明处理即可。
- 采集过滤仍会跳过含 `input[type=radio]` / `[role=radio]` 的组件（segmented-control 等），所以占位封面问题仍可能出现。
- 不改源码；体检只读。修复另派任务。

## 流程

### 1. 确定批次范围

问清楚要体检哪些卡片：整个卡片集（deck id）、某个目录，或一串卡片 id。deck 的卡片列表走 `GET /api/decks/<deckId>/items`；单卡走 `GET /api/items/<cardId>`。卡片 front Markdown 里的组件图片是 `![alt](media/<cover>#widget=<hash>)`。

增量导入（t22/t23）之后，批次范围可能只是「这次新导入的消息」：

- `POST /api/import/chatgpt` 支持 `messageIds`（只导入指定消息，用户消息也可以）和 `sectionId`（插到指定目录末尾），返回 `created / updated / skipped`。
- `GET /api/import/chatgpt/status?deckId=<id>&conversationId=<id>` 返回 `savedMessageIds`、`lastSectionId`、`lastSyncedAt`，用来判断哪些消息已经有卡。
- 用户消息导入成卡片时 front 是纯文本（不走 DIL），**没有组件、没有封面**；体检时这类卡只核对文字，不做组件对比。
- 导入映射存在 `display_cfg.chatgptImports[conversationId]`（旧字段 `chatgptImport` 仍保留）；同一卡片集里不同会话的记录互不覆盖。

### 2. 静态体检

```sh
npx tsx .agents/skills/bnki-card-audit/scripts/audit-widgets.mjs --deck <deckId> --out reports/<批次>
# 或 --cards id1,id2
```

脚本逐个编译 widget、在 jsdom 里渲染，输出 `reports/<批次>/audit-widgets.csv` 和 `.json`，并打印问题计数。它标出内容层面的问题（raw-title、placeholder-cover、literal-**、escape-tag、html-entity、inline-code、compile-error）。高度类问题（裁切 / 空白）需要真实布局，交给浏览器环节。

### 3. 浏览器逐卡截图 + 量高度

按 `references/browse-recipes.md` 的配方：

- 打开 `http://localhost:18420/card/<cardId>`（自动打开学习弹窗），截第 frameIndex 个 `.study .md .widget-host-block`（工具栏 + iframe）。
- 用 `frameLocator` 读 iframe 内部 `body.scrollHeight`，与 iframe 元素高度对比：`inner > outer + 2` 判裁切，`outer - inner > 40` 判空白。
- 占位封面直接打开 `http://localhost:18420/media/<hash>.svg` 截图（640×160）。
- 截图存 `reports/<批次>-assets/`，命名 `live-<cardId>.png`、`placeholder-<hash>.png`。

### 4. 合成对比图

每张卡一张对比图：左边「对话中（导入时截图）」= `data/media/<cover>.png`，右边「卡片查看器（实时组件）」= 实时截图。两栏缩放到 680px 宽，中间 24px，顶部 40px 标题区。

透明底封面**必须先 composite 到白底再缩放**（直接 RGBA→RGB 会把透明区域变黑，这是之前踩过的坑）。占位封面对比图左侧用占位 SVG 渲染图。

### 5. 写报告

按 `references/report-template.md` 写 `reports/<批次>-evidence.md`：

- 总览表：问题 / 影响面 / 修复点。
- 每个问题一节：现象、对话中正常的样子、原因、对比图。
- 同类问题有多张卡片时逐卡列出对比图 + 卡片链接 `http://localhost:18420/card/<cardId>`，不要只给代表。
- 完整受影响清单：卡片数、widget 数、每张卡的 widget hash / frameIndex / 源码写法。
- 误报单独说明。
- 复现步骤。

### 6. 修复后验证

修复完成后重新构建 `web/dist`、重启服务、重新截图，在报告里追加「修复后验证」小节，放修复后的截图和修复位置（文件 + 函数）。

## 问题分类与判定

| 标签 | 判定 | 修复层 |
|---|---|---|
| raw-title | widget.json `title` 或卡片 alt 含 `{...}` | 导入器 `cleanTitle` / `widgetTitle` |
| placeholder-cover | 封面是 `.svg` 且含 `width="640" height="160"` + 「可交互组件」 | 用户脚本采集过滤；导入器体检计数 |
| literal-** | 源码含 `**{expr}**`，或渲染文本里出现字面 `**` | 编译器合并跨表达式节点 |
| escape-tag | 源码含 `<escape>` | 编译器把内容原样当文本 |
| html-entity | 源码含 `&lt;` / `&gt;`，或渲染文本出现 `&lt;` | 编译器先解码实体 |
| inline-code | 源码文本含反引号行内代码 | 运行时 `mdInline` 外层加 `.dil-md` |
| clipped | iframe 内部 `scrollHeight` > iframe 高度 + 2 | 高度测量 / 初始高度 |
| blank-space | iframe 高度 - 内部 `scrollHeight` > 40 | 高度测量 / 初始高度 |
| compile-error | `compileDilTemplate` 抛错 | 编译器 / 组件支持表 |

## 并行与子代理

- 数据收集（CSV、widget.json、卡片 alt）和截图可以并行：一个子代理负责静态数据 + 占位 SVG 渲染，另一个负责逐卡实时截图；根代理负责合成对比图、写报告、验收。
- 子代理写范围分开（各自写 `reports/<批次>-assets/` 下不同文件），避免同文件冲突。
- 截图类子代理用 browse 时独占一个 group；根代理不要同时开 browse 标签页。
- 子代理完成后根代理必须核对：图片数量、卡片链接可访问（`GET /api/items/<id>`）、报告引用路径都存在。

## 约束

- 不修改 `data/`。
- 不启动新服务、不改端口；只重启已有的 launchd 服务。
- 注释和用户可见文字用简体中文。
- 报告是临时材料，`reports/` 不进版本库。
- 卡片链接统一用 `http://localhost:18420/card/<cardId>`。
- 改标题会改变 `widgetHash`，旧 `data/media/<hash>.widget.json` 会变成孤儿文件；重新导入后要检查孤儿文件（报告里提醒用户）。
