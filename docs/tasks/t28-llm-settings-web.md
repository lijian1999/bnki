# 任务 t28-llm-settings-web：前端系统设置页本地 LLM 配置与连通性测试

本任务按 `docs/contracts.md` 第 9.4 节在 `web/` 中增加本地 LLM 配置表单与连通性测试交互。

## 允许改动的文件

- `web/src/api.ts`
- `web/src/pages/SettingsPage.tsx`
- `web/src/pages/SettingsPage.test.tsx`
- `web/src/styles/pages.css`（仅补充文本输入框样式，不破坏现有样式）

不要修改 `shared/`、`server/`、`extension/`、`data/`、`package.json`。

---

## 第一步：补充前端 API 方法（`web/src/api.ts`）

在 `api.settings` 中新增 `testLlm` 方法：
```ts
testLlm: (body?: { llmBaseUrl?: string; llmModel?: string; llmApiKey?: string }) =>
  request<{ ok: boolean; latencyMs?: number; model?: string; error?: string }>('POST', '/api/settings/llm/test', body ?? {}),
```

检查命令：
```sh
npx tsc -p web --noEmit
```
预期：无报错退出码 0。

---

## 第二步：在系统设置页增加「本地模型（智能切分）」分组（`web/src/pages/SettingsPage.tsx`、`web/src/styles/pages.css`）

1. 在 `SettingsPage.tsx` 中新增文本输入辅助组件 `TextInput`（风格与同文件 `NumInput` 一致）：
   - 支持 `value: string`、`placeholder?: string`、`type?: 'text' | 'password'`、`onCommit: (v: string) => void`。
   - 内部维护 `txt` 状态，随 `props.value` 同步；失焦或按 `Enter` 时若值有变化则调用 `onCommit(txt)`（按 `Enter` 时顺便 `blur()`）。
2. 在「朗读偏好」与「通用」之间新增分组 `<div className="set-group"><h3>本地模型（智能切分）</h3>...</div>`：
   - **启用本地模型智能切分**：`Row` + `Switch`（控制 `settings.llmEnabled`，说明文案：`导入 ChatGPT 对话时，用本地 OpenAI 兼容模型判定问答归属与评价切分点；未启用或连不上时自动使用规则切分`）。
   - **接口地址（Base URL）**：`Row` + `TextInput`（绑定 `settings.llmBaseUrl`，placeholder `http://127.0.0.1:12345/v1`，提交时 `save({ llmBaseUrl: v.trim() })`）。
   - **模型名称（Model）**：`Row` + `TextInput`（绑定 `settings.llmModel`，placeholder `如 DeepSeek / Qwen 模型 ID`，提交时 `save({ llmModel: v.trim() })`）。
   - **API Key（可选）**：`Row` + `TextInput`（`type="password"`，绑定 `settings.llmApiKey`，placeholder `本地模型通常可留空`，提交时 `save({ llmApiKey: v })`）。
   - **连通性测试**：`Row`（标题 `连接测试`，desc 展示最近一次测试结果或默认提示 `仅发送一条极简测试消息，不会修改任何卡片`），右侧放「测试连接」按钮（`className="btn sm"`）：
     - 点击时置 `testing = true`，调用 `api.settings.testLlm()`（或传入当前草稿值以避免未失焦读到旧值）；
     - 返回 `ok: true` 时 toast 并更新状态文字如 `连接成功（${r.latencyMs} ms）`；
     - 返回 `ok: false` 时 toast 并展示失败原因 `连接失败：${r.error || '未知错误'}`；
     - 若抛出 `ApiError`（如 400 未填写地址/模型），toast 展示 `errText(e)`。
3. 在 `web/src/styles/pages.css` 中为 `.text-input`（宽度适中如 `260px`，带边框、圆角、暗色模式变量兼容，风格对齐 `.num-input`）补充简洁样式。

检查命令：
```sh
npx tsc -p web --noEmit
```
预期：无报错退出码 0。

---

## 第三步：补充单元测试（`web/src/pages/SettingsPage.test.tsx`）

在 `SettingsPage.test.tsx` 中补充测试：
1. 渲染「本地模型（智能切分）」分组，默认开关关闭、地址与模型为空；
2. 点击启用开关发出 `PUT /api/settings`（`{"llmEnabled":true}`）；
3. 修改接口地址输入框并失焦发出 `PUT /api/settings`（`{"llmBaseUrl":"http://127.0.0.1:12345/v1"}`）；
4. 点击「测试连接」发出 `POST /api/settings/llm/test`，mock 返回 `{ ok: true, latencyMs: 120, model: 'test-m' }` 时页面/toast 显示成功耗时；mock 返回 `{ ok: false, error: '连接超时' }` 时展示失败原因。

检查命令：
```sh
npx tsc -p web --noEmit && npx vitest run web/src/pages/SettingsPage.test.tsx
```
预期：类型检查无报错，测试全部通过。
