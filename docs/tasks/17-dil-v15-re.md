# 任务 17：使用 REA 7.0.0 逆向整理 ChatGPT DIL v15 交互组件全量清单并留档

本任务只创建和写入以下文件：
- `docs/dil-archive/v15/rea-evidence.json`
- `docs/dil-archive/v15/catalog.json`
- `docs/dil-v15-report.md`
- 临时分析脚本请放在 `.orch/dil-v15-scripts/`（不要放到仓库根目录或 `scripts/`）。

**不要修改** `server/`、`web/`、`shared/`、`scripts/`、`.gitignore` 或任何其他已有文件。

## 背景

项目已从 ChatGPT（协议版本 DIL v15）抓回核心前端资源与一份真实对话样本，全部放在 `.orch/` 下（只读输入，不要删改）：
- `.orch/dil-v15-target/runner/runner.html`（13 KB，DIL v15 沙箱启动页）
- `.orch/dil-v15-target/runner/runner-BUf9ndLj.js`（178 KB，DIL v15 执行引擎模块）
- `.orch/dil-v15-target/host/*.js`（14 个核心宿主前端 chunk，共约 2 MB，包含 `DilResponse`、`data-d-component` 渲染注册表与 `__oaiDilFrame` 协议）
- `.orch/dil-v15-raw/chunks/*.js`（完整 63 个相关 chunk，仅在核心 14 个文件里遇到跨 chunk 引用、需要追查某个具体组件定义时查阅）
- `.orch/dil-v15-raw/conversation-git-assistant.json`（真实学习模式对话《Git学习摸底》的全部 50 条 AI 回答，含原文 `text` 与 `model_dil_v2` 编译产物）

本任务目标：
1. 使用本机已安装的 `rea`（7.0.0）对 `.orch/dil-v15-target` 生成规范的 Evidence 版本档案，便于将来 ChatGPT 升级 DIL 版本时用 `rea compare-application-versions` 直接对比差异；
2. 用脚本从压缩 JS 中精确提取 DIL v15 的全部运行时 API、协议结构、全部已注册组件（标签名、属性、事件、是否交互、是否可离线运行）及设计令牌（间距/圆角/颜色/图标）；
3. 用《Git学习摸底》中的全部交互组件做 100% 交叉验证；
4. 输出结构化字典 `catalog.json` 与面向非技术用户（vibe coding）的人话版报告 `docs/dil-v15-report.md`。

## 第一步：运行 REA 7.0.0 生成 DIL v15 版本档案

确保目录存在且目标文件尚未存在（`rea` 的 `--evidence_output` 不会覆盖已有文件，重跑前需先 `rm -f`）：

```sh
mkdir -p docs/dil-archive/v15 .orch/dil-v15-scripts
rm -f docs/dil-archive/v15/rea-evidence.json
rea analyze-javascript-application /Users/kris/projects/bnki/.orch/dil-v15-target \
  --artifact-format directory \
  --semantic-analysis structure-only \
  --detail summary \
  --evidence_output /Users/kris/projects/bnki/docs/dil-archive/v15/rea-evidence.json \
  --json > .orch/dil-v15-scripts/rea-summary.json
```

验证命令：

```sh
node -e 'const j=JSON.parse(require("fs").readFileSync("docs/dil-archive/v15/rea-evidence.json","utf8")); console.log("OK", j.evidence_id || j.evidence?.evidence_id || Object.keys(j).slice(0,5))'
```

应输出以 `OK` 开头且包含有效 evidence ID 或顶层键。如果 `--semantic-analysis structure-only` 对全部 16 个文件超时，可用 `--analysis-timeout-ms 120000` 或排查哪个单文件卡住并如实记录在 `catalog.json` 的 `limitations` 里（但 `runner/` 与核心组件注册 chunk 必须成功进入档案）。

## 第二步：编写提取脚本，扒出 DIL v15 完整运行时与组件字典

**不要靠人工通读几万行压缩 JS**，在 `.orch/dil-v15-scripts/` 下写 Node/Python 脚本做定向静态提取，并对关键片段打印上下文人工核对，确保每个条目都有真实源码依据：

1. **提取沙箱运行引擎（`.orch/dil-v15-target/runner/runner-BUf9ndLj.js` + `runner.html`）**：
   - 找出挂在 `DIL` 对象上的**所有公开 API 与 Hook**（如 `render`、`useState`、`useEffect`、`useMemo`、`useRef`、`useCallback`、`useConstants`、`useAppData`、`useNow` 等，列出完整清单并注明每个函数的用途与是否依赖宿主/网络）；
   - 找出 `__dil` 辅助对象（`jsx`、`jsxs`、`Fragment` 等）和 `__oaiDilFrame` postMessage 通信消息类型（如渲染树更新、事件回调、错误上报等）；
   - 确认 runner 内部是否依赖外部网络请求（还是纯本地执行 + postMessage）。

2. **提取宿主组件全量注册表（`.orch/dil-v15-target/host/*.js`，必要时查 `.orch/dil-v15-raw/chunks/*.js`）**：
   - 定位 `DilResponse`（模块 `aT9k` 在 `586064.c3eb8f5bc4.js`）以及包含 `data-d-component` 的所有核心 chunk（尤其是 `259288`、`320514`、`656837`、`532088`、`905469`、`168251`、`631989`、`681678`、`87162`）；
   - 找出完整的 DIL 标签分发映射表（switch/对象映射：从 DIL 标签名 → React 组件实现），不要只靠零散正则猜，要顺着分发对象/switch 把**全部注册过的组件标签名**一网打尽；
   - 对每个已发现的组件记录：
     - `tag`：精确标签名（例如 `card`、`box`、`row`、`button`、`segmented-control`、`slider`、`switch`、`radio-group` 等）
     - `category`：分类（`layout` 布局 / `text` 文本排版 / `visual` 图形媒体 / `interactive` 交互控件 / `special` 专用或宿主联动）
     - `interactive`：布尔值（是否响应用户输入或状态变化）
     - `offlineCapable`：布尔值（脱离 ChatGPT 服务端能否在本地离线正常运行；例如发消息给 ChatGPT、联网检索/地图/外部工具调用为 `false`）
     - `props`：从源码中提取的真实属性名数组（如 `["block","variant","color","disabled","size"]`）
     - `events`：从源码中提取的真实事件回调属性名数组（如 `["onClick"]`、`["onChange"]`）
     - `tier`：按学习模式笔记场景分三档：
       - `tier1_must`：学习模式核心高频必备（布局、基础文本/代码/表格/公式、SVG 图形、按钮、分段切换、滑块、开关、单选/多选、标签页、下拉选择、折叠区、图标等）
       - `tier2_nice`：偶尔可能出现、实现轻量的离线控件
       - `tier3_fallback`：依赖 ChatGPT 服务端/联网、或与学习场景无关的重型组件，明确走静态封面图兜底
     - `sourceChunk`：发现该组件定义的文件名
     - `summaryZh`：一句大白话中文说明（非技术读者一眼能懂）
   - 同时提取**设计令牌与样式规则**：
     - 间距刻度（如 `gap={3}`、`padding={3}` 对应的像素规则）
     - 圆角（`radius`: `sm`/`md`/`lg` 等）
     - 语义颜色（`color` / `background`：`primary`、`secondary`、`success`、`danger`、`surface-secondary` 等）
     - 图标体系（`<icon name="...">` 是基于 Lucide 还是自定义集、尺寸档位）
     - 标准 SVG 标签白名单（`svg`、`circle`、`rect`、`path`、`g`、`text`、`line`、`polygon`、`polyline`、`ellipse`、`defs`、`marker`、`tspan` 等哪些被允许）。

## 第三步：对照《Git学习摸底》50 条回答做 100% 验货

写脚本解析 `.orch/dil-v15-raw/conversation-git-assistant.json`：
- 统计总助手消息数、含 `model_dil_v2` 的消息数、含交互状态（`{@body` 或交互事件回调）的消息数与交互组件总数；
- 列出每一个交互组件（消息 ID、就近标题/主题、根标签、使用的全部 `DIL.*` API、全部标签名、全部交互控件及其属性/事件、全部 `<icon>` 名称、`model_dil_v2` 是否完整存在）；
- **强制覆盖核对**：检查《Git学习摸底》里出现的所有非标准 SVG 的 DIL 标签、所有 `DIL.*` API、所有交互事件名，是否 **100% 全部出现在 `catalog.json` 中**（`missingTags: []`, `missingApis: []`, `missingEvents: []`）。若有漏网的，立刻回查 chunk 补齐，不能留空。

## 第四步：生成结构化字典与人话版报告

1. 写入 `docs/dil-archive/v15/catalog.json`，顶层结构严格包含：
   - `meta`: `{ capturedAt, protocolVersion: 15, reaVersion: "7.0.0", runnerUrl, runnerFile, runnerSha256, hostChunks: [{ file, sha256, bytes }], reaEvidencePath: "docs/dil-archive/v15/rea-evidence.json" }`
   - `runtime`: `{ dilApis: [...], dilHelpers: [...], frameMessageKinds: [...], offlineRunnable: true/false, notes }`
   - `components`: `[...]`（全量组件数组，按 `tier` 和 `category` 排序）
   - `svgTags`: `[...]`（允许的 SVG 标签清单）
   - `designTokens`: `{ spacing, radius, colors, sizes, icons }`
   - `conversationVerification`: `{ title, totalAssistantMessages, messagesWithDilV2, interactiveMessageCount, interactiveWidgetCount, observedTags, observedApis, observedEvents, observedIcons, missingTags, missingApis, missingEvents, widgets: [...] }`
   - `limitations`: `[...]`（如实列出本次静态提取未覆盖或需在运行时进一步核对的边界）

2. 写入 `docs/dil-v15-report.md`（**面向不懂技术细节的 vibe coding 用户**，语言通俗直观，避免堆砌黑话）：
   - 开头用 5 行以内总结核心发现（一共扒出多少种控件、多少种能离线跑、这篇 Git 对话里 19 个交互卡片是否 100% 覆盖、版本档案存放在哪）；
   - **一、ChatGPT 交互系统能力总览**：用大白话说明它能做什么、不能做什么（离线边界）；
   - **二、全量组件分级清单**：按一档（必做）、二档（顺手做）、三档（不做、静态图兜底）分三张清晰 Markdown 表格，每行写中文名/标签、干什么用的、能不能离线用；
   - **三、《Git学习摸底》真实对话验货结果**：汇总这篇对话里所有交互卡片类型与覆盖率（证明 100% 覆盖）；
   - **四、版本留档说明**：说明已用 REA 7.0.0 存好 `v15` 档案，以后 OpenAI 升级新版本时如何对比变化；
   - **五、给第二步（bnki 开发）的范围与边界建议**：清晰列出建议先实现哪几档、列表页/学习页/编辑器/导出的体验边界，方便用户直接拍板。

## 最后一步：收尾检查

运行一条校验命令确认全部交付物完整、JSON 合法、覆盖率为 100%、未越界修改其他文件：

```sh
node -e '
const fs = require("fs");
const ev = JSON.parse(fs.readFileSync("docs/dil-archive/v15/rea-evidence.json", "utf8"));
const cat = JSON.parse(fs.readFileSync("docs/dil-archive/v15/catalog.json", "utf8"));
const md = fs.readFileSync("docs/dil-v15-report.md", "utf8");
const v = cat.conversationVerification;
const errs = [];
if (!ev || typeof ev !== "object") errs.push("rea-evidence invalid");
if (!Array.isArray(cat.components) || cat.components.length < 15) errs.push("too few components: " + (cat.components?.length));
if (!Array.isArray(cat.runtime?.dilApis) || cat.runtime.dilApis.length < 2) errs.push("too few dilApis");
if (!v || v.interactiveWidgetCount < 15) errs.push("widget count too low: " + v?.interactiveWidgetCount);
if ((v?.missingTags || []).length > 0) errs.push("missingTags: " + v.missingTags.join(","));
if ((v?.missingApis || []).length > 0) errs.push("missingApis: " + v.missingApis.join(","));
if ((v?.missingEvents || []).length > 0) errs.push("missingEvents: " + v.missingEvents.join(","));
if (md.length < 1500) errs.push("report too short");
if (errs.length) { console.error("FAIL:", errs); process.exit(1); }
console.log("OK", {
  components: cat.components.length,
  tier1: cat.components.filter(c => c.tier === "tier1_must").length,
  tier2: cat.components.filter(c => c.tier === "tier2_nice").length,
  tier3: cat.components.filter(c => c.tier === "tier3_fallback").length,
  dilApis: cat.runtime.dilApis.length,
  svgTags: (cat.svgTags || []).length,
  widgetsVerified: v.interactiveWidgetCount,
  reportChars: md.length
});
'
```

通过的标准：
1. 上述校验命令退出码为 0，输出 `OK`；
2. `docs/dil-archive/v15/rea-evidence.json`、`docs/dil-archive/v15/catalog.json`、`docs/dil-v15-report.md` 均已生成；
3. `catalog.json` 中 `missingTags`、`missingApis`、`missingEvents` 全部为空数组；
4. 没有修改 `server/`、`web/`、`shared/`、`scripts/` 或其他无关文件。

全部通过后最后一行输出 `DONE`。
