# 交接：ChatGPT DIL v15 交互组件逆向摸底（第一步已完成）

## 完工报告（第一步：REA 7.0.0 逆向摸底与留档）

- **目标逐条核对**：
  1. 更新 REA 到最新版：已完成，`rea` 从 `6.8.0` 更新至 `7.0.0`（`rea --version` 输出 `7.0.0`）。
  2. 抓取 ChatGPT DIL v15 核心前端与样本：已完成，抓取沙箱引擎（`runner.html` + `runner-BUf9ndLj.js`）、14 个核心宿主组件 chunk（共 2.2 MB）及《Git学习摸底》全部 50 条 AI 回答（含 `model_dil_v2`），暂存于 `.orch/dil-v15-target/` 与 `.orch/dil-v15-raw/`（不进 git）。
  3. 用 REA 7.0.0 留存版本档案：已完成，见 `docs/dil-archive/v15/rea-evidence.json`（425 KB，已校验为合法 REA Evidence JSON，便于未来用 `rea compare-application-versions` 对比新版差异）。
  4. 提取全量组件字典并对照《Git学习摸底》100% 验货：已完成，见 `docs/dil-archive/v15/catalog.json`（79 个组件：一档 37 / 二档 30 / 三档 12；10 个 `DIL.*` 运行时 API；28 个标准 SVG 标签；`missingTags`/`missingApis`/`missingEvents` 均为空数组）。
  5. 输出面向非技术用户（vibe coding）的人话版报告：已完成，见 `docs/dil-v15-report.md`（包含全量分级表、18 条交互消息验货结果、版本留档说明、结合 bnki 实际架构的第二步开发边界建议）。
- **分工说明**：
  - 派给本地模型（`pi` / `spark-int4`）：`t17-dil-v15-re`（生成 `rea-evidence.json`，因输入 JSON 分片截断中途停止）、`t17b-dil-v15-catalog`（`DONE`，生成 `catalog.json` 与 `docs/dil-v15-report.md`，54 轮 / 8.3 分）。
  - 编排者直接处理（按 `orchestrate-local-pi` 第 1 节）：更新 `rea`、通过登录态浏览器抓取 DIL 文件与无损对话 JSON、以及验收时发现的两处确定小修（去除正文占位符误检 `commit-id`/`escape` 并补入真实标签 `bold`/`label`、将报告第 5 节对齐 bnki 真实架构）。
- **未动项目源码**：按第一步约定，未修改 `server/`、`web/`、`shared/`、`scripts/`；工作区里早先已有的未提交修改（`.gitignore`、`server/src/import/chatgpt.ts`、`server/src/routes/chatgpt.test.ts`、`docs/待实现功能清单.md`）原样保留未动。

## 当前交付物路径
- 人话版家底与分级报告：`docs/dil-v15-report.md`
- 机器可读全量组件字典：`docs/dil-archive/v15/catalog.json`
- REA 7.0.0 版本证据档案：`docs/dil-archive/v15/rea-evidence.json`
- 任务说明：`docs/tasks/17-dil-v15-re.md`、`docs/tasks/17b-dil-v15-catalog.md`
- 派工记录：`docs/orchestration-notes.md`

## 下一批（第二步：bnki 接入交互组件）待用户拍板后启动
1. 与用户确认 `docs/dil-v15-report.md` 中的分级范围与 bnki 交互体验边界（列表页封面图 + 角标、学习页沙箱玻璃盒交互 + 一键切静态图、Tiptap 原子块保护、备份与导出策略）。
2. 设计并约定交互组件接入接口（`docs/contracts.md` 补充）：
   - `server/src/import/chatgpt.ts` & `server/src/routes/io.ts`：识别交互块，保存 `media/<hash>.widget.json` + 初始态封面 PNG。
   - `shared/src/markdown/plugins.ts` & `web/src/editor/schema.ts`：支持 `#widget=<hash>` 兼容语法与 Tiptap 原子节点往返。
   - 独立沙箱 DIL 渲染器（`<iframe sandbox="allow-scripts">`）：先实现 `tier1_must` 37 个核心组件 + 10 个 `DIL.*` API + SVG + Lucide 图标 + 亮暗主题 + 自适应高度。
   - `web/src/study/StudyModal.tsx` & `web/src/pages/DeckPage.tsx`：挂载交互沙箱与降级封面图。
3. 将第二步拆成接口清晰的子任务派给 `pi` 实现，编排者用《Git学习摸底》19 个真实交互模块做端到端浏览器实测验收。

## 环境与注意事项
- `rea` 已升级至 `7.0.0`（`/opt/homebrew/bin/rea`）。
- 原始抓取的 DIL v15 文件留在 `.orch/dil-v15-target/` 与 `.orch/dil-v15-raw/`（`.orch/` 已在 `.gitignore` 中，不进仓库）。
- 派工给 `pi` 走 `~/.gemini/config/skills/orchestrate-local-pi/scripts/start_pi.sh`（自动绕开代理连 `100.75.105.101:8000`）。
- 工作区里存在早于本轮会话的未提交改动（`.gitignore`、`server/src/import/chatgpt.ts`、`server/src/routes/chatgpt.test.ts`、`docs/待实现功能清单.md`），第二步动 `chatgpt.ts` 前需先确认是否先提交。
