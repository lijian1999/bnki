# 交接：bnki 接入 ChatGPT DIL 交互与图示组件（第二步已完成）

## 完工报告（第二步：bnki 接入 67 种离线 DIL 交互与图示组件）

- **目标逐条核对**：
  1. **交互原型确认**：已完成，制作单文件高保真原型 `prototype/dil-widget-preview.html`（含 4 张《Git学习摸底》真实卡片、亮/暗模式、列表页/学习页/编辑器 3 场景），经用户确认后开工。
  2. **共享编译器与 `#widget=` 兼容语法**：已完成，`shared/src/widget.ts`、`shared/src/dil/compiler.ts`、`shared/src/markdown/plugins.ts`（`shared/` 54/54 测试通过）。
  3. **ChatGPT 导入接入（交互组件 + 静态图示组件）**：已完成，`server/src/import/chatgpt.ts` 与 `server/src/routes/io.ts` 支持提取全部 67 种可离线 DIL 组件并存为 `media/<hash>.widget.json`，有网页截图时留作封面，无截图时自动生成占位 SVG 封面；三档 12 种不可离线组件继续走截图/退化；纯文字类与选择题保持 Markdown（`server/src/routes/chatgpt.test.ts` 33/33 通过）。
  4. **67 组件离线沙箱渲染器与安全隔离**：已完成，`web/src/dil/` 实现全部 67 种可离线组件（一档 37 + 二档 30）、10 个 `DIL.*` API、28 个 SVG 标签、65 个内置 SVG 图标、亮/暗主题实时联动与自适应高度；沙箱严格使用 `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`），支持顶部工具栏一键切换「静态图 / 实时渲染」与错误自动降级（`web/src/dil/sandbox.test.ts` 30/30 通过）。
  5. **页面集成（列表页 + 学习弹窗 + 编辑器）**：已完成，`web/src/ui/WidgetRichText.tsx`、`web/src/study/StudyModal.tsx`、`web/src/editor/schema.ts`、`web/src/styles/app.css`：列表页只渲染静态封面图 + 「可交互」角标（0 iframe），学习弹窗实时交互，Tiptap 编辑器新增 `DilWidget` 原子节点保护并验证无损往返（`web/` 218/218 测试通过，`npm run build` 成功）。
  6. **端到端浏览器真实数据实测**：已完成，在隔离端口 `18429`（临时目录 `.orch/verify-dil`，已清理，未触碰 `data/`）导入真实《Git学习摸底》50 条回答（纯 JSON 零截图 → 提取 72 个组件，0 fallback / 0 mismatch / 0 leftoverTags），通过内置浏览器实测验证：
     - 列表页 0 iframe，72 张封面图 + 72 个「可交互」角标正常渲染；
     - 学习弹窗分段切换器（「初始状态 / 开发新功能 / 修复 Bug」）与 `git commit` 按钮均真实触发 SVG 状态与文字更新；
     - 「🖼️ 切回静态图」与「⚡ 恢复实时渲染」来回切换正常；
     - 编辑器 `.dil-widget-atom` 整体积木块保护完好；全程 0 控制台报错。

- **分工说明**：
  - **派给本地模型（`pi`）**：
    - `t18b-dil-compiler`（`spark-int4` / `low`）：实现 `shared/src/dil/compiler.ts` 主体（写测试前中断，编排者验收修 3 处边界 bug 并补齐测试与 `plugins.ts`）。
    - `t19-chatgpt-widget-import`（`spark-int4` / `low`）：`DONE`，完成 `chatgpt.ts`、`io.ts` 与 `chatgpt.test.ts`。
    - `t20-dil-sandbox`（`spark-int4` / `low`）：`DONE`，完成 `web/src/dil/*` 全部 67 组件离线沙箱、`DilWidgetFrame` 与 30 条单测。
    - `t21-web-integration`（`sushi-local` / `DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw` / `low`）：`DONE`（3.1 分钟），完成 `WidgetRichText.tsx`、`StudyModal.tsx`、`schema.ts`、`roundtrip.test.ts` 与 `app.css`。
  - **编排者直接处理（按 `orchestrate-local-pi` 第 1 节）**：
    - 提交早先未提交改动、制作交互原型 `prototype/dil-widget-preview.html`、编写 `AGENTS.md` / `docs/contracts.md` §6 / `shared/src/widget.ts` 接口骨架；
    - 验收并修复 `compiler.ts` 3 处确定小 bug + `plugins.ts` 14 行改动、`components.ts` 1 行 `padding` 4px 刻度调整；
    - 组织端到端真实数据导入与浏览器实测。

- **按设计暂不做与后续可选优化**：
  - **单文件 HTML 导出打包交互能力**：用户已拍板留到后续迭代（目前导出 Markdown / PDF / Anki / HTML 均自动显示静态封面图，无乱码）。
  - **组件标题提取优化（可选）**：实测发现部分卡片工具栏标题取到了首个按钮文案（如“上一步”），后续可在 `chatgpt.ts` 提取标题时跳过通用操作词（上一步/下一步/重置）。
  - **学习弹窗滚动留白（可选）**：个别超高交互组件（如 574px）在较矮弹窗中滚动时，顶部粘性栏可能轻度遮挡组件上沿，后续可给 `.widget-host-block` 加 `scroll-margin-top`。

## 当前代码状态
- 全仓检查：`npm test`（43 files / 410 tests 全通过）、`npm run typecheck`（0 报错）、`npm run build`（成功）。
- 工作区干净，未修改 `data/`，无残留后台进程。
- **使用生效提示**：如果用户本机已启动常驻 bnki 服务（`18420`），重启一下服务即可加载最新构建的 `web/dist` 与服务端代码；重新导入《Git学习摸底》对话后即可在学习弹窗里直接体验全部交互组件。

## 环境与模型经验
- 本机 `sushi-local`（`http://127.0.0.1:12345/v1`，`DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw`）速度极快（`t21` 仅 3.1 分钟）且质量稳定，后续派工可优先通过 `PI_PROVIDER=sushi-local PI_MODEL=DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw` 指定。
