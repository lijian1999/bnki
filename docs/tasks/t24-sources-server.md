# 任务 t24-sources-server：服务端卡片来源（sources）与关联对话接口

本任务按 `docs/contracts.md` 第 8 节（8.1–8.3）实现服务端的 `sources` 表、存量老数据回填、卡片来源读写、ChatGPT 导入来源绑定、以及卡片集关联来源查询与修改接口。

## 允许改动的文件

- `server/src/db.ts`
- `server/src/mappers.ts`
- `server/src/routes/io.ts`
- `server/src/routes/library.ts`
- `server/src/routes/study.ts`（如需确保学习会话查询也 `LEFT JOIN sources`）
- 新增或补充测试：`server/src/routes/sources.test.ts`（以及必要时补充 `server/src/routes/chatgpt.test.ts`）

不要修改 `shared/`、`web/`、`extension/`、`data/`、`package.json`。

---

## 第一步：数据库建表、旧库补列与存量回填（`server/src/db.ts`）

1. 在 `SCHEMA` 中新增 `sources` 表与唯一索引：
   ```sql
   CREATE TABLE IF NOT EXISTS sources (
     id          TEXT PRIMARY KEY,
     kind        TEXT NOT NULL DEFAULT 'url',
     external_id TEXT,
     url         TEXT NOT NULL,
     title       TEXT NOT NULL DEFAULT '',
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX IF NOT EXISTS sources_kind_ext ON sources(kind, external_id) WHERE external_id IS NOT NULL;
   ```
2. `items` 表建表语句中加上 `source_id TEXT REFERENCES sources(id) ON DELETE SET NULL` 和 `source_ref TEXT`；并兼容旧库：在 `openDb` 执行完 `db.exec(SCHEMA)` 后，检查 `PRAGMA table_info(items)`，若缺少 `source_id` 或 `source_ref` 则 `ALTER TABLE items ADD COLUMN ...`，然后创建索引 `CREATE INDEX IF NOT EXISTS items_source ON items(source_id) WHERE source_id IS NOT NULL;`。
3. 在 `openDb` 中实现幂等的存量回填函数 `backfillChatgptSources(db)`：
   - 查询所有 `decks` 的 `id, display_cfg, updated_at`。
   - 解析 `display_cfg`，收集 `chatgptImports`（对象）与旧字段 `chatgptImport`（若有 `conversationId` 且不在 `chatgptImports` 中也纳入）。
   - 对每个 `conversationId`（非空字符串）及其 `cards` 映射：
     - 先查 `SELECT id FROM sources WHERE kind = 'chatgpt' AND external_id = ?`；不存在则插入新记录（`id` 用 `crypto.randomUUID()`，默认 `url = 'https://chatgpt.com/c/' + conversationId`，`title = 'ChatGPT 对话'`，时间戳取 `meta.lastSyncedAt || deck.updated_at || Date.now()`）。
     - 遍历 `Object.entries(cards)`，取出 `cardId = typeof entry === 'string' ? entry : entry?.cardId`，执行：
       `UPDATE items SET source_id = ?, source_ref = ? WHERE id = ? AND kind = 'card' AND source_id IS NULL`。
   - 整个回填包在 `db.transaction(...)` 中，重复调用 `openDb` 幂等，不会覆盖已有 `source_id`。

检查命令：
```sh
npx tsc -p server --noEmit
```
预期：无报错退出码 0。

---

## 第二步：卡片映射带出 `source`（`server/src/mappers.ts` 与相关查询）

1. 在 `server/src/mappers.ts` 中：
   - 新增 `rowToSource(r: Row): Source`。
   - 更新 `ITEM_COLUMNS`：在原有列基础上追加 `src.id AS src_id, src.kind AS src_kind, src.url AS src_url, src.title AS src_title`（或单独定义 `ITEM_FROM` / `ITEM_JOIN` 片段，确保所有用到 `ITEM_COLUMNS` 的地方都加上 `LEFT JOIN sources src ON src.id = i.source_id`）。
   - 在 `rowToItem(r)` 中，对 `kind === 'card'` 的行构造 `source` 字段：
     - 当 `r.src_id` 存在时：`source: { id: r.src_id, kind: r.src_kind === 'chatgpt' ? 'chatgpt' : 'url', url: r.src_url ?? '', title: r.src_title ?? '', ref: r.source_ref ?? null }`；
     - 否则 `source: null`。
2. 检查 `server/src/routes/library.ts`、`server/src/routes/study.ts` 中所有使用 `ITEM_COLUMNS` 或 `rowToItem` 的 SQL，确保 `LEFT JOIN sources src ON src.id = i.source_id` 全部补齐，不出现 `no such column: src.id`。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/routes/library.test.ts server/src/routes/study.test.ts
```
预期：类型检查无报错，原有 `library.test.ts` 与 `study.test.ts` 全部通过。

---

## 第三步：ChatGPT 导入绑定来源（`server/src/routes/io.ts`）

在 `POST /api/import/chatgpt` 中：
1. 请求体新增可选字段 `url?: string`、`title?: string`。
2. 构造本次导入的来源信息：
   - 若 `conversationId` 非空：
     - `rawUrl`：优先用 `typeof body.url === 'string' && body.url.trim() ? cleanSourceUrl(body.url) : ''`，为空则退回 `https://chatgpt.com/c/${conversationId}`。
     - `rawTitle`：优先用 `typeof body.title === 'string' && body.title.trim() ? body.title.trim() : (typeof conv.title === 'string' && conv.title.trim() ? conv.title.trim() : 'ChatGPT 对话')`。
     - 在事务内按 `(kind = 'chatgpt', external_id = conversationId)` upsert `sources`：
       - 若已存在：仅当新 `rawUrl` 非空且比默认链接更具体（或 `body.url` 明确传入）时更新 `url`；仅当 `rawTitle` 非空且 `rawTitle !== 'ChatGPT 对话'` 时更新 `title`；始终更新 `updated_at = now`。
       - 若不存在：用 `newId()` 插入 `sources`。
3. 导入每条消息时：
   - 新建卡片：`INSERT INTO items` 写入 `source_id = sourceId`、`source_ref = msg.id`。
   - 已有存活卡片（无论 `updated` 还是 `skipped`）：若该卡片当前 `source_id` 为空，或需要同步 `source_id`/`source_ref`，更新 `UPDATE items SET source_id = ?, source_ref = ? WHERE id = ?`（不修改 `front`，不破坏编辑保护逻辑）。

检查命令：
```sh
npx vitest run server/src/routes/chatgpt.test.ts server/src/routes/io.test.ts
```
预期：全部通过。

---

## 第四步：卡片增改复制与来源管理接口（`server/src/routes/library.ts`）

1. **来源辅助函数**（可在 `library.ts` 内部实现）：
   - `resolveSourceId(db, now, input: { sourceUrl?: string | null; sourceTitle?: string | null; sourceId?: string | null }): string | null | undefined`
     - 当 `sourceUrl === undefined && sourceId === undefined` 时返回 `undefined`（表示本次不修改来源）。
     - 当 `sourceId` 为非空字符串时，校验 `sources` 表存在该 id（不存在抛 `badRequest('来源不存在')`），返回 `sourceId`。
     - 当 `sourceUrl === null` 或 `sourceUrl.trim() === ''`（或 `sourceId === null`）时，返回 `null`（清空来源）。
     - 当 `sourceUrl` 为非空字符串时：
       - 先 `const url = cleanSourceUrl(sourceUrl)`；
       - `const cid = parseChatgptConversationId(url)`；
       - 若 `cid` 非空：按 `(kind = 'chatgpt', external_id = cid)` 查找已有记录，存在则复用（若传入了非空 `sourceTitle` 则更新标题和 `updated_at`）；不存在则新建 `kind = 'chatgpt', external_id = cid, url, title = sourceTitle?.trim() || 'ChatGPT 对话'`。
       - 否则：按 `kind = 'url' AND url = ?` 查找已有记录，存在则复用（若传入非空 `sourceTitle` 更新标题和 `updated_at`）；不存在则新建 `kind = 'url', external_id = null, url, title = sourceTitle?.trim() || ''`。
2. **`POST /api/items`**（创建卡片时）：支持可选 `sourceUrl`, `sourceTitle`, `sourceId`, `sourceRef`，落库 `source_id` 与 `source_ref`，返回的 `CardItem` 带完整 `source`。
3. **`PATCH /api/items/:id`**（编辑卡片时）：支持可选 `sourceUrl`, `sourceTitle`, `sourceId`, `sourceRef`；当清空来源（`sourceId === null` 或 `sourceUrl === '' | null`）时同时清空 `source_ref = NULL`；当更换 `source_id` 且未显式传 `sourceRef` 时清空旧 `source_ref = NULL`。
4. **`POST /api/items/:id/duplicate`**：复制卡片时保留 `source_id` 和 `source_ref`。
5. **`GET /api/decks/:id/sources`**：
   - 校验卡片集存在且未删除（否则 404）。
   - 查询该卡片集下 `kind = 'card' AND deleted_at IS NULL AND source_id IS NOT NULL` 的卡片关联到的全部 `sources`，统计 `cardCount = COUNT(i.id)`，按 `src.updated_at DESC, src.id ASC` 排序。
   - 读取 `deck.display_cfg` 中的 `chatgptImports`，对 `kind === 'chatgpt'` 且 `externalId` 命中映射的来源补上 `lastSyncedAt`（否则 `null`）。
   - 返回 `DeckSource[]`。
6. **`PATCH /api/sources/:id`**：
   - 校验来源存在（否则 404）。
   - 请求体 `{ title?: string; url?: string }`：
     - 若传 `url`：经 `cleanSourceUrl` 后不可为空（为空抛 `badRequest('链接不能为空')`）；若能解析出新的 ChatGPT `conversationId` 可同步更新 `url`（不冲突时更新）。
     - 若传 `title`：trim 后保存（允许空串）。
     - 更新 `updated_at = ctx.now()`，返回更新后的 `Source`。

---

## 第五步：编写完整测试并全量验收（`server/src/routes/sources.test.ts`）

编写 `server/src/routes/sources.test.ts`，至少覆盖以下场景：
1. 存量旧库升级回填：构造只有旧 `items` 列和 `decks.display_cfg.chatgptImports` 的内存/临时数据库，再次 `openDb` 后自动补列、生成 `sources` 记录并回填 `items.source_id` 与 `source_ref`，再次打开幂等。
2. `POST /api/import/chatgpt` 传入 `url`（含 `?bnki_msg=xxx`）与 `title` 时：存入干净 `url` 与真实 `title`，所有导入卡片带 `source`（含 `ref = messageId`），重复导入复用同一条 `source` 不重复建行。
3. `GET /api/decks/:id/sources` 返回正确的 `cardCount` 与 `lastSyncedAt`；删除或移动卡片后 `cardCount` 实时变化；跨 Deck 移动卡片后 `card.source` 不丢失。
4. `PATCH /api/sources/:id` 修改标题/链接后，关联卡片重新读取立刻反映新标题与新链接。
5. `POST /api/items`、`PATCH /api/items/:id`、`POST /api/items/:id/duplicate` 手动设置普通 URL / ChatGPT URL、清空来源、复制卡片保留来源。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/routes/sources.test.ts server/src/routes/chatgpt.test.ts server/src/routes/library.test.ts server/src/routes/study.test.ts server/src/routes/io.test.ts
```
预期：类型检查通过，所有测试全部通过。
