# 任务 t27-qa-merge-server：服务端本地 LLM 设置、切分分析引擎与 ChatGPT 问答合卡导入

本任务按 `docs/contracts.md` 第 9 节（9.1–9.3）实现：
1. `Settings` 4 个 LLM 字段的校验与 `POST /api/settings/llm/test` 连通性测试；
2. 规则 + 本地 LLM 切分引擎 `server/src/import/chatgptPair.ts` 及无损双段渲染；
3. `POST /api/import/chatgpt/analyze` 与 `POST /api/import/chatgpt` 的 `qaMerge` / `plan` 问答合卡、老卡升级与 `GET /api/import/chatgpt/status` 兼容。

## 允许改动的文件

- `server/src/settings.ts`
- `server/src/routes/settings.ts`
- `server/src/routes/settings.test.ts`
- `server/src/import/chatgpt.ts`
- 新增：`server/src/import/chatgptPair.ts`
- 新增：`server/src/import/chatgptPair.test.ts`
- `server/src/routes/io.ts`
- `server/src/routes/chatgpt.test.ts`

不要修改 `shared/`、`web/`、`extension/`、`data/`、`package.json`。

---

## 第一步：LLM 设置校验与连通性测试接口（`server/src/settings.ts`、`server/src/routes/settings.ts`）

1. 在 `server/src/settings.ts` 的 `putSettings` 中：
   - 已有逻辑会检查 `k in DEFAULT_SETTINGS` 和 `typeof v !== typeof DEFAULT_SETTINGS[k]`，天然支持 `llmEnabled`（boolean）、`llmBaseUrl` / `llmModel` / `llmApiKey`（string）。
   - 对 `llmBaseUrl`：写入前 `trim()`；若非空且不匹配 `/^https?:\/\//i`，抛出 `badRequest('llmBaseUrl 必须以 http:// 或 https:// 开头')`。
   - 对 `llmModel`：写入前 `trim()`。
   - 对 `llmApiKey`：按字符串原样保存（允许空串）。
2. 在 `server/src/routes/settings.ts` 中新增 `POST /api/settings/llm/test`：
   - 请求体可选 `{ llmBaseUrl?: string; llmModel?: string; llmApiKey?: string }`。
   - 读取当前 `getSettings(ctx.db, ctx.dataDir)`，用请求体中传入的同名字符串字段覆盖（均 `trim()`，其中 `llmApiKey` 不强制非空）。
   - 若 `baseUrl` 或 `model` 为空，抛出 `badRequest('请先填写接口地址与模型名称')`；若 `baseUrl` 不以 `http://` 或 `https://` 开头，抛出 `badRequest('llmBaseUrl 必须以 http:// 或 https:// 开头')`。
   - 使用全局 `fetch`（通过 `AbortController` 设 15 秒超时）向 `${baseUrl.replace(/\/+$/, '')}/chat/completions` 发送 POST JSON：
     ```json
     {
       "model": "<model>",
       "messages": [{ "role": "user", "content": "Reply OK" }],
       "max_tokens": 256,
       "temperature": 0,
       "stream": false
     }
     ```
     若 `apiKey` 非空，附带 `Authorization: Bearer ${apiKey}` 请求头。
   - 记录耗时 `latencyMs = Date.now() - t0`。
   - 响应 `res.ok` 且解析 JSON 后 `choices?.[0]?.message` 存在、且 `typeof msg.content === 'string' && msg.content.trim().length > 0` 或 `typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim().length > 0` 时，返回 `{ ok: true, latencyMs, model }`。
   - 否则（HTTP 非 2xx、超时、网络错误、响应结构不合法），不抛 500，返回 HTTP 200 `{ ok: false, error: '<简洁中文错误说明>' }`。
3. 在 `server/src/routes/settings.test.ts` 补充测试：
   - 默认设置包含 `llmEnabled: false, llmBaseUrl: '', llmModel: '', llmApiKey: ''`；
   - `PUT /api/settings` 可正常更新这 4 个字段，且非法 `llmBaseUrl`（如 `'ftp://x'`）返回 400；
   - `POST /api/settings/llm/test`（用 `vi.stubGlobal('fetch', ...)` mock）：
     - 缺地址/模型返回 400；
     - mock 返回正常 `content` 时返回 `{ ok: true, latencyMs, model }`；
     - mock 返回仅 `reasoning_content`（推理模型特性）时也返回 `{ ok: true, ... }`；
     - mock 返回 HTTP 500 或抛网络异常时返回 HTTP 200 `{ ok: false, error }`。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/routes/settings.test.ts
```
预期：类型检查无报错，测试全部通过。

---

## 第二步：扩展 `chatgpt.ts` 支持全量主线提取与共享截图队列（`server/src/import/chatgpt.ts`）

仅做最小增量扩展，不改变任何既有函数行为：
1. 新增导出 `selectAllConversationMessages(conversation: unknown): ChatgptMessage[]`：
   - 复用 `extractMainline(conv)` + `normalizeMessage(item)`，按时间正序返回全部可见非空的 `user` 与 `assistant` 消息（兼容 `conv.assistant_messages` 离线格式）。
2. 在 `RenderWithImagesOptions` 新增可选字段 `imagePool?: Map<string, CapturedImage[]>`，并新增导出 `buildImagePool(images: CapturedImage[]): Map<string, CapturedImage[]>`：
   - `buildImagePool` 将 `images` 按 `domIndex` 升序并按 `type` 分组返回 `Map`。
   - 在 `renderAnswerMarkdownWithImages` 中：若 `opts.imagePool` 存在，直接从 `opts.imagePool` 消费截图（`opts.imagePool.get(type)?.shift()`）；否则沿用原有逻辑自己构建 `byType`。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/routes/chatgpt.test.ts server/src/routes/chatgpt.fixtures.test.ts
```
预期：类型检查无报错，既有 ChatGPT 导入和 fixture 测试全部通过。

---

## 第三步：实现切分分析与无损双段渲染模块（`server/src/import/chatgptPair.ts` + `chatgptPair.test.ts`）

创建 `server/src/import/chatgptPair.ts`，导出以下类型与函数（类型从 `@bnki/shared` 导入 `ChatgptPlanItem`、`ChatgptAnalyzeResult`、`ChatgptMessageAction`、`ChatgptMessageReason`）：

1. **`isCommandUserMessage(text: string): boolean`**
   - 去除首尾空白后为空或匹配纯流程指令（大小写不敏感）：
     `^(?:开始|继续|继续吧|好|好的|好呀|嗯|嗯嗯|明白|明白了|懂了|了解|知道了|收到|下一题|下一个|下一步|进入下一步|开始吧|行|可以|没问题|ok|okay|yes|go|start|next|continue)[。！!~～.,，\s]*$`
   - 返回 `true`。

2. **`hasTrailingQuestion(text: string): boolean`**
   - 取 `text` 规范化换行后的末尾（例如最后 500 字符），若包含 `？` 或 `?`，或包含 `思考题` / `基础诊断` / `理解检查` / `小练习` / `下一道题` / `再确认一下` 之一，返回 `true`。

3. **`findRuleEvalEndLine(text: string): number | null`**
   - 按 `\r?\n` 拆行。
   - 逐行扫描，维护两个状态：
     - `fence`：围栏代码块（` ``` ` 或 `~~~`）内不认标题；
     - `dilDepth`：顶层 DIL 块标签深度（遇到 `<(box|card|svg|grid|row|column|table|list|blockquote|chart|mermaid)\b` 且非自闭合 `/>` 且本行未闭合时深度 +1，遇到对应 `</tag>` 时 -1）。
   - 找到**第一个**在 `fence === null && dilDepth === 0` 下匹配 `/^#{1,3}\s+\S/` 的行号 `headingIdx`：
     - 若 `headingIdx <= 0`，返回 `null`（开头就是标题，无评价段）。
     - 若 `lines.slice(0, headingIdx).join('\n').trim()` 为空，返回 `null`。
     - 若 `lines.slice(headingIdx).join('\n').trim()` 为空，返回 `null`。
     - 否则返回 `headingIdx - 1`。

4. **`makeEvalSnippet(text: string, evalEndLine: number | null | undefined): string | undefined`**
   - 若 `evalEndLine == null || evalEndLine < 0`，返回 `undefined`。
   - 取 `0..evalEndLine` 行拼接，去掉 DIL 标签与常见 Markdown 符号（`**`, `` ` ``, `#`, `>`），折叠连续空白，截断到 80 字；非空返回该串，否则 `undefined`。

5. **`analyzeConversationByRules(messages: ChatgptMessage[]): ChatgptPlanItem[]`**
   - 按正序遍历 `messages`，记录 `seenUser`（是否已经遇到过第一条用户消息）与 `lastAssistant: ChatgptMessage | null`、`lastUserAction: ChatgptMessageAction | null`：
     - 若 `msg.role === 'user'`：
       - 若 `!seenUser`：`seenUser = true`，输出 `{ messageId: msg.id, role: 'user', action: 'card', reason: 'opening' }`。
       - 否则若 `isCommandUserMessage(msg.text)`：输出 `{ messageId: msg.id, role: 'user', action: 'skip', reason: 'command' }`。
       - 否则若 `!lastAssistant` 或 `!hasTrailingQuestion(lastAssistant.text)` 或（`msg.text.trim().length >= 120 && /[？?]/.test(msg.text)`）：输出 `{ messageId: msg.id, role: 'user', action: 'card', reason: 'question' }`。
       - 否则：输出 `{ messageId: msg.id, role: 'user', action: 'merge_to_prev', reason: 'answer', targetAssistantId: lastAssistant.id }`。
       - 记录 `lastUserAction = item.action`。
     - 若 `msg.role === 'assistant'`：
       - 若 `lastUserAction === 'merge_to_prev'`：计算 `evalEndLine = findRuleEvalEndLine(msg.text)`，否则 `evalEndLine = null`。
       - 输出 `{ messageId: msg.id, role: 'assistant', action: 'card', reason: 'assistant', evalEndLine, ...(evalSnippet ? { evalSnippet } : {}) }`。
       - 更新 `lastAssistant = msg`，`lastUserAction = null`。

6. **`sanitizeEvalEndLine(text: string, candidate: number | null | undefined): number | null`**
   - 校验给定行号（如 LLM 输出或外部传入）是否安全可切分：
     - 必须是整数且 `0 <= candidate < lines.length - 1`；
     - 切分点 `candidate` 处不能处于未闭合的代码块内、也不能处于未闭合的顶层 DIL 块标签内；
     - 前半段（`0..candidate`）与后半段（`candidate + 1..end`）trim 后均必须非空；
     - 不合法返回 `null`。

7. **`analyzeConversationWithLlm(messages: ChatgptMessage[], cfg: { llmEnabled: boolean; llmBaseUrl: string; llmModel: string; llmApiKey: string }): Promise<ChatgptAnalyzeResult>`**
   - 先算 `ruleItems = analyzeConversationByRules(messages)`。
   - 若 `messages.length === 0` 或 `!cfg.llmEnabled` 或 `!cfg.llmBaseUrl.trim()` 或 `!cfg.llmModel.trim()`，直接返回 `{ source: 'rule', items: ruleItems }`。
   - 构造紧凑提示词：
     - 将每条消息的 DIL 块（`<box>...</box>`、`<card>...</card>`、`<svg>...</svg>`）在发送给 LLM 的摘要文本中保留其外层行号不变、仅把过长内部行压缩或截断单行到 200 字符（**行号必须与原文 `text.split(/\r?\n/)` 的 0-based 行号严格一一对应！** 例如把长块内的每一行都保留行数或只截断单行长度，切忌增删换行导致行号偏移！）。
     - 明确要求 LLM 只返回一个 JSON 对象：`{ "items": [{ "messageId": "...", "action": "card|merge_to_prev|skip", "reason": "opening|answer|question|command|assistant", "evalEndLine": number | null }] }`，绝不改写原文。
     - 系统指令里清晰给出判断标准：
       - 首条用户消息为 `opening`（`card`）；
       - 纯流程控制指令（如“开始”“继续”“懂了”）为 `command`（`skip`）；
       - 用户没有回答上一轮 AI 提问、而是提出新话题/贴新材料追问的为 `question`（`card`），且紧跟其后的 AI `evalEndLine` 必须为 `null`；
       - 用户在回答上一轮 AI 思考题/诊断题（包括答“不清楚”或答错）的为 `answer`（`merge_to_prev`）；
       - 紧跟 `answer` 的 AI 回复若开头是对用户回答的评价/纠偏/答案解析，之后转入下一个新知识点或下一题，`evalEndLine` 填评价解析结束的 0-based 行号；若没有评价或整条不可分，填 `null`。
   - 用全局 `fetch`（30 秒超时，`temperature: 0`, `max_tokens: 4096`, `stream: false`）请求 `${cfg.llmBaseUrl.replace(/\/+$/, '')}/chat/completions`。
   - 从 `choices[0].message.content` 解析 JSON（兼容模型用 ```` ```json ... ``` ```` 包裹的情况）。
   - 将解析结果与 `messages` / `ruleItems` 合并并严格校验：
     - 顺序和长度必须与 `messages` 一致，缺失的条目回退对应 `ruleItem`；
     - `role === 'assistant'` 强制 `action = 'card', reason = 'assistant'`；
     - `role === 'user'` 且 `action === 'merge_to_prev'` 时自动绑定最近的前序 `assistant.id`（若前面没有 `assistant` 则回退 `action = 'card'`）；
     - 只有前一条相邻用户消息最终 `action === 'merge_to_prev'` 的 `assistant` 才允许保留非空 `evalEndLine`，并经 `sanitizeEvalEndLine(msg.text, rawEvalEndLine)` 校验（校验不通过则回退到该条规则值或 `null`）；补全 `evalSnippet`。
   - 成功返回 `{ source: 'llm', items }`；任何异常/超时/HTTP 非 2xx/JSON 解析失败返回 `{ source: 'rule', warning: '<简洁原因>', items: ruleItems }`。

8. **背面拼接与双段渲染辅助函数**：
   - `formatUserAnswerQuote(texts: string[]): string`：
     - 将每条用户回答 `renderUserMessageMarkdown` 后，首行加 `> **我的回答**：`（若单条多行，后续行加 `> `；若多条回答，条与条之间用空行分隔，每条首行均带 `> **我的回答**：` 或合并为一个引用块内分段，保持清晰合法的 Markdown 引用块）。
   - `formatMergedBack(userTexts: string[], evalMarkdown?: string): string`：
     - 将 `formatUserAnswerQuote(userTexts)` 与 trim 后的 `evalMarkdown` 用 `\n\n` 连接；若只有其中之一则直接返回非空那段；都为空返回 `''`。
   - `splitAssistantText(text: string, evalEndLine: number | null | undefined): { evalText: string; mainText: string }`：
     - 先用 `sanitizeEvalEndLine(text, evalEndLine)` 校验；无效时返回 `{ evalText: '', mainText: text }`；
     - 有效时按 `\r?\n` 切分为 `evalText = lines.slice(0, valid + 1).join('\n')` 与 `mainText = lines.slice(valid + 1).join('\n')`。
   - `renderSplitAssistantMarkdown(text: string, evalEndLine: number | null | undefined, images: CapturedImage[], opts: RenderWithImagesOptions)`：
     - 构建共享 `pool = buildImagePool(images)`；
     - 若 `evalText` 非空，先后用 `renderAnswerMarkdownWithImages(evalText, [], { ...opts, imagePool: pool })` 与 `renderAnswerMarkdownWithImages(mainText, [], { ...opts, imagePool: pool })`，合并 `media`、`fallback` 与 `report`（两段数值字段相加，数组字段拼接去重），返回 `{ evalMarkdown, mainMarkdown, media, fallback, report }`；
     - 若 `evalText` 为空，直接单次渲染 `text` 返回 `{ evalMarkdown: '', mainMarkdown: rendered.markdown, media: rendered.media, fallback: rendered.fallback, report: rendered.report }`。

9. 在 `server/src/import/chatgptPair.test.ts` 编写充分的单测：
   - 规则测试：开场白、标准问答+标题切分、答“不知道”无关键词评价（仍正确切分）、长篇中途新提问（不被误合并、下一条 AI 不切分）、流程词（`开始`/`继续`/`OK` 标 `skip`）、代码块内 `# 标题` 不误切、未闭合 `<box>` 内不误切；
   - LLM 引擎测试（mock `fetch`）：正常返回 JSON（含 ```json 包裹）、返回越界或切在代码块内的 `evalEndLine` 被安全修正、网络错误/超时/非 JSON 时静默降级为 `source: 'rule'` 并带 `warning`、未启用或地址为空时不发起 `fetch`；
   - 双段渲染与背面拼接测试：共享 `imagePool` 时前后两段各消费 1 张截图不错位、`formatMergedBack` 格式正确。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/import/chatgptPair.test.ts
```
预期：类型检查无报错，全部单测通过。

---

## 第四步：接入分析路由与问答合卡导入（`server/src/routes/io.ts` + `chatgpt.test.ts`）

1. 在 `server/src/routes/io.ts` 中：
   - 扩展 `CardMeta` 为 `{ cardId: string; frontHash: string; backHash?: string; mergedUserIds?: string[] }`（向后兼容旧 `string` 和 `{ cardId, frontHash }`）。
   - 更新 `GET /api/import/chatgpt/status`：遍历 `cards` 时，若该 `cardId` 对应卡片未删除，除将 `messageId` 加入 `savedMessageIds` 外，若 `typeof entry === 'object' && Array.isArray(entry.mergedUserIds)`，把其中所有 `uid` 一并去重加入 `savedMessageIds`。
   - 新增 `POST /api/import/chatgpt/analyze`：
     - 校验 `body.conversation` 为非空对象（否则 400 `conversation 必填`）。
     - 调用 `selectAllConversationMessages(body.conversation)` 拿到全量主线消息，读取当前 `getSettings(ctx.db, ctx.dataDir)`，调用 `analyzeConversationWithLlm(messages, settings)` 并返回结果。
   - 扩展 `POST /api/import/chatgpt`：
     - 请求体新增可选字段 `qaMerge?: boolean`、`plan?: ChatgptPlanItem[]`。
     - 当 `qaMerge !== true` 时：**完全保持既有代码路径不变**，确保向后兼容 100% 无回归。
     - 当 `qaMerge === true` 时：
       1. 取全量主线消息 `allMessages = selectAllConversationMessages(conv)`，若 `messageIds !== undefined` 则 `selectedSet = new Set(messageIds)`，否则 `selectedSet = new Set(allMessages.map((m) => m.id))`。
       2. 取 `planItems`：若请求体传入了有效数组 `plan`，按 `messageId` 建索引并对缺失项补规则默认值；否则直接用 `analyzeConversationByRules(allMessages)`。
       3. 先查清 `existing` 中当前所有在目标 `deckId` 下未软删除的存活卡片（`SELECT id, card_type, front, back, source_id, source_ref FROM items WHERE id = ? AND deck_id = ? AND kind = 'card' AND deleted_at IS NULL`）。
       4. 组装待处理的卡片操作列表（遵循 `docs/contracts.md` §9.3.2）：
          - 找出每个目标 AI 消息 `targetId` 收集到的、且在 `selectedSet` 中 `action === 'merge_to_prev'` 的用户消息列表 `mergedUsers`；
          - 若 `targetId` 既不在 `selectedSet` 中，又不在 `aliveCards` 中：安全降级——这些 `mergedUsers` 改为作为独立 `note` 卡导入，且紧随其后的 `nextA` 不剥离评价段；
          - 若 `targetId` 在 `selectedSet` 中或已在 `aliveCards` 中：
            - 若紧随 `mergedUsers` 之后的下一条 `assistant` 消息 `nextA` 在 `selectedSet` 中且其 `plan` 的 `evalEndLine` 合法，则对 `nextA` 执行双段渲染 `renderSplitAssistantMarkdown`，将 `evalMarkdown` 归入 `targetId` 的背面，`mainMarkdown` 留作 `nextA` 的正面；
            - 用 `formatMergedBack(mergedUsers.map(u => u.text), evalMarkdown)` 生成 `targetId` 的背面 `back`；
            - 若 `targetId` 本身在 `selectedSet` 中：按完整卡片处理（新建或更新 `front` + `back` + `card_type = back ? 'qa' : 'note'`）；
            - 若 `targetId` 不在 `selectedSet` 中但在 `aliveCards` 中（增量同步场景）：仅更新已存活老卡的 `back` 与 `card_type = 'qa'`（同样遵守背面编辑保护：`storedBackHash === undefined ? alive.back === '' : frontHash(alive.back) === storedBackHash`；合并更新 `mergedUserIds`）。
          - 对在 `selectedSet` 中且 `action === 'card'` 的用户消息（如开场白、新提问）：作为独立 `note` 卡导入（`front = renderUserMessageMarkdown(msg.text)`, `back = ''`）。
          - 对 `action === 'skip'` 的消息：跳过不建卡。
          - 若最终没有任何待处理卡片操作，抛出 `badRequest('没有可保存的卡片')`。
       5. 复用 `computeInsertPositions`、`sources` upsert、`edit_logs`、`display_cfg` 持久化与体检 `issues/reports` 汇总；返回与既有接口完全一致的响应结构。
2. 在 `server/src/routes/chatgpt.test.ts` 中新增测试组 `describe('ChatGPT 问答合卡（qaMerge）与分析接口', ...)`，覆盖：
   - `POST /api/import/chatgpt/analyze`：默认设置下走规则返回 `source: 'rule'`，正确识别开场白、问答合卡、流程词、长篇新提问及评价切分行；开启 LLM 并 mock `fetch` 时返回 `source: 'llm'`；LLM 失败时降级 `source: 'rule'`；
   - `POST /api/import/chatgpt`（`qaMerge: true`）：
     - 完整多轮对话一次性导入：开场白独立 `note` 卡；问答轮次合成 `qa` 卡（正面为 AI 原文，背面含 `> **我的回答**：` 与下一条 AI 的评价段）；下一张卡正面从 `##` 开始无残留评价；流程词跳过不建卡；中途长篇新提问独立 `note` 卡且其回答不被错切；
     - 增量同步 + 老卡自动升级：第一轮先导入 `[U0, A1]`（`A1` 为 `note` 卡），第二轮仅传新增 `[U2, A3]`（`qaMerge: true`），验证 `A1` 原地升级为 `qa` 并补全背面、`A3` 新建卡正面已裁掉评价段、`GET /api/import/chatgpt/status` 的 `savedMessageIds` 同时包含 `A1`、`U2`、`A3`；
     - 人工编辑保护：手动修改老卡背面后再次同步，不被覆盖且计入 `skipped`；
     - 目标 AI 已软删除时，单独导入用户消息安全降级为独立 `note` 卡、不报错；
     - `qaMerge` 未传或为 `false` 时，保持旧行为逐条建 `note` 卡。

检查命令：
```sh
npx tsc -p server --noEmit && npx vitest run server/src/routes/chatgpt.test.ts server/src/routes/settings.test.ts server/src/import/chatgptPair.test.ts
```
预期：类型检查无报错，全部测试通过。
