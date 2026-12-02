# bnki · 工作约定

你是执行者。任务说明由编排者给出，完成后由编排者独立验收，所以：
- 严格按任务说明做，不要做说明之外的功能，不要改说明没提到的文件。
- 说明里写的接口、字段名、文件路径必须一字不差。
- 说明有歧义时，按 `docs/contracts.md` 判断。
- 完成前必须亲自运行说明里列出的检查命令，全部通过才算完成。不能跳过测试、不能为了通过而删改测试断言。
- 不要执行改动 git 状态的命令（`add`、`commit`、`reset`、`checkout`、`stash`、`merge` 等），版本由编排者管理；`git diff`、`git status`、`git log` 这类只读命令可以用。
- 最后一行只输出 `DONE` 或 `FAILED: <原因>`。

## 工作方式

- 任务说明里写了“第一步”“第二步”的，按顺序做，每一步做完就运行那一步给出的命令。
- 说明里有歧义或自相矛盾的地方：按最直接的理解做，继续往下，最后在结果里写明你是怎么理解的。
- 一项检查试了两次仍然通不过、又判断不了是代码的问题还是说明的问题：停下来，最后一行写 `FAILED: <卡在哪里>`，由编排者处理。

## 结果报告

结束时的最后一条回复只写这几项，不要复述任务说明，不要贴代码：

- 改动的文件：每个一行。
- 检查命令：每条一行，写通过还是没通过；没通过的附上关键的报错行。
- 歧义的处理、说明里的漏洞或错误：逐条写；没有就写“无”。
- 最后一行：`DONE` 或 `FAILED: <原因>`。

## 环境

- 本机 macOS，Node.js + TypeScript（ESM，npm workspaces：`shared`、`server`、`web`）。
- 测试框架：Vitest（`npx vitest run <路径>`）；类型检查：`npx tsc -p <shared|server|web> --noEmit`。

## 目录

- `shared/src/`：前后端共用类型、调度、Markdown 渲染与 DIL 编译器（`@bnki/shared`）。
- `server/src/`：Fastify + SQLite 后端、`import/` 导入器、`routes/` 路由与测试。
- `web/src/`：React 19 + Vite 前端、`editor/` Tiptap 编辑器、`study/` 学习弹窗、`pages/` 页面、`dil/` DIL 沙箱渲染器、`styles/app.css`。
- `docs/`：设计文档、接口约定（`docs/contracts.md`）、DIL v15 档案（`docs/dil-archive/v15/catalog.json`）——只读参考，任务说明没要求不要改。
- `prototype/`：HTML 原型——只读参考。
- `data/`：用户真实本地数据——严禁触碰或修改。

## 技术约束

- TypeScript 5.9，ESM 模块，strict 模式。
- 不安装新 npm 依赖（用现有依赖与标准 Web/Node API 实现）。
- 沙箱组件运行在 `<iframe sandbox="allow-scripts">` 内，严禁使用 `allow-same-origin` 或访问宿主 DOM/cookie。

## 绝对不能做的事

- 不修改 `data/` 目录里的任何文件。
- 不启动常驻后台进程或修改监听端口上的服务。
- 不安装/卸载 npm 包（不改 `package.json`、`package-lock.json`）。

## 风格

- 注释和用户可见文字全部使用简体中文。
- 保持代码简洁清晰，函数短小、类型严格，避免 `any` 泛滥。
