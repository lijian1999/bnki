# bnki 接口约定

所有任务共用。名字（路径、字段、函数名）必须一字不差。数据类型的定义在 `shared/src/types.ts`，常量和默认设置在 `shared/src/constants.ts`，复习调度在 `shared/src/scheduler.ts`（已实现、已测试，直接用，不要改）。

## 1. 目录

| 路径 | 内容 |
|---|---|
| `shared/src/` | 前后端共用：`types.ts`、`constants.ts`、`scheduler.ts`、`markdown/`、`importText.ts`。包名 `@bnki/shared`，入口 `shared/src/index.ts` |
| `server/src/` | Fastify + SQLite。`db.ts` 建表，`mappers.ts` 行映射，`settings.ts` 设置读写，`app.ts` 应用工厂，`routes/*.ts` 各组路由 |
| `web/src/` | React 前端。`store.ts` 全局弹窗状态，`api.ts` 请求函数，`queries.ts` 查询钩子，`ui/` 通用组件，`pages/` 页面，`editor/` 编辑器，`study/` 学习，`dialogs/` 对话框 |
| `extension/` | Chrome 扩展（Manifest V3，计划中）：侧边栏全量/增量导入 ChatGPT 会话（见 §7） |
| `prototype/` | HTML 原型（只读）。界面结构、类名、文案以它为准 |

导入共享代码：`import { ... } from '@bnki/shared'`；markdown 模块：`import { ... } from '@bnki/shared/markdown/index'`。

## 2. 服务端约定

- 路由模块：`server/src/routes/<名>.ts` 默认导出 `async function register(app: FastifyInstance, ctx: Ctx)`。`Ctx` 见 `server/src/app.ts`。**每次请求都从 `ctx.db` 取数据库连接**（恢复备份会替换它），当前时间用 `ctx.now()`。
- 错误：抛 `server/src/util.ts` 里的 `notFound()` / `badRequest(msg)`，统一返回 `{ error: 'not_found' | 'bad_request', message }`，状态码 404 / 400。
- ID 用 `newId()`（`server/src/util.ts`）。
- 行映射用 `server/src/mappers.ts`：`rowToFolder`、`rowToDeck`、`rowToItem`（卡片带 `state`）、`rowToState`、`saveState`；查卡片时用 `SELECT ${ITEM_COLUMNS} FROM items i LEFT JOIN card_states s ON s.card_id = i.id`。
- 设置用 `server/src/settings.ts` 的 `getSettings(db, ctx.dataDir)`、`putSettings(db, patch, ctx.dataDir)`。
- 学习设置：`resolveStudyCfg(deck.studyCfg, settings)`；调度参数：`schedCfgFor(settings, resolved)`（都在 `@bnki/shared`）。
- 测试：`server/src/routes/<名>.test.ts`，用 `buildApp({ dataDir: <临时目录>, memory: true, now: () => 固定时间 })` 加 `app.inject(...)`。
- 学习日的 key：`'YYYY-MM-DD'`，由 `dayStart(ts, settings.dayHour)` 对应的本地日期得到。

## 3. HTTP API（JSON）

请求、响应都是 JSON（媒体上传、导出除外）。下文 `→` 后是成功时的响应体。

### 3.1 分类

| 方法 路径 | 请求 | 响应 / 行为 |
|---|---|---|
| `GET /api/folders` | | `Folder[]`，按 `position` 升序 |
| `POST /api/folders` | `{ name }` | `Folder`，`position` = 当前最大 + 1 |
| `PATCH /api/folders/:id` | `{ name?, position? }` | `Folder` |
| `DELETE /api/folders/:id` | | `{ ok: true }`。分类里的卡片集全部进回收站（`deleted_at = now`，`folder_id = null`），再删分类 |

### 3.2 卡片集

| 方法 路径 | 请求 | 响应 / 行为 |
|---|---|---|
| `GET /api/decks?view=&folder=&sort=&q=` | `view`: `all`（默认）\| `recent` \| `trash`；`folder`: 分类 id；`sort`: `DeckSort`，默认 `updated`；`q`: 标题包含（不区分大小写） | `DeckSummary[]`，规则见 3.2.1 |
| `GET /api/decks/:id` | | `DeckSummary`（回收站里的也能取） |
| `POST /api/decks` | `{ title?, folderId? }` | `DeckSummary`，`title` 默认 `无标题卡片集` |
| `PATCH /api/decks/:id` | `{ title?, description?, folderId?, cover?, pinned?: boolean, studyCfg?, displayCfg? }` | `DeckSummary`。`studyCfg`、`displayCfg` 整体替换。改 `title`、`description`、`cover` 时刷新 `updatedAt`。`pinned: true` 设 `pinnedAt = now`，`false` 设 null |
| `POST /api/decks/:id/open` | | `{ ok: true }`，`opened_at = now` |
| `POST /api/decks/:id/forget-recent` | | `{ ok: true }`，`opened_at = null`（“从最近列表中删除”） |
| `DELETE /api/decks/:id` | | `{ ok: true }`，进回收站 |
| `POST /api/decks/:id/restore` | | `DeckSummary`，`deleted_at = null`；原分类已不存在时 `folderId = null` |
| `DELETE /api/decks/:id/purge` | | `{ ok: true }`，物理删除卡片集、它的 items、card_states；`review_logs`、`edit_logs` 保留 |
| `DELETE /api/trash` | | `{ ok: true }`，清空回收站（逐个 purge） |
| `POST /api/decks/:id/duplicate` | | `DeckSummary`。新卡片集标题 `<原标题> 副本`，同分类，复制全部未删除 items（新 id，顺序不变），不复制学习进度 |
| `POST /api/decks/:id/reset-progress` | | `{ ok: true }`。删除该集所有卡片的 card_states，每张有状态的卡写一条 `review_logs`（`kind = 'reset'`） |

#### 3.2.1 列表规则

- `all`：未删除；有 `folder` 时只取该分类。先按置顶（`pinnedAt` 非空的在前，`pinnedAt` 大的在前），再按 `sort`：
  - `name`：标题升序（`localeCompare(b, 'zh-CN')`）
  - `updated` / `created` / `studied`：对应时间降序，空值在最后
  - `next_due`：`counts.nextDue` 升序，空值在最后
  - `card_count` / `fresh_count`：`counts.total` / `counts.fresh` 降序
- `recent`：未删除且 `openedAt` 非空，按 `openedAt` 降序，最多 50 个，不考虑置顶和 `sort`。
- `trash`：已删除，按 `deletedAt` 降序。
- `counts`（`DeckCounts`）：只算未删除的卡片。`fresh` = `isNew(state)`；`due` = `isDue(state, schedCfg, now)`，`schedCfg` 用该卡片集自己的复习模式（`schedCfgFor(settings, resolveStudyCfg(deck.studyCfg, settings))`）；`learned = total - fresh`；`pct = total ? Math.round(learned / total * 100) : 0`；`nextDue` = 未掌握且 `state > 0` 的卡片里最小的 `due`，没有就是 null。

### 3.3 目录和卡片（items）

| 方法 路径 | 请求 | 响应 / 行为 |
|---|---|---|
| `GET /api/decks/:id/items` | | `Item[]`，未删除，按 `position` 升序；卡片带 `state` |
| `GET /api/items/:id` | | `Item`（带 `state`）。条目或所在卡片集已删除时 404。卡片链接 `bnki://card/<id>` 用它找所在卡片集 |
| `POST /api/items` | `{ deckId, kind, afterId?, level?, title?, cardType?, front?, hint?, back?, color? }` | `Item`。位置：`afterId` 省略 = 末尾；`afterId: null` = 最前面；否则紧跟在 `afterId` 之后。默认值：目录 `level 1`、`title '新目录'`；卡片 `cardType 'note'`、`front/hint/back ''`、`color 'default'`。新建卡片写 `edit_logs`（`create`）。刷新卡片集 `updatedAt` |
| `PATCH /api/items/:id` | `{ title?, level?, collapsed?, cardType?, front?, hint?, back?, color? }` | `Item`。卡片内容（`cardType/front/hint/back`）有变化时写 `edit_logs`（`update`）；编辑器边打字边自动保存，同一张卡最近一条日志是 10 分钟内的 `update` 就不再写新的。除了只改 `collapsed`，都刷新卡片集 `updatedAt` 和本项 `updatedAt` |
| `POST /api/items/delete` | `{ ids: ID[] }` | `{ ok: true }`，软删除（`deleted_at = now`）；卡片写 `edit_logs`（`delete`）。删目录只删标题，下面的卡片保留 |
| `POST /api/items/restore` | `{ ids: ID[] }` | `{ ok: true }`，撤销删除（`deleted_at = null`，位置不变） |
| `POST /api/items/move` | `{ ids: ID[], afterId: ID \| null, deckId?: ID }` | `{ ok: true }`。把 `ids`（按给定顺序）移到目标卡片集（默认原卡片集）里 `afterId` 之后，`afterId: null` = 最前面，`afterId` 不在目标卡片集里时放末尾。只改 `position`（和 `deck_id`），card_states 跟着卡片走 |
| `POST /api/items/:id/duplicate` | | `Item`，复制一项插在它后面，不复制学习进度 |

位置用小数：插在 a、b 之间取 `(a + b) / 2`；末尾取最大 + 1；最前面取最小 - 1。

### 3.4 学习

| 方法 路径 | 请求 | 响应 / 行为 |
|---|---|---|
| `POST /api/study/:deckId/session` | `{ content?: StudyContent }` | `{ label: string, queue: QueueEntry[], cards: CardItem[] }`，规则见 3.4.1。`label` = `CONTENT_NAMES[content]`。`cards` 是队列里涉及的卡片（每张一次） |
| `POST /api/study/review` | `{ cardId, rating, durationMs?, practice?: boolean }` | `{ state: CardState \| null, label: string, requeue: boolean }`，规则见 3.4.2 |
| `POST /api/study/manual` | `{ cardId, action: 'due' \| 'master' \| 'unmaster' \| 'forget', due?: number }` | `{ state: CardState \| null }`，规则见 3.4.3 |
| `GET /api/study/preview/:cardId` | | `{ previews: Record<number, string> }`，`previews(state, now, schedCfg, settings.easyButton ? 4 : 3)` |

#### 3.4.1 生成队列

输入：卡片集未删除的 items（按 position），`cfg = resolveStudyCfg(deck.studyCfg, settings)`，`content = 请求里的 content ?? cfg.content`，`sc = schedCfgFor(settings, cfg)`。

1. 卡片所在目录：从前往后扫 items，维护目录栈（遇到目录时先弹出栈里 `level >= 它` 的，再压入它）；每张卡片的目录路径 = 当时栈里所有目录 id。
2. 筛选：`cfg.sections` 非空时，只留目录路径和 `cfg.sections` 有交集的卡片；`cfg.colors` 非空时，只留 `color` 在其中的卡片。
3. 今天已学数量：今天学习日（`dayStart(now, dayHour)` 起）里该卡片集 `kind = 'grade'` 的日志，按 `card_id` 去重；`state = 0`（评分前是新卡）的算新学数，其余算复习数。`freshLeft = max(0, plan.newPerDay - 新学数)`，`dueLeft = max(0, plan.reviewPerDay - 复习数)`。
4. `due` = 筛选后 `isDue(state, sc, now)` 的卡片；`order === 'due_first'` 时按 `state.due` 升序。取前 `dueLeft` 张。
5. `fresh` = 筛选后 `isNew(state)` 的卡片（卡片集顺序），取前 `freshLeft` 张。
6. 按 `content` 组合：`new` → fresh；`review` → due；`all` → 筛选后所有未掌握的卡片（卡片集顺序，不受上限）；`recommend` → `[...due, ...fresh]`。
7. `order === 'random'` 时打乱整个列表。
8. 每项 `{ cardId, rep: false, flipped }`：只有问答卡（`qa`）可能翻转：`direction` 为 `back` 时 `true`，`random` 时随机，其余 `false`。

#### 3.4.2 评分

- `practice: true`：只写一条 `review_logs`（`kind = 'practice'`、`rating`），不改状态，返回当前状态，`label = ''`、`requeue = false`。
- 否则：`r = schedule(当前 state, rating, now, sc)`，用 `saveState` 写入 `r.state`（`mastered` 为 false），写一条 `review_logs`：`kind 'grade'`、`rating`、`state` = 评分**前**的状态值（没有记录时为 0）、`due/stability/difficulty/elapsed_days/scheduled_days` = 评分后的值、`reviewed_at = now`、`duration_ms`。返回 `{ state: r.state, label: r.label, requeue: r.requeue }`。
- 两种情况都设卡片集 `studied_at = now`。`rating` 只能是 1–4，否则 400。

#### 3.4.3 手动

- `due`：`manualDue(state, due, now, sc)` 写入；日志 `kind 'manual'`。`due` 缺失或不是数字时 400。
- `master`：状态 `mastered = 1`（没有状态时用 `newCardState()` 加 `mastered: true`）；日志 `kind 'master'`。
- `unmaster`：`mastered = 0`；日志 `kind 'unmaster'`。
- `forget`：删除 card_states 行（回到新卡）；日志 `kind 'reset'`；返回 `{ state: null }`。

### 3.5 统计

`GET /api/stats?range=7|30|90`（默认 7）→

```ts
{
  today: number;          // 今天学习日里评过分的卡片数（kind = 'grade'，按卡片去重）
  total: number;          // 累计评过分的卡片数（kind = 'grade'，按卡片去重）
  deckCount: number;      // 未删除的卡片集数
  cardCount: number;      // 未删除卡片集里未删除的卡片数
  streak: number;         // 连续学习天数：今天有评分就从今天往前数，否则从昨天往前数
  best: { days: number; start: string | null; end: string | null }; // 最长连续记录（近 400 天）
  monthDays: number;      // 本月（自然月）学习天数
  calendar: Record<string, number>; // 'YYYY-MM-DD' → 当天 grade 次数（近 400 天，只含 > 0 的天）
  series: { date: string; reviews: number; edits: number }[]; // 最近 range 天（含今天），按日期升序；edits = edit_logs 条数
  forecast: { date: string; count: number }[]; // 未来 30 天（从今天起）每天到期的未掌握卡片数（未删除卡片集）；今天包含已逾期的
  retention: { actual: number | null; target: number; samples: number }; // 近 30 天、评分前是复习状态（state = 2）的 grade 日志里 rating >= 2 的比例；samples 是条数，为 0 时 actual = null
}
```

“学习了”= 当天至少一条 `kind = 'grade'` 的日志。日期一律是学习日（按 `dayHour` 换日）。

### 3.6 设置

- `GET /api/settings` → `Settings`
- `PUT /api/settings`，请求体是 `Partial<Settings>` → 更新后的 `Settings`；不合法 400。实现直接调用 `getSettings` / `putSettings`。

### 3.7 媒体

- `POST /api/media`：`multipart/form-data`，字段名 `file`，只接受 `image/*`。内容 sha256 的前 16 位十六进制作文件名，扩展名按 mime（png/jpg/gif/webp/svg，其余用原文件扩展名）。存到 `ctx.mediaDir`，写 `media` 表（同 hash 已存在就不重复写）。→ `{ path: 'media/<hash>.<ext>' }`
- `GET /media/<文件名>`：静态文件（`app.ts` 已挂好）。
- Markdown 里图片写 `![](media/<hash>.<ext>)`；渲染时变成 `/media/<hash>.<ext>`。

### 3.8 导入、导出

- `POST /api/import/text`：`{ deckId, text, format: 'tsv' | 'csv', firstColumnIsSection: boolean }` → `{ cards: number, sections: number }`。用 `shared/src/importText.ts` 的 `parseImportText` 解析，追加到卡片集末尾。
- `POST /api/import/markdown`：`{ deckId, text, split: 'item' | 'paragraph' | 'hr' }` → `{ cards: number, sections: number }`。
- `POST /api/import/apkg`：multipart，字段 `file`（`.apkg`），查询参数 `deckId` → `{ cards: number, sections: number }`。
- `GET /api/import/chatgpt/status?deckId=<id>&conversationId=<cid>`、`POST /api/import/chatgpt`：ChatGPT 会话全量/增量导入（详见 §7）。
- `GET /api/export/:deckId?format=md|html|csv|json&cloze=keep|answer&sections=<id,id>&inline=1`：文件下载，`Content-Disposition: attachment; filename*=UTF-8''<urlencode(标题.扩展名)>`；`inline=1` 时不加这个头（HTML 打印用）。

### 3.10 搜索

- `GET /api/search?q=<关键词>&limit=<1–100，默认 30>` → `{ id, deckId, deckTitle, cardType, front, text }[]`：在所有未删除卡片集的未删除卡片里，按正面、提示、背面去掉 Markdown 标记后的纯文本搜（忽略大小写和空白），最近修改的在前。`front` 是正面 Markdown 原文，`text` 是纯文本全文。空关键词返回 `[]`。

### 3.9 备份

- `GET /api/backups` → `{ name: string, createdAt: number, size: number }[]`，新的在前。
- `POST /api/backup` → `{ name }`：在 `ctx.backupsDir/<YYYYMMDD-HHmmss>/` 下用 `VACUUM INTO` 生成 `bnki.sqlite`，并复制 `media/` 目录。
- `POST /api/restore`：`{ name }` → `{ ok: true }`：先做一次备份（名字加后缀 `-before-restore`），再用备份里的数据库和 media 覆盖当前的，调用 `ctx.reopen()`。

## 4. Markdown（`shared/src/markdown/`）

入口 `shared/src/markdown/index.ts`：

```ts
export function createMd(opts?: { highlight?: boolean }): MarkdownIt; // 带全部扩展规则的实例；highlight 默认 true
export function renderMarkdown(src: string, opts?: { editor?: boolean }): string; // 块级渲染，结果已按白名单清洗
export function renderInline(src: string): string; // 行内渲染（目录标题、导图节点）
export function plainText(src: string): string; // 去掉标记的纯文本（搜索、朗读、导图）
export function countCloze(src: string): number; // 挖空个数（代码块、行内代码里的不算）
```

渲染出的 HTML 结构（前端 CSS 和编辑器都依赖它）：

| 语法 | HTML |
|---|---|
| `{{内容}}` | `<span class="cloze" data-i="N">内容渲染结果</span>`，N 从 0 起按出现顺序（一次 render 内连续编号，问答卡的正反面分别 render） |
| `==x==` | `<mark>x</mark>` |
| `<mark data-c="red" data-s="wavy">x</mark>` 等白名单标签 | 原样输出 |
| `$x$` | `<span class="math" data-tex="x" data-display="0">KaTeX 输出</span>` |
| `$$…$$` | `<div class="math-block"><span class="math" data-tex="…" data-display="1">KaTeX 输出</span></div>` |
| 代码块 | `<pre><code class="language-xx">高亮后的 HTML</code></pre>`；`editor: true` 时不高亮，内容是转义后的原文 |
| `![](media/a.png)` | `<img src="/media/a.png" alt="">` |
| `- [ ] x` / `- [x] x` | `<li class="task"><input type="checkbox" disabled> x</li>`（勾选的带 `checked`） |
| 链接 | `<a href="…" target="_blank" rel="noopener">`；`bnki://card/<id>` → `<a href="#" data-card-link="<id>">` |

白名单内联 HTML（其余标签一律转义成文本）：`<u>` `</u>` `<br>`；`<mark>`，可带 `data-c="yellow|green|blue|red|purple"`、`data-s="line|wavy"`；`</mark>`；`<span data-tc="red|blue|green|grey">`、`<span data-fs="12|16|22|26">`、`</span>`。

## 5. 前端约定

- 路由（`react-router-dom`，见 `web/src/App.tsx`）：`/` 全部卡片集、`/recent`、`/trash`、`/folder/:folderId`、`/deck/:deckId`、`/stats`、`/settings`。
- 全局弹窗状态：`web/src/store.ts` 的 `useUI`（`openEditor`、`openStudy`、`openDialog(kind, deckId)`）。弹窗组件挂在 `App.tsx`，页面只调用动作。
- 对话框组件：默认导出，props 为 `{ deckId: string; onClose: () => void }`，由 `web/src/dialogs/DeckDialogs.tsx` 按 kind 挂载。
- 请求：`web/src/api.ts` 导出 `api` 对象，每个 HTTP 接口一个函数；查询钩子在 `web/src/queries.ts`。查询 key：`['folders']`、`['decks', params]`、`['deck', id]`、`['items', deckId]`、`['settings']`、`['stats', range]`、`['backups']`。改动后用 `invalidateDeck(qc, deckId)` 一次刷新 `['decks']`、`['deck', id]`、`['items', id]`。
- 通用 UI（`web/src/ui/`）：`toast(msg, action?)`（`ui/toast.ts`）、`openMenu(anchor, items, opts?)`（`ui/menu.ts`）、`Modal` / `DialogHead`（`ui/Modal.tsx`）、`confirmDialog(...)` / `promptDialog(...)`（`ui/dialogs.ts`）、`Swatches`（`ui/Swatches.tsx`）。toast、菜单、确认框、输入框由 `ui/Overlays.tsx` 统一渲染（已挂在 `App.tsx`）。
- 样式：`web/src/styles/app.css`（从原型复制来的），类名沿用原型。需要新样式时追加到这个文件末尾。
- 界面文字全部中文，沿用原型文案；原型里的说明性文字、P1/P2 标签、占位入口不要搬（见 design.md §10.1）。

## 6. DIL 交互与图示组件（widget）

### 6.1 存储与 Markdown 约定

- 组件档案存于 `ctx.mediaDir/<widgetHash>.widget.json`（内容为 `DilWidgetPayload` 的 JSON，`widgetHash` 为其 sha256 前 16 位十六进制），通过现有 `/media/<widgetHash>.widget.json` 静态服务访问，并天然跟随备份/恢复。
- Markdown 引用格式沿用标准图片语法，通过 URL fragment 挂载组件哈希：
  `![标题](media/<coverFile>#widget=<widgetHash>)`
  - 导入时若采集到网页截图，`<coverFile>` 为该截图文件（如 `<hash>.png`）；
  - 导入时若无网页截图，服务端自动生成简洁占位 SVG 存入 `media/<hash>.svg` 作为 `<coverFile>`。
- `DilWidgetPayload` 与工具函数定义在 `shared/src/widget.ts` 并从 `@bnki/shared` 导出：
  - `parseWidgetSrc(src: string): { coverSrc: string; widgetHash: string | null }`
  - `formatWidgetSrc(coverSrc: string, widgetHash: string): string`
  - `OFFLINE_DIL_TAGS: ReadonlySet<string>`（一档 37 + 二档 30 共 67 个可离线 DIL 组件）
  - `TIER3_FALLBACK_TAGS: ReadonlySet<string>`（12 个不可离线组件，继续走截图/退化）

### 6.2 Markdown 渲染输出（`shared/src/markdown/plugins.ts`）

- 当图片 `src` 含 `#widget=<widgetHash>`（16 位以上十六进制或字母数字下划线短横线）：
  - **非编辑器模式（`!env?.editor`）**：
    输出：
    `<span class="widget-wrap" data-widget="<widgetHash>" data-cover="<coverSrc>"><img src="<fullSrc>" alt="<alt>" data-widget="<widgetHash>"><span class="widget-badge">可交互</span></span>`
    其中 `fullSrc` 为 `/media/...#widget=<widgetHash>`（`media/` 开头加前导 `/`），`coverSrc` 为去掉 `#widget=...` 后的路径。
  - **编辑器模式（`env?.editor === true`）**：
    输出：
    `<div class="dil-widget-node" data-widget="<widgetHash>" data-cover="<coverSrc>" data-alt="<alt>"><img src="<fullSrc>" alt="<alt>"></div>`
    供 Tiptap `DilWidget` 原子节点解析，序列化回 `![alt](media/...#widget=<widgetHash>)`。

### 6.3 DIL 模板编译器（`shared/src/dil/compiler.ts`）

从 `@bnki/shared` 导出：
```ts
export function compileDilTemplate(bodies: string[], source: string): string;
```
- 输入：`{@body ...}` 语句数组与原始 DIL 模板源码（以 `<card>`/`<box>`/`<svg>` 等为根）。
- 输出：可在沙箱中执行的 JavaScript 代码字符串。沙箱环境注入 `DIL`（10 个 API）与 `__dil`（`h`, `Fragment`, `safe`, `each`, `mdInline`）。
- 必须支持：`{@body ...}`、`{#each arr as item}` / `{#each arr as item, idx}`、`{#if cond}` / `{:else if cond}` / `{:else}` / `{/if}`、属性字面量/布尔/对象/表达式（含箭头函数 `=>`）、`{expr}` 文本插值、SVG 子树内标签区分、以及非 SVG 文本中的 `**粗体**` 和 `` `行内代码` ``。

### 6.4 沙箱渲染器（`web/src/dil/`）

- `web/src/dil/sandboxHtml.ts` 导出 `buildSandboxHtml(compiledCode: string, opts: { id: string; theme: 'light' | 'dark'; constants?: Record<string, unknown>; appData?: Record<string, unknown> }): string`。
- `web/src/dil/DilWidgetFrame.tsx` 导出默认/具名组件 `DilWidgetFrame`：
  ```ts
  export interface DilWidgetFrameProps {
    widgetHash: string;
    coverSrc: string;
    alt?: string;
  }
  export function DilWidgetFrame(props: DilWidgetFrameProps): JSX.Element;
  ```
- 沙箱 `<iframe sandbox="allow-scripts" srcDoc={...}>` 与宿主 `postMessage` 协议：
  - 沙箱 → 宿主：`{ type: 'dil:resize', id, height }`、`{ type: 'dil:error', id, message }`
  - 宿主 → 沙箱：`{ type: 'dil:theme', theme: 'light' | 'dark' }`
- 组件顶部工具栏展示标题与状态圆点，右侧提供「切回静态图 / 恢复实时渲染」按钮；拉取失败或沙箱报错时自动降级为封面图并给出简洁提示。

## 7. ChatGPT 增量导入与 Chrome 扩展约定

> 对应原型：`prototype/chrome-extension-sidepanel.html`（已确认）。

### 7.1 服务端 HTTP API（`server/src/routes/io.ts`、`server/src/import/chatgpt.ts`）

#### 7.1.1 查询同步状态

`GET /api/import/chatgpt/status?deckId=<id>&conversationId=<cid>`

- 校验：`deckId`、`conversationId` 必填（缺省返回 400）；目标卡片集不存在或已软删除返回 404。
- 响应：
  ```ts
  {
    deckId: string;
    conversationId: string;
    savedMessageIds: string[];    // 映射中对应卡片仍未删除（deleted_at IS NULL）的 messageId 列表
    lastSectionId: string | null; // 该会话上次导入所选目录 id；若该目录不存在或已删除则返回 null
    lastSyncedAt: number | null;  // 该会话上次同步时间戳（ms）
  }
  ```
- 兼容：读取时优先查 `decks.display_cfg.chatgptImports[conversationId]`，不存在时回退兼容旧的单会话字段 `decks.display_cfg.chatgptImport`（仅当其 `conversationId` 一致）。

#### 7.1.2 全量 / 增量导入

`POST /api/import/chatgpt`

- 请求体（向后兼容旧油猴脚本）：
  ```ts
  {
    deckId: string;
    source?: 'json';              // 默认 'json'，其余值 400
    conversation: unknown;        // ChatGPT /backend-api/conversation/:id 返回的原始 JSON
    images?: CapturedImage[];     // 本次选中消息采集到的组件/徽章/Mermaid 截图（省略默认 []）
    messageIds?: string[];        // 可选：指定要导入的消息 id 列表；省略时保持旧行为（导入全部 AI 回答）
    sectionId?: string | null;    // 可选：插入目标目录 id；省略或 null 时追加到卡片集末尾
  }
  ```
- 规则：
  1. **消息筛选**：
     - `messageIds` 省略：调用既有 `selectAssistantMessages(conversation)`，全量导入全部 AI 回答（保持旧调用方 100% 兼容）。
     - `messageIds` 传入：必须是非空字符串数组（空数组返回 400 `请选择至少一条消息`）。从对话主线（`current_node` 沿 `parent` 回溯正序，或 `messages` / `assistant_messages`）中按时间正序选出 `id` 命中 `messageIds` 且非隐藏、非空的消息，**同时支持 `role === 'assistant'` 与 `role === 'user'`**。
  2. **卡片内容生成**：
     - `role === 'assistant'`：沿用 `renderAnswerMarkdownWithImages`（提取可离线 `.widget.json` + 真实截图封面 / 占位 SVG 封面 / 三档组件兜底）。
     - `role === 'user'`：直接以用户消息原文作为笔记卡 `front`（规范化换行，不走 DIL 解析，不消耗 `images` 队列）。
  3. **目录插入位置（`sectionId`）**：
     - `sectionId` 为非空字符串时：校验该条目属于目标 `deckId` 且 `kind = 'section'` 且 `deleted_at IS NULL`（否则返回 400 `目录不存在`）。
     - 定位该目录块末尾：按 `position, id` 升序向后扫描，直到遇到第一个 `kind = 'section'` 且 `level <= target.level` 的条目为止；其前一项为 `anchor`，下一项为 `next`（若无则插在卡片集末尾）。
     - 新建卡片按时间正序插在 `anchor` 与 `next` 之间（若 `next` 存在，在区间 `(anchor.position, next.position)` 均匀切分小数 position；否则从 `anchor.position + 1` 递增）。
     - 已存在映射且未删除的卡片，仅在「用户未手工编辑过（`storedHash === null || frontHash(row.front) === storedHash`）且新内容不同」时原地更新 `front`，不改变其原有 `position`。
  4. **多会话映射持久化（`decks.display_cfg`）**：
     - 写入 `displayCfg.chatgptImports[conversationId]`：
       ```ts
       {
         cards: Record<string, { cardId: string; frontHash: string }>;
         lastSectionId: string | null;
         lastSyncedAt: number;
       }
       ```
     - 若存在旧字段 `displayCfg.chatgptImport`，迁移或同步保留兼容，确保同一卡片集接收多段不同会话的增量导入时互不覆盖。
- 响应体（在原有字段上增量补充，不破坏旧调用方）：
  ```ts
  {
    cards: number;      // 本次处理的有效消息总数（created + updated + skipped）
    created: number;    // 新建卡片数
    updated: number;    // 内容变更且原地更新的卡片数
    skipped: number;    // 已存在且未改动（或用户手动编辑受保护）跳过的卡片数
    media: number;
    fallback: number;
    widgets: number;
    mismatch: number;
    issues: (CardReport & { messageId: string })[];
    reports: (CardReport & { messageId: string })[];
  }
  ```

#### 7.1.3 复用现有接口

Chrome 扩展直接复用以下已有接口，不另造重复端点：

- 分类列表：`GET /api/folders`
- 卡片集列表：`GET /api/decks?view=all&sort=updated`
- 目录列表：`GET /api/decks/:id/items`（前端筛选 `kind === 'section'`）
- 原地新建目录：`POST /api/items`（`{ deckId, kind: 'section', level, title }`）

### 7.2 Chrome 扩展架构约定（`extension/`，Manifest V3）

- **形态**：Chrome Manifest V3 扩展，使用原生 `chrome.sidePanel`（点击工具栏图标在当前标签页打开/关闭侧边栏，左边缘调宽由浏览器原生提供）。
- **权限**：
  - `permissions`: `["sidePanel", "activeTab", "storage"]`
  - `host_permissions`: `["https://chatgpt.com/*", "https://chat.openai.com/*", "http://localhost:18420/*", "http://127.0.0.1:18420/*", "<all_urls>"]`（`<all_urls>` 仅用于后台将 ChatGPT 图示内的跨域图片转为 data URL，避免截图画布污染）。
- **模块职责**：
  - `manifest.json`：声明 MV3、Side Panel 入口、Content Script（仅匹配 `chatgpt.com` / `chat.openai.com`）与 Service Worker。
  - `background`（Service Worker）：
    1. 点击扩展图标触发打开 Side Panel；
    2. 代理跨域图片拉取转 data URL；
    3. 中转 Side Panel 与当前活动 ChatGPT 标签页之间的消息。
  - `content`（注入 ChatGPT 页面）：
    1. 读取当前 URL 的 `conversationId`，拉取 `/api/auth/session` 与 `/backend-api/conversation/:id`，返回主线消息清单（`id`, `index`, `role`, `createTime`, `text`, `hasWidget`, `hasCode`）及原始 JSON；
    2. 响应 `scrollToMessage(messageId)` 指令，滚动定位并闪烁高亮页面中对应消息；
    3. 响应 `captureFigures(messageIds)` 指令：**仅对 `messageIds` 中的 AI 回答采集组件/徽章/Mermaid 截图**（优先直接截取已挂载的 `[data-response-body]`，仅当目标 `messageId` 尚未挂载时再按需撑高/滚动，截完还原滚动位置），复用伪元素实体化与跨域图片内联逻辑。
  - `sidepanel`（侧边栏 UI）：
    1. 按 `prototype/chrome-extension-sidepanel.html` 实现连接状态检测、卡片集/目录两级选择器、原地新建目录、消息搜索与筛选（只选新增、全选、仅 AI、连选 / `Shift + 点击`、隐藏已保存）、保存进度与结果提示；
    2. 本地 `chrome.storage.local` 记住按 `conversationId` 关联的上次目标 `deckId`（与服务端 `lastSectionId` 配合实现一键续传）。

---

## 8. 卡片来源与关联对话（Sources）

### 8.1 数据模型

1. 新增 `sources` 表：
   ```sql
   CREATE TABLE IF NOT EXISTS sources (
     id          TEXT PRIMARY KEY,
     kind        TEXT NOT NULL DEFAULT 'url', -- 'chatgpt' | 'url'
     external_id TEXT,                        -- ChatGPT 的 conversationId；普通链接为 NULL
     url         TEXT NOT NULL,
     title       TEXT NOT NULL DEFAULT '',
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX IF NOT EXISTS sources_kind_ext ON sources(kind, external_id) WHERE external_id IS NOT NULL;
   ```
2. `items` 表新增列（兼容旧库自动 `ALTER TABLE` 补列）：
   - `source_id TEXT REFERENCES sources(id) ON DELETE SET NULL`
   - `source_ref TEXT`（如 ChatGPT `messageId`）
   - 索引：`CREATE INDEX IF NOT EXISTS items_source ON items(source_id) WHERE source_id IS NOT NULL;`
3. **存量数据幂等回填**（`openDb` 内自动执行）：
   - 扫描 `decks.display_cfg` 中的 `chatgptImports`（兼容旧字段 `chatgptImport`）。
   - 对每个 `conversationId`，若 `sources` 中不存在 `(kind='chatgpt', external_id=conversationId)`，则插入一条 `url = 'https://chatgpt.com/c/' + conversationId`、`title = 'ChatGPT 对话'`。
   - 对映射中的每个 `[messageId, entry]`，若对应卡片 `source_id IS NULL`，回填 `source_id` 与 `source_ref = messageId`。

### 8.2 共享类型与工具（`@bnki/shared`）

- 类型：`SourceKind = 'chatgpt' | 'url'`、`Source`、`DeckSource`（含 `cardCount`、`lastSyncedAt`）、`CardSource`（`id, kind, url, title, ref`）；`CardItem.source?: CardSource | null`。
- 纯函数（`shared/src/source.ts`）：
  - `parseChatgptConversationId(rawUrl: string): string | null`
  - `cleanSourceUrl(rawUrl: string): string`（去掉空白与 `bnki_msg` 查询参数）
  - `buildSourceJumpUrl(source: { kind: SourceKind; url: string; ref?: string | null }): string`（ChatGPT 来源带 `ref` 时附加 `?bnki_msg=<ref>`）

### 8.3 服务端接口

- **卡片返回**：`GET /api/decks/:id/items`、`GET /api/items/:id`、`POST /api/study/:deckId/session` 返回的卡片均带 `source: CardSource | null`。
- **ChatGPT 导入** `POST /api/import/chatgpt`：
  - 请求体增量支持 `url?: string`、`title?: string`（均为可选，向后兼容）。
  - 优先取 `cleanSourceUrl(body.url)`，否则用 `https://chatgpt.com/c/${conversationId}`；标题优先取 `body.title` → `conversation.title` → `'ChatGPT 对话'`。
  - 按 `(kind='chatgpt', external_id=conversationId)` upsert `sources`（已有记录时，新标题非空且不是 `'ChatGPT 对话'` 时更新 `title`，新 URL 非空时更新 `url`，刷新 `updated_at`）。
  - 导入新建/更新/已存活的卡片均关联 `source_id = source.id`、`source_ref = msg.id`。
- **卡片增改复制**：
  - `POST /api/items` 与 `PATCH /api/items/:id` 支持可选字段：`sourceUrl?: string | null`、`sourceTitle?: string | null`、`sourceId?: string | null`、`sourceRef?: string | null`。
    - 传 `sourceUrl === null` 或 `''`（且未传 `sourceId`）时清空 `source_id = NULL, source_ref = NULL`。
    - 传非空 `sourceUrl` 时：先 `cleanSourceUrl`；用 `parseChatgptConversationId` 判断是否为 ChatGPT 链接：若是则按 `(kind='chatgpt', external_id=cid)` 复用或新建 `sources`；否则按 `(kind='url', url)` 复用或新建 `sources`（若传了 `sourceTitle` 一并写入）。
  - `POST /api/items/:id/duplicate` 复制卡片时保留 `source_id`、`source_ref`。
- **卡片集关联来源列表** `GET /api/decks/:id/sources`：
  - 返回 `DeckSource[]`：该卡片集下未删除卡片所关联的全部来源，附带 `cardCount`（该卡片集内关联到该来源的未删除卡片数）和 `lastSyncedAt`（若 `display_cfg.chatgptImports[externalId]?.lastSyncedAt` 存在则带出，否则 `null`），按 `updatedAt DESC` 排序。
- **修改来源** `PATCH /api/sources/:id`：
  - 请求体 `{ title?: string; url?: string }`；更新 `sources` 的 `title`（trim）与 `url`（`cleanSourceUrl`，非空）及 `updated_at`，返回更新后的 `Source`。

### 8.4 Chrome 扩展联动

- `extension/sidepanel.js`：保存 `conversationUrl` 与 `conversationTitle`，并在 `POST /api/import/chatgpt` 请求体里传 `url` 与 `title`。
- `extension/content.js`：页面加载及 SPA 路由变化时，检测 URL 查询参数 `bnki_msg=<messageId>`；存在时等待目标消息挂载（最长 15 秒，轮询 DOM），复用 `scrollToMessage(messageId)` 平滑滚动居中并高亮，随后用 `history.replaceState` 移除 URL 中的 `bnki_msg` 参数。

### 8.5 前端 UI 图标与交互

- **图标区分（消除 `🔗` 冲突）**：
  - **复制卡片定位链接（站内）**：图标统一改为 `⌖`，title 为 `复制卡片定位链接`。
  - **打开原对话 / 来源（站外）**：纯图标（小 SVG 外链图标，不在卡片上显示文字 URL），悬停 title 为 `打开原对话：${source.title}`（无标题或非 chatgpt 时为 `打开来源：${source.title || source.url}`），点击在新标签页打开 `buildSourceJumpUrl(source)`。
- **展示位置**：
  - **学习弹窗 `StudyModal.tsx`**：右上角操作栏顺序为 `[打开原对话图标（有来源时）]` `[⌖ 复制卡片定位链接]` `[✎ 编辑]` `[⋮ 更多]`。
  - **卡片集网格 `DeckPage.tsx`**：小卡片（`mini-card`）有来源时，右上角显示低调小外链图标按钮（悬停清晰，点击 `stopPropagation` 直接打开原对话）。
  - **右键菜单 `menus.tsx`**：有来源时显示 `打开原对话`；复制本卡链接文案为 `复制卡片定位链接`（图标 `⌖`）。
  - **卡片集顶部「关联对话」入口 `DeckPage.tsx`**：当 `sources.length > 0` 时，顶部工具栏显示关联对话图标按钮（带数量角标），点击展开「关联对话」浮层列表（展示标题、卡片数、时间，支持：**按该对话筛选卡片**、**内联编辑标题/链接**、**打开对话 ↗**）；筛选激活时在卡片区上方显示筛选提示条与「清除筛选」按钮。
  - **卡片编辑器 `EditorModal.tsx`**：提供来源链接输入/查看/清空入口（支持手工粘贴来源 URL）。

---

## 9. ChatGPT 问答合卡、评价剥离与本地 LLM 智能切分约定

> 将 ChatGPT 学习模式对话中的「上一条 AI 讲解/提问 + 用户回答 + 下一条 AI 开头评价解析」自动合并为 `qa` 问答卡，支持规则引擎秒出预览、本地 OpenAI 兼容 LLM 结构化切分校对（只判切分点，不改写原文）、Chrome 侧边栏单条微调与老卡增量升级。

### 9.1 共享设置与类型（`@bnki/shared`）

- `Settings` 新增 4 个字段（默认值均为留空/关闭，向后兼容）：
  - `llmEnabled: boolean`（默认 `false`）
  - `llmBaseUrl: string`（默认 `''`，OpenAI 兼容接口根地址，如 `http://127.0.0.1:12345/v1`）
  - `llmModel: string`（默认 `''`，模型 ID）
  - `llmApiKey: string`（默认 `''`，可选鉴权密钥）
- 导出类型：
  - `ChatgptMessageAction = 'card' | 'merge_to_prev' | 'skip'`
  - `ChatgptMessageReason = 'opening' | 'answer' | 'question' | 'command' | 'assistant'`
  - `ChatgptPlanItem`:
    ```ts
    {
      messageId: string;
      role: 'user' | 'assistant';
      action: ChatgptMessageAction;
      reason: ChatgptMessageReason;
      targetAssistantId?: string | null;
      evalEndLine?: number | null; // 0-based 含该行；evalEndLine + 1 起为本条新知识点正面
      evalSnippet?: string;        // 评价段前 80 字预览
    }
    ```
  - `ChatgptAnalyzeResult = { source: 'llm' | 'rule'; warning?: string; items: ChatgptPlanItem[] }`

### 9.2 设置校验与连通性测试接口（`server/src/settings.ts`、`server/src/routes/settings.ts`）

- `PUT /api/settings` 校验新字段：
  - `llmEnabled` 必须是 `boolean`；`llmBaseUrl`、`llmModel`、`llmApiKey` 必须是 `string`（`llmBaseUrl` 与 `llmModel` 存入前 `trim()`；`llmBaseUrl` 非空时必须以 `http://` 或 `https://` 开头，否则返回 400）。
- 新增 `POST /api/settings/llm/test`：
  - 请求体可选 `{ llmBaseUrl?: string; llmModel?: string; llmApiKey?: string }`；省略的字段从当前数据库 `settings` 读取。
  - 若 `llmBaseUrl` 或 `llmModel` 为空，返回 400（`请先填写接口地址与模型名称`）。
  - 向 `${baseUrl.replace(/\/+$/, '')}/chat/completions` 发送一次极简非流式测试请求（`messages: [{ role: 'user', content: 'Reply OK' }]`, `max_tokens: 256`, `stream: false`, `temperature: 0`，超时 15 秒；若有 `llmApiKey` 则带 `Authorization: Bearer <key>`）。
  - 响应 200 且返回合法 JSON（含 `choices[0].message`，且 `content` 或 `reasoning_content` 非空）时返回 `{ ok: true, latencyMs: number, model: string }`；否则返回 200 `{ ok: false, error: string }`（不抛 500，便于前端直接展示失败原因）。

### 9.3 切分分析与导入接口（`server/src/import/chatgptPair.ts`、`server/src/routes/io.ts`）

#### 9.3.1 分析接口：`POST /api/import/chatgpt/analyze`

- 请求体：`{ conversation: unknown }`（缺少 `conversation` 或非对象返回 400）。
- 行为：
  1. 提取主线全部可见非空的 `user` / `assistant` 消息（正序）。
  2. 先用确定性规则 `analyzeConversationByRules(messages)` 产出基准 `ChatgptPlanItem[]`：
     - 首条 `user` 消息 → `action: 'card', reason: 'opening'`；
     - 流程短语（trim 后匹配常见短指令，如 `开始/继续/好/好的/明白/懂了/了解/收到/下一题/下一个/继续吧/行/可以/OK/go/start` 及末尾标点）→ `action: 'skip', reason: 'command'`；
     - 长篇新提问（无上一条 AI、或上一条 AI 末尾不含提问信号、或用户消息长度 ≥ 120 字且含问号 `?`/`？`）→ `action: 'card', reason: 'question'`；
     - 其余紧跟带提问信号的上一条 AI 之后的用户消息 → `action: 'merge_to_prev', reason: 'answer', targetAssistantId: prevAssistant.id`；
     - 紧跟一条 `merge_to_prev` 用户消息之后的 AI 消息：查找其正文中首个不在代码块（` ``` ` / `~~~`）与 DIL 块标签内的 Markdown 标题行（`^#{1,3}\s+`），若该行之前存在非空文本，则设 `evalEndLine = headingLineIdx - 1` 并生成 `evalSnippet`（去掉 Markdown 标记折叠空白，截断 80 字）；否则 `evalEndLine = null`。
  3. 若设置中 `llmEnabled === true` 且 `llmBaseUrl`、`llmModel` 均非空，则调用 `analyzeConversationWithLlm`：
     - 将每条消息的 DIL 块折叠成 `[图示]`、AI 消息按 0-based 行号标注 `L0: ...`，向 OpenAI 兼容 `/chat/completions` 发一次请求（`temperature: 0`, `max_tokens: 4096`, `stream: false`, 超时 30 秒），要求仅返回 JSON（每条消息的 `action` / `reason` / `evalEndLine`）。
     - 严格校验返回结果：未知 `messageId` 忽略；`merge_to_prev` 必须存在前序 `assistant` 否则降级为 `card`；`evalEndLine` 若越界、或切在代码块内部、或切在未闭合的顶层 DIL 标签内部、或会导致剩余正文为空，则修正或回退为该条的规则值。
     - 成功返回 `{ source: 'llm', items }`；任何网络/超时/解析失败均静默降级返回 `{ source: 'rule', warning, items: ruleItems }`。

#### 9.3.2 扩展导入接口：`POST /api/import/chatgpt`

- 请求体新增可选字段（省略时 100% 保持既有行为）：
  ```ts
  {
    qaMerge?: boolean;          // 默认 false；为 true 时按问答合卡模式组装卡片
    plan?: ChatgptPlanItem[];   // 可选；侧边栏传入用户确认/微调后的切分方案；省略时由服务端按规则自动生成
  }
  ```
- 问答合卡模式（`qaMerge === true`）规则：
  1. **消息与计划对齐**：从 `conversation` 主线取出全部消息 `allMessages`，按 `messageIds`（若传入）确定本次选中集合 `selectedSet`；若未传 `plan` 则对 `allMessages` 调用 `analyzeConversationByRules` 生成。
  2. **背面组装格式**：
     - 对每张 AI 卡片 `A`，收集本次选中且 `action === 'merge_to_prev'` 且 `targetAssistantId === A.id` 的用户消息列表 `mergedUsers`，以及紧随其后、本次被选中（或被纳入切分）的下一条 AI 消息 `nextA` 中被剥离的评价段 `evalMarkdown`（当 `nextA` 的 `evalEndLine != null` 且前序用户消息确实合入了 `A` 时）。
     - 用户回答块：`mergedUsers` 每条规范化换行后转为 Markdown 引用块，首行带 `> **我的回答**：`（多行回答每行均以 `> ` 开头）。
     - 若同时存在用户回答与 `evalMarkdown`，背面为 `${userQuote}\n\n${evalMarkdown}`；若仅有用户回答，背面为 `${userQuote}`；若均无，背面为 `''`。
     - 背面非空时卡片 `card_type = 'qa'`；背面为空时 `card_type = 'note'`。
  3. **AI 评价段与剩余正文的无损双段渲染**：
     - 若 `nextA` 存在有效 `evalEndLine` 且该评价段确实被归入前一张卡 `A` 的背面：把 `nextA.text` 按行切成 `evalText`（`0..evalEndLine`）与 `mainText`（`evalEndLine + 1..end`），在**同一个共享 `imagePool`（截图队列）**下先调用 `renderAnswerMarkdownWithImages` 渲染 `evalText`，再渲染 `mainText`，合并两段的 `media`、`fallback` 与 `report` 统计。
     - 若前一张目标卡 `A` 既不在本次选中集合中、在目标卡片集里也找不到存活卡片，则不执行合并：`mergedUsers` 若被选中则退化为独立 `note` 卡，`nextA` 不剥离评价段，整条保留为正面。
  4. **增量同步与老卡升级保护**：
     - `CardMeta` 扩展为 `{ cardId: string; frontHash: string; backHash?: string; mergedUserIds?: string[] }`（向后兼容旧的 `{ cardId, frontHash }`）。
     - 场景一（老卡在本次选中集合中）：检查正面未手动编辑（`storedFrontHash === null || frontHash(row.front) === storedFrontHash`）且背面未手动编辑（`storedBackHash === undefined ? row.back === '' : frontHash(row.back) === storedBackHash`）。满足保护条件且 `front` / `back` / `card_type` 任一有变化时，原地更新 `front`、`back`、`card_type`（从 `note` 升级为 `qa`）并记一条 `edit_logs('update')`，计入 `updated`；若任一面被用户改过则跳过保护不覆盖，计入 `skipped`。
     - 场景二（老卡 `A` 不在本次 `selectedSet` 中，但本次新选中的用户回答 `U` 指向已存活的老卡 `A`）：同样检查 `A` 的背面是否未被手动编辑；若未改过且新 `back` 不同，原地更新 `A` 的 `back` 与 `card_type = 'qa'`，把 `U.id` 写入 `existing[A.id].mergedUserIds`，计入 `updated`；若 `A` 背面被手动改过则跳过保护，计入 `skipped`。
  5. **`GET /api/import/chatgpt/status`**：
     - 收集 `savedMessageIds` 时，对每张存活的卡片映射，除加入主 `messageId` 外，同时把 `entry.mergedUserIds` 里的所有用户消息 id 去重加入 `savedMessageIds`，确保侧边栏对已合入背面的用户消息也正确显示「已保存」。

### 9.4 前端设置页（`web/src/pages/SettingsPage.tsx`、`web/src/api.ts`）

- `api.settings` 新增 `testLlm: (body?: { llmBaseUrl?: string; llmModel?: string; llmApiKey?: string }) => Promise<{ ok: boolean; latencyMs?: number; model?: string; error?: string }>`。
- 系统设置页新增「本地模型（智能切分）」分组：
  - 启用本地模型智能切分开关（`llmEnabled`）
  - 接口地址输入（`llmBaseUrl`，placeholder 如 `http://127.0.0.1:12345/v1`，失焦或回车保存）
  - 模型名称输入（`llmModel`，失焦或回车保存）
  - API Key 输入（`llmApiKey`，密码框，可留空，失焦或回车保存）
  - 「测试连接」按钮：调用 `POST /api/settings/llm/test`，展示耗时成功提示或具体失败原因。

### 9.5 Chrome 扩展侧边栏（`extension/`）

- `extension/lib.js` 新增与服务端一致的规则预览纯函数 `planMessagesByRules(messages)`、覆盖合并函数 `resolveMessagePlan(messages, basePlan, overrides)` 与合卡统计 `computeQaMergeSummary(messages, selectedIds, savedIds, resolvedPlan, qaMerge)`。
- 侧边栏新增「问答合卡」开关（默认开启，持久化到 `chrome.storage.local` 的 `bnkiQaMerge`）与分析状态徽章（`规则切分` / `AI 校对中…` / `✦ AI 已校对`）。
- 打开或刷新会话时：
  1. 先用 `planMessagesByRules` 立即渲染每条消息的归属标签；开启「问答合卡」时，「只选新增」与「全选」默认跳过 `action === 'skip'` 的流程短语（用户仍可手动勾选）。
  2. 若「问答合卡」开启且本地 `bnki` 在线，后台异步调用 `POST /api/import/chatgpt/analyze`；返回后仅更新**未被用户手动覆盖**的条目，并更新状态徽章（失败时静默保持 `规则切分`）。
- 单条微调交互（点击标签 `stopPropagation`，不误触整行勾选）：
  - 用户消息标签：`↳ 合入 #N 背面` / `独立成卡` / `流程词·跳过`，点击循环切换覆盖动作（切到 `skip` 自动取消勾选，从 `skip` 切出自动勾选）。
  - 带评价剥离的 AI 消息：显示浅色行 `✂ 开头评价归入 #N 背面：“…”`，点击可开关本条的评价剥离（切换 `evalEndLine` 为原值或 `null`）。
- 保存时：
  - 请求 `POST /api/import/chatgpt` 携带 `qaMerge: state.qaMerge`，开启时附带最终的 `plan` 数组。
  - 图示采集 `aiIds` 仍取本次选中的所有 `assistant` 消息（无需采集 `user` 消息）。



