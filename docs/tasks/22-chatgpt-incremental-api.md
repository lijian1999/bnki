# 任务 22：ChatGPT 全量/增量导入服务端接口与目录插入

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 3.3 节和第 7.1 节）。本任务只改这些文件：
- `server/src/import/chatgpt.ts`
- `server/src/routes/io.ts`
- `server/src/routes/chatgpt.test.ts`

不要改别的文件（不要改 `shared/`、`web/`、`extension/`、`scripts/`）。git 提交由编排者处理。

## 背景

`POST /api/import/chatgpt` 目前每次都会全量导入整段对话的所有 AI 回答，且追加到卡片集末尾，`decks.display_cfg.chatgptImport` 也只记录单段会话。现在需要扩展为支持按 `messageIds` 增量导入（同时允许选中用户消息与 AI 回答）、支持插入到指定目录（`sectionId`）末尾、支持同一卡片集记录多段会话映射，并新增 `GET /api/import/chatgpt/status` 供客户端查询已保存状态。所有改动必须对旧调用方保持 100% 向后兼容。

## 第一步：在 `server/src/import/chatgpt.ts` 中支持按 `messageIds` 选消息与用户消息渲染

1. 保留现有 `selectAssistantMessages(conversation: unknown): ChatgptMessage[]` 行为不变。
2. 抽取主线提取逻辑并新增导出函数：
   ```ts
   export function selectConversationMessages(conversation: unknown, messageIds?: string[]): ChatgptMessage[];
   ```
   - 当 `messageIds` 未传（`undefined`）时，行为与 `selectAssistantMessages(conversation)` 完全一致（只返回全部 AI 回答）。
   - 当 `messageIds` 传入数组时：
     - 从会话主线（`conv.messages`、`conv.assistant_messages`，或 `conv.mapping` 从 `conv.current_node` 沿 `parent` 回溯再反转正序；无有效 `current_node` 时退回 `Object.values(mapping)`）中按时间正序遍历；
     - 跳过 `metadata.is_visually_hidden_from_conversation === true` 的消息；
     - 允许 `role === 'assistant'` 或 `role === 'user'`，且 `contentType === 'text'`（或 `assistant_messages` 条目），且 `text.trim()` 非空；
     - 只保留 `id` 在 `messageIds` 集合中的消息（按会话原本的时间顺序返回，不按 `messageIds` 参数乱序）。
3. 新增导出函数：
   ```ts
   export function renderUserMessageMarkdown(text: string): string;
   ```
   - 统一把 `\r\n` 和 `\r` 转为 `\n`，去掉首尾空白；不走 DIL 解析，原样保留用户输入的 Markdown/纯文本。

```sh
npx tsc -p server --noEmit
```

应无输出、退出码为 0。

## 第二步：在 `server/src/routes/io.ts` 中新增状态查询接口并扩展 `POST /api/import/chatgpt`

严格按 `docs/contracts.md` §7.1 实现：

1. **多会话映射读写辅助函数**（存在 `decks.display_cfg` 中）：
   - 类型定义：
     ```ts
     type CardMeta = { cardId: string; frontHash: string };
     interface ChatgptConvMeta {
       cards: Record<string, string | CardMeta>;
       lastSectionId?: string | null;
       lastSyncedAt?: number | null;
     }
     ```
   - 读取 `readConvMeta(displayCfg, conversationId)`：
     - 优先读取 `displayCfg.chatgptImports?.[conversationId]`；
     - 若不存在，回退兼容旧字段 `displayCfg.chatgptImport`（仅当 `displayCfg.chatgptImport.conversationId === conversationId` 时读取其 `cards`）。
   - 写入 `writeConvMeta(displayCfg, conversationId, convMeta)`：
     - 写入 `displayCfg.chatgptImports[conversationId] = convMeta`；
     - 如果原来存在旧字段 `displayCfg.chatgptImport` 且其 `conversationId` 非空且不在 `chatgptImports` 里，顺手把它也保留/迁入 `chatgptImports[old.conversationId]`，确保同一卡片集里不同会话的记录互不覆盖；
     - 同时更新 `displayCfg.chatgptImport = { conversationId, cards: convMeta.cards }` 保持对只读旧字段代码的兼容。

2. **新增 `GET /api/import/chatgpt/status`**：
   - 查询参数：`deckId`、`conversationId`。
   - 校验：任一缺失或为空字符串返回 400；卡片集不存在或 `deleted_at IS NOT NULL` 返回 404。
   - 从 `readConvMeta` 拿到该会话的 `cards`、`lastSectionId`、`lastSyncedAt`：
     - 对 `cards` 中的每一条 `messageId -> cardId`，查询 `items` 表确认该卡片仍属于本 `deckId` 且 `kind = 'card'` 且 `deleted_at IS NULL`，只把仍存活的 `messageId` 放进 `savedMessageIds`（字符串数组）；
     - 若 `lastSectionId` 非空，校验该目录仍属于本 `deckId` 且 `kind = 'section'` 且 `deleted_at IS NULL`，否则置为 `null`；
     - 返回 `{ deckId, conversationId, savedMessageIds, lastSectionId, lastSyncedAt: meta?.lastSyncedAt ?? null }`。

3. **扩展 `POST /api/import/chatgpt`**：
   - 请求体字段新增可选 `messageIds?: string[]` 与 `sectionId?: string | null`：
     - 若传了 `messageIds`：校验必须是数组、所有元素为非空字符串且长度 > 0（空数组返回 400 `请选择至少一条消息`，类型不对返回 400 `messageIds 必须是字符串数组`）。
     - 若传了 `sectionId` 且不为 `null` / `undefined` / `''`：校验该条目存在于 `deckId`、且 `kind = 'section'` 且 `deleted_at IS NULL`（否则返回 400 `目录不存在`）。
   - 消息选择：
     - 未传 `messageIds`：沿用 `selectAssistantMessages(conv)`（找不到时 400 `没有找到 AI 回答`）；
     - 传了 `messageIds`：调用 `selectConversationMessages(conv, messageIds)`（找不到时 400 `没有找到匹配的消息`）。
   - 目录块末尾插入位置计算：
     - 先确定本次将要新建的卡片数量 `newCount`（或在事务中预判哪些消息是新建、哪些是已存在原地更新）。
     - 若 `sectionId` 未指定或为 `null` / `''`：沿用卡片集末尾追加（`maxPos + 1, maxPos + 2, ...`）。
     - 若指定了有效的 `sectionId`：
       - 按 `ORDER BY position, id` 查出该卡片集全部未删除条目 `items`；
       - 找到目标目录索引 `targetIdx` 及其 `level`（默认 1）；
       - 从 `targetIdx + 1` 向后扫描，找到第一个 `kind === 'section' && (level ?? 1) <= targetLevel` 的索引 `boundaryIdx`；
       - 目录块末尾项 `anchor = items[boundaryIdx - 1]`（若无后继边界则是 `items[items.length - 1]`），边界项 `next = boundaryIdx < items.length ? items[boundaryIdx] : null`；
       - 若 `next` 存在且 `next.position > anchor.position`：把区间 `(anchor.position, next.position)` 均匀分成 `newCount + 1` 段，第 `k` 张新卡（`k = 1..newCount`）位置为 `anchor.position + (next.position - anchor.position) * k / (newCount + 1)`；如果区间差值过小（`<= 1e-6`），先把整个卡片集未删除条目的 `position` 按现有顺序重编号为 `1, 2, 3, ...` 再切分；
       - 若 `next` 不存在（目标目录在卡片集末尾）：从 `anchor.position + 1` 依次递增。
   - 渲染与入库：
     - `msg.role === 'user'`：用 `renderUserMessageMarkdown(msg.text)` 得到 `markdown`，不消耗 `imagesByMessage`，不计入 `issues` 异常；
     - `msg.role === 'assistant'`：沿用 `renderAnswerMarkdownWithImages(...)` 与 `reports` 体检统计；
     - 已存在映射且卡片未删除：沿用编辑保护（`row.front !== markdown && (storedHash === null || frontHash(row.front) === storedHash)` 才 `UPDATE` 并记 `edit_logs('update')`，`updated++`，否则 `skipped++`），不改变 `position`；
     - 新建卡片：按上面算出的位置插入并记 `edit_logs('create')`，`created++`；
     - 事务末尾更新 `writeConvMeta(displayCfg, conversationId, { cards: existing, lastSectionId: targetSectionId ?? prevMeta?.lastSectionId ?? null, lastSyncedAt: now })`。
   - 返回对象在原有字段基础上增加 `created`、`updated`、`skipped`：
     `{ cards, created, updated, skipped, media, fallback, widgets: widgetHashes.size, mismatch, issues, reports }`。

```sh
npx vitest run server/src/routes/chatgpt.test.ts
```

应全部通过。

## 第三步：在 `server/src/routes/chatgpt.test.ts` 中补充完整测试

保留全部已有测试不删改，新增以下测试用例：

1. **状态查询 `GET /api/import/chatgpt/status`**：
   - 未导入过时返回 `savedMessageIds: []`, `lastSectionId: null`, `lastSyncedAt: null`；
   - 导入后返回已保存的 `messageId`、`lastSectionId` 与 `lastSyncedAt`；
   - 软删除其中一张卡片和目标目录后，再次查询会自动剔除已删卡片的 `messageId` 且 `lastSectionId` 变为 `null`；
   - 兼容只有旧字段 `displayCfg.chatgptImport`（无 `chatgptImports`）的卡片集；
   - 缺少 `deckId` / `conversationId` 返回 400，卡片集不存在返回 404。
2. **按 `messageIds` 增量导入（同时包含用户消息与 AI 回答）**：
   - 只导入指定的 1 条用户消息和 1 条 AI 回答，卡片数精确为 2（`created: 2, updated: 0, skipped: 0`），顺序与对话一致；用户消息原文完整保留，AI 回答正常提取 `.widget.json`；
   - 传入空数组 `messageIds: []` 返回 400；
   - 后续补充提问后，只传新增的 `messageIds` 增量导入，之前已导入卡片不受影响且 `GET /api/import/chatgpt/status` 返回累计的全部 `savedMessageIds`。
3. **指定 `sectionId` 插入目录块末尾（含嵌套子目录边界）**：
   - 卡片集已有：`H1 第一章` → `旧卡 A` → `H2 1.1 子节` → `旧卡 B` → `H1 第二章` → `旧卡 C`；
   - 指定 `sectionId = H1 第一章` 导入 2 张新卡：断言按 `position` 排序后，2 张新卡位于 `旧卡 B` 之后、`H1 第二章` 之前；
   - 指定 `sectionId = H2 1.1 子节` 再增量导入 1 张新卡：断言位于 `H2 1.1 子节` 内末尾；
   - 传入不存在或已删除的 `sectionId` 返回 400。
4. **重复勾选已有消息与编辑保护**：
   - 重复导入未改动的消息：`created: 0, updated: 0, skipped: 1`；
   - 内容变化且未被用户编辑过：原地更新（`updated: 1`）且 `position` 不变；
   - 用户手动修改过卡片 `front`：不被覆盖（`skipped: 1`）。
5. **同一卡片集导入多段不同会话**：
   - 先导入 `conv-A`，再导入 `conv-B`，查询 `conv-A` 和 `conv-B` 的 status 均完整保留各自的 `savedMessageIds`，互不覆盖。

## 最后一步：收尾检查

```sh
npx vitest run server/src/routes/chatgpt.test.ts server/src/routes/chatgpt.fixtures.test.ts server/src/routes/io.test.ts
npx tsc -p server --noEmit
```

通过的标准：
- 上述全部 Vitest 测试 100% 通过，0 失败、0 跳过；
- `npx tsc -p server --noEmit` 无报错；
- 未改动允许列表之外的文件。

全部通过后最后一行输出 `DONE`。
