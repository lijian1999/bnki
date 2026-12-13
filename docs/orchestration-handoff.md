# 交接：ChatGPT 问答合卡、评价剥离与本地 LLM 智能切分（已完成）

## 完工报告

- **目标逐条核对**：
  1. **接口约定与共享设置（`docs/contracts.md` §9、`shared/src/types.ts`、`shared/src/constants.ts`）**：已完成。`Settings` 新增 `llmEnabled`、`llmBaseUrl`、`llmModel`、`llmApiKey`（默认留空关闭），新增 `ChatgptPlanItem`、`ChatgptAnalyzeResult` 等共享类型。
  2. **服务端切分引擎与问答合卡导入（`t27-qa-merge-server`）**：已完成，改动 `server/src/settings.ts`、`server/src/routes/settings.ts`、`server/src/import/chatgpt.ts`、`server/src/import/chatgptPair.ts`（新增）、`server/src/routes/io.ts` 及配套单测：
     - `PUT /api/settings` 校验 4 个 LLM 字段；新增 `POST /api/settings/llm/test` 测试 OpenAI 兼容接口连通性（兼容仅返回 `reasoning_content` 的推理模型）。
     - 新增 `POST /api/import/chatgpt/analyze`：先跑确定性规则，再按需调用本地 LLM 只输出结构化分类与 `evalEndLine`（不改写原文），对行号做代码块/DIL 块边界安全校验，不可用时静默降级为规则。
     - 扩展 `POST /api/import/chatgpt` 支持 `qaMerge` 与 `plan`：将「上一条 AI + 用户回答引用块 + 下一条 AI 开头评价」合成为 `qa` 卡，双段渲染共享 `imagePool` 防止截图错位；已存活且未手工编辑的老卡重导/增量导入时自动升级为 `qa` 并补全背面；`GET /api/import/chatgpt/status` 同步把已合入背面的用户消息记为已保存；未传 `qaMerge` 时 100% 保持既有行为。
  3. **前端系统设置页本地模型配置（`t28-llm-settings-web`）**：已完成，改动 `web/src/api.ts`、`web/src/pages/SettingsPage.tsx`、`web/src/pages/SettingsPage.test.tsx`、`web/src/styles/pages.css`：新增「本地模型（智能切分）」分组（开关、Base URL、Model、API Key、测试连接按钮与耗时/报错反馈）。
  4. **Chrome 扩展侧边栏问答合卡与单条微调（`t29-qa-merge-extension`）**：已完成，改动 `extension/lib.js`、`extension/lib.test.mjs`、`extension/sidepanel.{html,css,js}`：
     - 新增「问答合卡」开关（默认开启，持久化）与分析状态徽章（`规则切分` / `AI 校对中…` / `✦ AI 已校对`）；
     - 打开会话先 0ms 规则预切（流程词默认不勾选），后台异步调用 `/api/import/chatgpt/analyze` 刷新未手动覆盖的条目；
     - 每条用户消息可点胶囊循环切换 `↳ 合入 #N 背面` / `独立成卡` / `流程词·跳过`，带评价剥离的 AI 消息可点切换保留或剥离评价段。
  5. **全仓回归与真实对话实测**：
     - 全仓 `npm run typecheck`、`npm test`（46 个测试文件全绿）、`npm run build`、`node --test extension/lib.test.mjs`（30/30 通过）、`node --check extension/*.js` 全通过；
     - 用真实 30 条对话《科研流程学习》端到端实测：连接本机 Sushi DeepSeek（`http://127.0.0.1:12345/v1` / `beamster/DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw`）测试连接 307ms 成功，全篇智能切分 8.4 秒返回 `source: 'llm'`、30/30 精准命中，导入后生成 17 张卡片（12 张闭环 `qa` 卡 + 开场白/新提问/未答结语 5 张 `note` 卡，流程词「开始」跳过，0 错位/0 残留标签）。

- **分工说明**：
  - **派给本地模型（`dsh` / `sushi-local` / `beamster/DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw`，`low`，按顺序执行）**：
    - `t27-qa-merge-server`：`DONE`（56 轮 / 19.2 分）
    - `t28-llm-settings-web`：`DONE`（20 轮 / 1.8 分）
    - `t29-qa-merge-extension`：`DONE`（67 轮 / 10.1 分）
  - **编排者直接处理（按 `orchestrate-local` 第 1、7 节）**：
    - 清理 12 月 10 日未提交改动基准、编写 `docs/contracts.md` §9 与 `shared` 类型常量、`t27`–`t29` 任务说明；
    - 验收通读修复 4 处确定边界：`io.ts` 两条增量边界（先导 `[A1,U2]` 再仅导 `[A3]` 补全评价、仅重导 `A1` 不清空背面）、`chatgptPair.ts` 折叠 DIL 块提示词与 `reasoning_effort: 'off'` 加速本地推理模型、`sidepanel.js`「全选/取消全选」文案对齐非 skip 候选集及开启合卡开关时补发分析请求。

## 使用说明

1. 重启本地 `bnki` 服务（加载最新 `server` 与构建好的 `web`）。
2. 在 `chrome://extensions/` 点击「bnki 导入助手」的刷新按钮加载最新 `extension/`。
3. 如需启用本地 LLM 智能切分，在 `bnki`「系统设置 → 本地模型（智能切分）」填入接口地址（例如 `http://127.0.0.1:12345/v1`）、模型名称（例如 `beamster/DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw`），点「测试连接」通过后打开开关即可。
