# 任务 t29-qa-merge-extension：Chrome 扩展侧边栏问答合卡与单条微调

本任务按 `docs/contracts.md` 第 9.5 节升级 Chrome 扩展侧边栏（`extension/`），支持：
1. 「问答合卡」开关（默认开启，持久化）与分析状态徽章（`规则切分` / `AI 校对中…` / `✦ AI 已校对`）；
2. 打开会话先用本地纯规则 0ms 标注，后台异步调 `POST /api/import/chatgpt/analyze` 刷新未被手动覆盖的条目；
3. 消息行可点击标签单条切换「合入上卡背面 / 独立成卡 / 流程词·跳过」以及开关 AI 开头评价剥离；
4. 保存时传 `qaMerge` 与最终 `plan`，并正确汇总预计生成卡片数与增量状态。

## 允许改动的文件

- `extension/lib.js`
- `extension/lib.test.mjs`
- `extension/sidepanel.html`
- `extension/sidepanel.css`
- `extension/sidepanel.js`

不要修改 `shared/`、`server/`、`web/`、`data/`、`package.json`。

---

## 第一步：在 `extension/lib.js` 实现纯逻辑规则规划与覆盖合并

在 `extension/lib.js` 中新增并导出以下纯函数（保持零 DOM / 零 `chrome.*` 依赖）：

1. **`isCommandMessage(text)`**
   - 与服务端规则一致：trim 后为空或匹配常见流程短语（`开始/继续/继续吧/好/好的/好呀/嗯/嗯嗯/明白/明白了/懂了/了解/知道了/收到/下一题/下一个/下一步/进入下一步/开始吧/行/可以/没问题/ok/okay/yes/go/start/next/continue` 及末尾标点）返回 `true`。

2. **`findRuleEvalEndLine(text)`**
   - 逐行扫描（跳过围栏代码块 ` ``` ` / `~~~` 与顶层未闭合 DIL 块标签 `<box|card|svg|grid|row|column|table|list|blockquote|chart|mermaid>`），找到第一个匹配 `/^#{1,3}\s+\S/` 的行号 `headingIdx`；若 `headingIdx > 0` 且前后两段 trim 后均非空，返回 `headingIdx - 1`，否则返回 `null`。

3. **`planMessagesByRules(messages)`**
   - 输入 `extractConversationMessages` 返回的数组，输出与服务端一致的 `ChatgptPlanItem[]`：
     - 首条 `user`：`{ messageId, role: 'user', action: 'card', reason: 'opening' }`；
     - 流程词 `user`：`{ messageId, role: 'user', action: 'skip', reason: 'command' }`；
     - 无前序 AI、或前序 AI 末尾 500 字不含提问信号（`？`/`?`/`思考题`/`基础诊断`/`理解检查`/`小练习`/`下一道题`/`再确认一下`）、或用户文本 trim 后长度 ≥ 120 且含问号：`{ messageId, role: 'user', action: 'card', reason: 'question' }`；
     - 其余 `user`：`{ messageId, role: 'user', action: 'merge_to_prev', reason: 'answer', targetAssistantId: prevAi.id }`；
     - `assistant`：若紧跟一条 `merge_to_prev` 的 `user`，计算 `evalEndLine = findRuleEvalEndLine(msg.text)` 及 80 字 `evalSnippet`；否则 `evalEndLine = null`。

4. **`resolveMessagePlan(messages, basePlan, overrides)`**
   - `basePlan`: 规则或 `/api/import/chatgpt/analyze` 返回的 `ChatgptPlanItem[]`；
   - `overrides`: `Map` 或普通对象，按 `messageId` 记录用户手动覆盖：
     - 对 `user`：`{ action: 'merge_to_prev' | 'card' | 'skip' }`；
     - 对 `assistant`：`{ disableEvalSplit: boolean }`（为 `true` 时把 `evalEndLine` 强制置 `null`、`evalSnippet` 置空）。
   - 合并后保证一致性：
     - 若某条 `user` 被手动改为 `merge_to_prev`，自动绑定最近前序 `assistant.id`（若前面没有 `assistant` 则退回 `card`）；
     - 若某条 `user` 被手动改为 `card` 或 `skip`，紧随其后的 `assistant` 若没有其它指向前序 AI 的 `merge_to_prev` 用户消息，则该 `assistant` 的 `evalEndLine` 置为 `null`；反之若某条 `user` 被手动改为 `merge_to_prev` 且紧随其后的 `assistant` 未禁用拆分、原本 `evalEndLine == null`，尝试用 `findRuleEvalEndLine` 补算评价段。
   - 返回新的规范化 `ChatgptPlanItem[]`（不修改入参）。

5. **`computeQaMergeSummary(messages, selectedIds, savedIds, resolvedPlan, qaMerge)`**
   - 在 `computeSelectionSummary` 基础上补充：
     - `unsavedSelectableTotal`：`qaMerge` 开启时统计未保存且 `action !== 'skip'` 的消息数；关闭时等同 `unsavedTotal`；
     - `mergedUserSelectedCount`：已选中且 `qaMerge` 开启时 `action === 'merge_to_prev'` 的用户消息数；
     - `estimatedCards`：预计产生/更新的卡片数（`qaMerge` 关闭时等于 `selectedCount`；开启时等于已选中 `action === 'card'` 的消息数 + 仅因增量合入而已存在目标 AI 的去重计数，简化为已选中且 `action === 'card'` 的数量加上目标 AI 未被选中的合并目标去重数）。

6. 在 `extension/lib.test.mjs` 补充完整单测，覆盖 `isCommandMessage`、`findRuleEvalEndLine`、`planMessagesByRules`、`resolveMessagePlan`（含手动切换与联动更新 `evalEndLine`）与 `computeQaMergeSummary`。

检查命令：
```sh
node --test extension/lib.test.mjs
```
预期：全部测试通过。

---

## 第二步：更新侧边栏 HTML / CSS / JS（`extension/sidepanel.html`、`sidepanel.css`、`sidepanel.js`）

1. **`extension/sidepanel.html` & `extension/sidepanel.css`**：
   - 在 `.filter-bar` 的 `.quick-row` 下方（或目标区底部）新增一行紧凑的「问答合卡」控制栏 `.qa-bar`：
     - 左侧勾选开关 `<label class="qa-toggle"><input type="checkbox" id="qaMergeCb" checked /><span>问答合卡</span></label>`（title 说明：将用户回答与下一条 AI 评价合并到上一张卡片背面）；
     - 右侧状态徽章 `<span class="analyze-pill" id="analyzePill">规则切分</span>`（支持 `loading` / `llm` / `rule` 三种样式）。
   - 为消息行里的合卡操作标签与评价剥离提示补充简洁样式（兼容浅色与深色 CSS 变量）：
     - `.plan-pill`（可点击小胶囊按钮，区分 `.merge` 蓝色、`.card` 灰色、`.skip` 浅灰删除线感）；
     - `.eval-hint`（AI 消息底部一行浅色小提示 `✂ 开头评价归入 #N 背面：“…”`，可点击切换启用/关闭，关闭时显示 `.off` 灰态 `已关闭评价剥离（点击恢复）`）。

2. **`extension/sidepanel.js`**：
   - 新增状态字段：
     - `QA_MERGE_KEY = 'bnkiQaMerge'`（读取 `chrome.storage.local`，默认 `true`）；
     - `state.qaMerge = true`；
     - `state.basePlan = []`（规则或 LLM 产出的基准计划）；
     - `state.planSource = 'rule'`（`'rule' | 'loading' | 'llm'`）；
     - `state.planWarning = ''`；
     - `state.planOverrides = new Map()`（`messageId -> override`，切换会话或点刷新时清空）；
     - `state.analyzeSeq = 0`（请求序号防竞态：旧会话的异步分析返回时自动丢弃）。
   - 新增辅助 `resolvedPlan()`：返回 `resolveMessagePlan(state.messages, state.basePlan, state.planOverrides)`。
   - 会话加载完（`loadSession` 拿到 `state.messages` 后）：
     1. 立刻执行 `state.basePlan = planMessagesByRules(state.messages)`、`state.planSource = 'rule'`、`state.planOverrides.clear()`；
     2. 自动初始勾选（若有未保存项）：当 `state.qaMerge` 开启时，跳过 `action === 'skip'` 的消息；
     3. 若 `state.qaMerge && state.online && state.conversation && state.messages.length > 0`，触发后台异步 `runAnalyzeInBackground()`：
        - 置 `state.planSource = 'loading'` 并刷新状态徽章；
        - 调用 `POST /api/import/chatgpt/analyze`（`{ conversation: state.conversation }`）；
        - 校验 `seq === state.analyzeSeq` 后，把 `res.items` 写入 `state.basePlan`，`state.planSource = res.source === 'llm' ? 'llm' : 'rule'`，`state.planWarning = res.warning || ''`；
        - 注意：只对**没有被用户手动点击覆盖、且没有被用户手动改过勾选**的 `skip` 项同步取消勾选（或者保持用户当前选择不乱动，仅当刚进入尚未手动改动时把新判为 `skip` 的取消勾选）；绝不覆盖 `state.planOverrides` 中的任何条目；
        - 失败时静默保持 `state.planSource = 'rule'`，不影响用户继续操作。
   - **快捷勾选适配**：
     - 「只选新增」：当 `state.qaMerge` 开启时，只选 `!saved && action !== 'skip'`；
     - 「全选」：当 `state.qaMerge` 开启时，勾选可见项中 `action !== 'skip'` 的消息（若已全选则全部取消）；
     - 「仅 AI」：保持不变，仍勾选未保存的 AI 消息。
   - **消息列表渲染与单条微调**：
     - 当 `state.qaMerge` 开启时，每条消息通过 `resolvedPlan()` 找到对应的 `planItem`：
       - 用户消息显示可点击 `<button class="plan-pill ...">`：
         - `merge_to_prev`：显示 `↳ 合入 #${targetIndex} 背面`
         - `card`：显示 `开场·独立成卡`（`opening`）或 `独立成卡`
         - `skip`：显示 `流程词·跳过`
         - 点击该按钮（`event.stopPropagation()`）按 `merge_to_prev -> card -> skip -> merge_to_prev` 循环（若前面没有 AI 消息则在 `card <-> skip` 间切换），写入 `state.planOverrides`：切到 `skip` 时自动从 `state.selectedIds` 移除，从 `skip` 切出时自动加入 `state.selectedIds`。
       - AI 消息若存在前序 `merge_to_prev` 且（`planItem.evalEndLine != null` 或用户手动禁用了它的拆分）：
         - 显示可点击 `<button class="eval-hint ...">`：
           - 开启态：`✂ 开头评价归入 #${prevAiIndex} 背面${snippet ? `：“${snippet}”` : ''}`
           - 关闭态：`✂ 评价保留在正面（点击恢复剥离）`
         - 点击该按钮（`event.stopPropagation()`）切换 `state.planOverrides` 中该 AI 消息的 `disableEvalSplit`。
   - **底部统计与保存流程（`runSave`）**：
     - 底部摘要用 `computeQaMergeSummary`，开启「问答合卡」时清楚显示如 `已选 X 条（含 Y 条回答合并）`；
     - 组装 `POST /api/import/chatgpt` 请求体时，传入 `qaMerge: state.qaMerge`，且当 `state.qaMerge` 为 `true` 时传入 `plan: resolvedPlan()`；
     - 图示采集仍仅采集已选中的 `assistant` 消息（`aiIds`）。

检查命令：
```sh
node --test extension/lib.test.mjs && node --check extension/lib.js && node --check extension/sidepanel.js && node --check extension/content.js && node --check extension/background.js
```
预期：全部单测通过且语法检查无报错。
