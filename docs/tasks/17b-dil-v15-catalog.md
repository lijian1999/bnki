# 任务 17b：提取 ChatGPT DIL v15 全量组件字典与人话版家底报告

本任务只创建和写入以下文件：
- `docs/dil-archive/v15/catalog.json`
- `docs/dil-v15-report.md`
- 临时分析脚本请放在 `.orch/dil-v15-scripts/`（不要放到仓库根目录或 `scripts/`）。

**不要修改** `docs/dil-archive/v15/rea-evidence.json`、`server/`、`web/`、`shared/`、`scripts/`、`.gitignore` 或任何其他已有文件。

## 背景

以下只读输入已经就绪，均为合法文件，可直接读取和 `JSON.parse`：
- `docs/dil-archive/v15/rea-evidence.json`（REA 7.0.0 已生成的 DIL v15 版本档案，425 KB）
- `.orch/dil-v15-target/runner/runner.html`（13 KB，DIL v15 沙箱启动页）
- `.orch/dil-v15-target/runner/runner-BUf9ndLj.js`（182 KB，DIL v15 执行引擎模块）
- `.orch/dil-v15-target/host/*.js`（14 个核心宿主前端 chunk，共约 2 MB，包含 `DilResponse`、`data-d-component` 渲染注册表与 `__oaiDilFrame` 通信协议）
- `.orch/dil-v15-raw/chunks/*.js`（完整 63 个相关 chunk，仅在核心 14 个文件遇到跨 chunk 引用时查阅）
- `.orch/dil-v15-raw/conversation-git-assistant.json`（合法 JSON，含真实学习模式对话《Git学习摸底》的全部 50 条 AI 回答，字段为 `{ conversation_id, title, assistant_messages: [{ id, text, model_dil_v2 }] }`）

## 第一步：脚本提取 DIL v15 沙箱运行引擎与宿主全量组件注册表

在 `.orch/dil-v15-scripts/` 下写 Node/Python 脚本，直接从压缩源码精确提取（不要凭猜测编造组件名或属性名）：

1. **沙箱引擎（`.orch/dil-v15-target/runner/runner-BUf9ndLj.js` + `runner.html`）**：
   - 提取挂在 `DIL` 对象上的全部 API 与 Hook（如 `render`、`useState`、`useEffect`、`useMemo`、`useRef`、`useCallback`、`useConstants`、`useAppData`、`useNow` 等），记录每个 API 的名称、用途、是否依赖宿主/网络；
   - 提取 `__dil` 辅助对象（`jsx`、`jsxs`、`Fragment` 等）和 `__oaiDilFrame` postMessage 消息类型；
   - 说明 runner 是否完全可离线本地运行。

2. **宿主全量组件注册表（`.orch/dil-v15-target/host/*.js`）**：
   - 重点分析 `259288.b8f374b4a7.js`、`320514.a965f08438.js`、`656837.00e89987ad.js`、`586064.c3eb8f5bc4.js`、`532088.ff551a1265.js`、`905469.e8f942ac9f.js`、`168251.01f2142fc6.js`、`631989.40674ad7f5.js`、`681678.ca4a738a4f.js`、`87162.e2ee4f59a7.js`、`557325.ea1b5f3241.js`、`979420.2fb83c7edc.js`；
   - 找出所有注册过的 DIL 组件标签名（包括 `data-d-component` 渲染组件及组件分发映射表里的全部标签，如 `card`、`box`、`row`、`grid`、`grid-item`、`button`、`segmented-control`、`slider`、`switch`、`radio-group`、`checkbox`、`select`、`tabs`、`input`、`accordion`、`badge`、`icon`、`table`、`math`、`code` 等真实存在的全部标签）；
   - 对每个组件记录：
     - `tag`：精确标签名
     - `category`：`layout` / `text` / `visual` / `interactive` / `special`
     - `interactive`：布尔值
     - `offlineCapable`：布尔值（脱离 ChatGPT 服务端能否离线运行）
     - `props`：从源码中提取的真实属性名数组
     - `events`：从源码中提取的真实事件回调名数组（如 `onClick`、`onChange`）
     - `tier`：分三档：
       - `tier1_must`：学习模式核心高频必备（布局、文本/代码/公式/表格、SVG 图形、按钮、分段切换、滑块、开关、单选/多选、标签页、下拉选择、折叠区、图标等）
       - `tier2_nice`：偶尔可能出现、实现轻量的离线控件
       - `tier3_fallback`：依赖 ChatGPT 服务端/联网、或与学习无关的重型组件，走静态封面图兜底
     - `sourceChunk`：定义所在文件名
     - `summaryZh`：一句大白话中文说明
   - 提取设计令牌（间距刻度、圆角、语义颜色、字号、图标体系）与允许的标准 SVG 标签清单 `svgTags`。

```sh
node -e 'const j=JSON.parse(require("fs").readFileSync(".orch/dil-v15-raw/conversation-git-assistant.json","utf8")); console.log("OK", j.title, j.assistant_messages.length)'
```

应输出 `OK Git学习摸底 50`。

## 第二步：对照《Git学习摸底》全部 50 条回答做 100% 验货

写脚本解析 `.orch/dil-v15-raw/conversation-git-assistant.json`：
- 统计总助手消息数、含 `model_dil_v2` 的消息数、含交互状态（`{@body` 或 `onClick`/`onChange` 等交互事件）的消息数与交互组件总数；
- 列出每一个交互组件（消息 ID、就近章节标题、根标签、使用的 `DIL.*` API、全部非 SVG 与 SVG 标签、交互控件及事件、`<icon>` 名称、`model_dil_v2` 是否完整）；
- 检查《Git学习摸底》中出现的全部非 SVG 标签、全部 `DIL.*` API、全部交互事件名是否 **100% 全部收录在 `catalog.json`**（`missingTags`、`missingApis`、`missingEvents` 必须为空数组）。

## 第三步：写入 `docs/dil-archive/v15/catalog.json`

顶层字段严格为：
- `meta`: `{ capturedAt, protocolVersion: 15, reaVersion: "7.0.0", runnerUrl: "https://cdn.platform.openai.com/deployments/dil/v15/runner.html", runnerFile: "runner-BUf9ndLj.js", runnerSha256, hostChunks: [{ file, sha256, bytes }], reaEvidencePath: "docs/dil-archive/v15/rea-evidence.json" }`
- `runtime`: `{ dilApis: [{ name, kind, offlineCapable, summaryZh }], dilHelpers: [...], frameMessageKinds: [...], offlineRunnable: true, notes }`
- `components`: `[...]`（全量组件数组，按 `tier` 和 `category` 排序）
- `svgTags`: `[...]`（允许的标准 SVG 标签清单）
- `designTokens`: `{ spacing, radius, colors, sizes, icons }`
- `conversationVerification`: `{ title, totalAssistantMessages, messagesWithDilV2, interactiveMessageCount, interactiveWidgetCount, observedTags, observedApis, observedEvents, observedIcons, missingTags, missingApis, missingEvents, widgets: [...] }`
- `limitations`: `[...]`（如实写明静态分析边界）

## 第四步：写入人话版报告 `docs/dil-v15-report.md`

面向不懂技术细节的 vibe coding 用户，语言通俗直观，包含：
1. **核心结论（5 行以内）**：一共扒出多少种控件、多少种能离线跑、这篇 Git 对话 19 个交互卡片是否 100% 覆盖、REA 7.0.0 版本档案存在哪；
2. **一、ChatGPT 交互系统能力总览**：大白话解释它能做什么、哪些能力脱离 ChatGPT 没法离线用；
3. **二、全量组件分级清单**：按一档（必做）、二档（顺手做）、三档（不做，走静态图兜底）分三张清晰 Markdown 表格，每行写中文名 + 标签、干什么用的、能否离线用；
4. **三、《Git学习摸底》真实对话验货结果**：汇总这篇对话里所有交互卡片（逐个列出主题与用到的控件）和 100% 覆盖验证结论；
5. **四、REA 7.0.0 版本留档说明**：说明存档位置，以及未来 OpenAI 升级到新版本时怎么拿新旧档案对比差异；
6. **五、给第二步（bnki 开发）的范围与边界建议**：明确建议先实现哪几档，以及列表页、学习页、编辑器、备份、导出的体验边界。

## 最后一步：收尾检查

```sh
node -e '
const fs = require("fs");
const ev = JSON.parse(fs.readFileSync("docs/dil-archive/v15/rea-evidence.json", "utf8"));
const cat = JSON.parse(fs.readFileSync("docs/dil-archive/v15/catalog.json", "utf8"));
const md = fs.readFileSync("docs/dil-v15-report.md", "utf8");
const v = cat.conversationVerification;
const errs = [];
if (!ev || typeof ev !== "object" || !ev.records) errs.push("rea-evidence invalid");
if (!Array.isArray(cat.components) || cat.components.length < 20) errs.push("too few components: " + (cat.components?.length));
if (!Array.isArray(cat.runtime?.dilApis) || cat.runtime.dilApis.length < 2) errs.push("too few dilApis");
if (!v || v.interactiveWidgetCount < 15) errs.push("widget count too low: " + v?.interactiveWidgetCount);
if ((v?.missingTags || []).length > 0) errs.push("missingTags: " + v.missingTags.join(","));
if ((v?.missingApis || []).length > 0) errs.push("missingApis: " + v.missingApis.join(","));
if ((v?.missingEvents || []).length > 0) errs.push("missingEvents: " + v.missingEvents.join(","));
if (md.length < 2000) errs.push("report too short");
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
1. 上述命令退出码为 0，输出 `OK`；
2. `docs/dil-archive/v15/catalog.json` 和 `docs/dil-v15-report.md` 均已生成；
3. `missingTags`、`missingApis`、`missingEvents` 全部为空数组；
4. 没有修改 `server/`、`web/`、`shared/`、`scripts/` 或其他无关文件。

全部通过后最后一行输出 `DONE`。
