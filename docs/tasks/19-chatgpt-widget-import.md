# 任务 19：ChatGPT 导入接入交互组件与静态图示组件（保存 `.widget.json` + 封面图）

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 6 节）以及 `shared/src/widget.ts`。
本任务改这些文件：
- `server/src/import/chatgpt.ts`
- `server/src/routes/io.ts`
- `server/src/routes/chatgpt.test.ts`

不要改别的文件（不要改 `shared/`、`web/`）。

## 背景

目前 `server/src/import/chatgpt.ts` 的 `renderAnswerMarkdownWithImages` 在遇到块级视觉 DIL 节点（如 `<card>`、`<box>`、`<svg>` 等）时，只取网页截图 `![](media/<hash>.png)`，采集不到就退化成纯文字。
现在需要升级导入逻辑：把**可离线的交互组件与静态图示组件**（一档 37 + 二档 30 共 67 个 `OFFLINE_DIL_TAGS`）完整提取并保存为 `media/<widgetHash>.widget.json`（格式见 `DilWidgetPayload`），在 Markdown 中用 `![标题](media/<coverFile>#widget=<widgetHash>)` 引用，实现：
- 有网页截图时，顺手把截图存作封面图；
- 没有网页截图时（纯 JSON 导入），自动生成简洁的静态 SVG 封面图存到 `media/<coverHash>.svg`，不再退化成一团乱文字；
- 纯文字类组件（`list`、`list-item`、`blockquote`、`title`、`table`、`divider`、`text`）与选择题（`isChoiceBox` / 顶层 `radio-group` / `radio` / `button`）继续按原有规则转 Markdown；
- 含不可离线三档组件（`TIER3_FALLBACK_TAGS`，共 12 个）的块继续走原有截图/退化逻辑。

## 第一步：在 `server/src/import/chatgpt.ts` 中支持提取与保存 DIL widget

1. **扩展 `RenderWithImagesOptions`**：
   新增可选回调（保持对旧调用方兼容）：
   ```ts
   saveWidget?: (payload: DilWidgetPayload) => { hash: string; path: string; created: boolean };
   ```
   同时导出辅助函数 `widgetHash(payload: DilWidgetPayload): string`（对 `JSON.stringify(payload)` 取 sha256 前 16 位十六进制）与 `buildWidgetCoverSvg(title: string, kind: 'interactive' | 'static'): string`（生成简洁、合法的 UTF-8 SVG 占位封面，宽 640 高 160，包含圆角卡片框、标题文字和「可交互组件」或「图示组件」角标，做好 XML 转义）。

2. **保留块级节点的原始 DIL 源码**：
   - 在 `DilNode` 上新增可选字段 `rawSource?: string`（解析标签节点时，记录 `src.slice(tagStart, closeEnd)`，即该标签完整源码）。
   - 同时保留 `parseDilWithBodies` 返回的 `bodies: string[]`（每条 `{@body ...}` 去掉外层 `{@body` 与 `}` 后的 JS 语句）。

3. **判断一个块级视觉节点是否应转为 widget**：
   - 收集该节点子树内所有标签名（去重排序得 `tags`），以及节点源码 `rawSource`。
   - 若子树包含任何 `TIER3_FALLBACK_TAGS`（来自 `@bnki/shared`），不转 widget，继续走原有截图/退化逻辑。
   - 若节点根标签在 `OFFLINE_DIL_TAGS` 中（或根标签为 `svg` / `box` / `card` / `grid` / `row` / `column` 等可离线组件），且 `opts.saveWidget` 已提供：
     - 判断 `kind: 'interactive' | 'static'`：
       只要满足以下任意一条即为 `'interactive'`，否则为 `'static'`：
       1. `bodies` 非空且包含 `useState` 或 `DIL.`；
       2. `rawSource` 包含事件属性（如 `onClick=`、`onChange=`、`onInput=`、`onSubmit=`、`onToggle=`）；
       3. `tags` 中包含任意 `INTERACTIVE_DIL_TAGS`（来自 `@bnki/shared`）。
     - 提取简短 `title`：优先取节点内 `<title>` 文本或首个按钮/分组文本或纯文本前 24 字（清理空白和换行），兜底为 `kind === 'interactive' ? '交互演示' : '结构图示'`。
     - 构造 `DilWidgetPayload`（`version: 1`, `kind`, `title`, `bodies: kind === 'interactive' ? bodies : []`, `source: rawSource`, `tags`, `messageId`（若 options 里传了 `messageId`））。
     - 调用 `opts.saveWidget(payload)` 得到 `{ hash }`。
     - 封面图处理：
       - 先尝试 `takeImage('component')`（和原来一样消耗一张对应截图，确保 `visualNodes` 与 `componentImages` 计数和顺序不错位）；
       - 若有截图，用该截图路径 `coverPath`；
       - 若无截图，调用 `opts.saveMedia(Buffer.from(buildWidgetCoverSvg(title, kind), 'utf8'), 'image/svg+xml')` 生成占位封面图路径 `coverPath`（且此时不算 `fallback`，也不增加 `fallback` 计数！但 `componentImages++` 保持 `visualNodes === componentImages` 体检通过）。
     - 用 `formatWidgetSrc(coverPath, hash)`（来自 `@bnki/shared`）拼出路径，输出 `![${escapeAlt(title)}](${formatWidgetSrc(coverPath, hash)})`（其中 `escapeAlt` 去掉 `[` `]` `\n` 防止破坏 Markdown 图片语法）。

4. **兼容 `selectAssistantMessages`**：
   - 保持对现有 `conversation.mapping` 和 `conversation.messages` 格式的兼容；
   - 如果输入对象有 `assistant_messages` 数组（每项含 `{ id, text }`），也支持直接读取（方便直接导入离线抓取的对话 JSON）。

5. **不破坏任何已有测试**：
   - 当调用方未传 `saveWidget` 时，行为与改造前完全一致。
   - 体检报告 `CardReport` 的 `leftoverTags`、`brokenTables`、`missingText` 规则不变；对于已转成 widget 的块，不计入 `fallback`。

## 第二步：在 `server/src/routes/io.ts` 中接入 `saveWidget`

1. 在 `server/src/routes/io.ts` 的 `POST /api/import/chatgpt` 中新增 `saveChatgptWidget(ctx, payload)`：
   - 计算 `hash = widgetHash(payload)`，文件名 `${hash}.widget.json`，写入 `path.join(ctx.mediaDir, filename)`（已存在则不重复写，幂等）。
   - 在 `media` 表中记录 `INSERT OR IGNORE INTO media (hash, filename, mime, size, created_at) VALUES (?, ?, 'application/json', ?, ?)`（注意 `media` 表主键是 `hash`，如果和图片同表，用 `w:${hash}` 或先查 `server/src/db.ts` 确认 `media` 表结构再写，确保主键不冲突且不会破坏外键/清理逻辑）。
   - 返回 `{ hash, path: 'media/' + filename, created }`。
2. 在调用 `renderAnswerMarkdownWithImages` 时传入 `saveWidget` 与 `messageId: msg.id`。
3. 在返回 JSON 中顺带返回 `widgets` 计数（不影响原有 `cards, media, fallback, mismatch, issues, reports` 字段）。

## 第三步：在 `server/src/routes/chatgpt.test.ts` 中补充完整测试

新增测试用例：
1. **带网页截图的交互块导入**：消息含 `{@body const [committed,setCommitted]=DIL.useState(false)}` + `<card><svg>...</svg><button onClick={()=>setCommitted(true)}>git commit</button></card>` 且带 PNG 截图 → 断言：
   - 返回 `widgets >= 1`、`fallback === 0`；
   - 生成的卡片 Markdown 包含 `](media/<png>#widget=<hash>)`；
   - `ctx.mediaDir/<hash>.widget.json` 存在且可 `JSON.parse`，`kind === 'interactive'`、`bodies` 含 `useState`、`source` 以 `<card` 开头、`tags` 含 `card`/`button`/`svg`；
   - `GET /media/<hash>.widget.json` 返回 200 且内容一致。
2. **无网页截图的纯 JSON 导入（交互块 + 静态图示块）**：`images: []` → 断言：
   - 交互块和静态 `<box><svg>...</svg></box>` 块均生成 `.widget.json` 与 `.svg` 占位封面图；
   - `fallback === 0`，Markdown 含 `#widget=` 且无残留 DIL 标签。
3. **三档不可离线组件（如 `<chart>`）不转 widget**：含 `<chart .../>` 的块继续走截图/退化逻辑，不生成 `.widget.json`。
4. **重复导入幂等**：同一对话连续导入两次，卡片数不翻倍，`.widget.json` 哈希一致且复用。

## 最后一步：收尾检查

```sh
npx vitest run server/src/routes/chatgpt.test.ts
npx tsc -p server --noEmit 2>&1 | grep -E '^(server/src/import/chatgpt\.ts|server/src/routes/io\.ts|server/src/routes/chatgpt\.test\.ts)' || true
```

通过的标准：
- `server/src/routes/chatgpt.test.ts` 全部测试通过（含原有测试与新增测试，0 failed）。
- `tsc -p server --noEmit` 在本任务改动的 3 个文件上无任何报错输出（其他文件的报错不算本任务问题）。
- 全部通过后最后一行输出 `DONE`。
