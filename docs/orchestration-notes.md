# 派工记录

| 日期 | 任务 | 类型 | 档位 | 结果 | 备注 |
|---|---|---|---|---|---|
| 2026-10-22 | 骨架、调度、接口约定 | 编排者直接改 | - | 完成 | scheduler.ts 规则牵连，自己写并测试 |
| 2026-10-22 | 编辑器 schema + 序列化（schema.ts） | 编排者直接改 | - | 完成 | 第三方库行为要摸索（prosemirror-markdown 转义、hardBreak），先自己验证再交给编辑器任务 |
| 2026-10-22 | t01-markdown（markdown-it 插件、纯文本） | 前端共享库 | low | DONE，一次过 | 30 轮 / 29 分；验收后自己修了公式块 data-tex 尾换行（往返测试发现） |
| 2026-10-22 | t02-library（卡片集/目录/卡片接口） | 后端接口 | low | DONE，一次过 | 51 轮 / 36 分；浮点中点位置无重排，验收时补 ensureGaps |
| 2026-10-22 | t03-study（学习/统计/设置接口） | 后端接口，规则牵连 | low | DONE，一次过 | 35 轮 / 35 分；调度已在 shared 里写好，所以不牵连 |
| 2026-10-22 | t04-io（导入/媒体/备份） | 后端接口 | low | DONE，一次过 | 28 轮 / 11 分；漏了事务、恢复前备份重名，自己修 |
| 2026-10-22 | t05-shell（api/queries/浮层/侧栏/首页） | 前端 | low | DONE，一次过 | 48 轮 / 46 分 |
| 2026-10-22 | FTS 搜索、路由空壳、往返测试 | 编排者直接改 | - | 完成 | 中文连续匹配要去掉空白（plainText 在挖空两侧补空格） |
| 2026-10-22 | 批次 1 小结 | - | - | - | Claude 侧 300 万 token、平均上下文 17.7 万；读代码 39% 最大。pi 连接要 NO_PROXY 加 100.75.105.101 |
| 2026-10-22 | t06-deck（卡片集页、菜单、浮动工具栏） | 前端页面 | low | DONE，一次过 | 57 轮 / 67 分；浏览器实测通过 |
| 2026-10-22 | t07-editor（编辑器弹窗、工具栏、公式） | 前端，第三方库 | low | DONE | 110 轮 / 77 分；⌘E 被 Tiptap Code 扩展抢成行内代码，自己关掉并补测试 |
| 2026-10-22 | t08-study（学习弹窗、学习设置） | 前端，规则多 | low | DONE，一次过 | 58 轮 / 57 分；评分、显示答案、完成页实测正常 |
| 2026-10-22 | t09-pages（统计、设置、快捷键） | 前端页面 | low | DONE，一次过 | 57 轮 / 37 分 |
| 2026-10-22 | t10-export（导出格式 + 对话框） | 后端 + 前端 | low | DONE，一次过 | 101 轮 / 71 分 |
| 2026-10-22 | t11-apkg（apkg 读取） | 后端，第三方格式 | low | DONE | 19 轮 / 36 分；媒体名带实体/百分号编码时找不到，自己补 lookupMedia |
| 2026-10-22 | 批次 2 小结 | - | - | - | Claude 侧 255 万 token、平均上下文 18.9 万；浏览器实测（其他工具）40% 最大，读代码 35%。6 路并行最长 77 分 |
| 2026-10-22 | 封面、导图对话框、首次学习说明、GET /api/items/:id、编辑器保留 bnki:// 链接 | 编排者直接改 | - | 完成 | 每项几十行、上下文已读过；Tiptap Link 默认把未知协议改成 #，渲染端编辑器模式也要保留原 href |
| 2026-10-22 | t12-editor（格式刷、[[ 卡片链接） | 前端，第三方库 | low | DONE，有漏洞 | 68 轮 / 26 分；单测全过但浏览器里 [[ 不弹：用 textOffset 取光标前文字（文本节点末尾为 0）、只挂 keyup；自己改成 onUpdate + parentOffset 并补测试；链接 mark 向后延伸也要 unsetMark |
| 2026-10-22 | t13-deck（链接跳转、?card= 定位、框选、朗读） | 前端页面 | low | DONE | 52 轮 / 26 分；链接点击要在 mousedown 截住，否则网格先选中卡片重渲染 |
| 2026-10-22 | t14-search（首页搜卡片内容） | 前端页面 | low | DONE（报 FAILED 是并行任务的类型错误） | 36 轮 / 15 分；并行任务的收尾 tsc 会被别人的半成品卡住，说明里应写“只看本任务文件的类型错误” |
| 2026-10-22 | t15-import（xlsx 解析、apkg 页签） | 前端 + 文件格式 | low | DONE，一次过 | 57 轮 / 16 分；给了 xlsx 的 XML 结构，没走偏 |
| 2026-10-22 | 批次 3 小结 | - | - | - | Claude 侧 251 万 token、平均上下文 19.6 万；浏览器实测和探查占七成多。交互类功能（输入触发、点击）单测在 jsdom 里过不代表真能用，必须浏览器实测 |
| 2026-10-22 | 朗读偏好设置字段、卡片链接折行点击空隙（`padding-block`）、格式刷浏览器实测、Row/Seg 抽到 `ui/settingRows.tsx`、朗读偏好弹窗加宽 | 编排者直接改 | - | 完成 | 行内元素折行时行间空隙不属于元素，点不中；加上下内边距不影响排版。浏览器自动化的方向键不移动 contenteditable 光标，选文字用拖动 |
| 2026-10-22 | t16-tts（朗读范围/语言筛选/语速/模式，⋯ 和 ⋮ 菜单入口） | 前端，状态逻辑 | low | DONE，一次过 | 58 轮 / 19 分；自己发现说明给的挖空正则对 `{{}}` 不对并改正；共用组件从页面导出造成循环导入，说明里应指定放到 ui/ |
| 2026-10-22 | 补齐批次小结 | - | - | - | Claude 侧 115 万 token、平均上下文 14.9 万；浏览器实测和读代码占七成 |
| 2026-10-22 | 和原型逐条对照（界面文字比对）、导出预览与复制（剪贴板无权限时退回 execCommand）、回收站提示 | 编排者直接改 | - | 完成 | 用脚本把原型全部中文文字和正式代码比对，一次就能列出漏掉的界面；嵌入浏览器里 clipboard.writeText 会被拒，要有退路 |
| 2026-10-22 | 中文旁的行内输入规则（`CjkMarkRules`）、“＋ 提示”聚焦（按实际挂上的元素同步聚焦） | 编排者直接改 | - | 完成 | 后台标签页里 rAF 几乎不跑，Tiptap 的 `focus()` 命令会落空，要用 `view.focus()`；回调里读状态会读到旧渲染的值 |
| 2026-10-22 | 浏览器端到端走查（`docs/e2e-walkthrough.md`）；主题卡学习页改回纯文本、Anki 页签补“取消” | 编排者直接改 | - | 完成 | 逐项点下来又发现两处单测没覆盖的问题；改之前先查设计里的类型定义（主题卡是纯文本），差点按 Markdown 改错方向 |
| 走查补测（文件导入/恢复/导出/朗读/窄屏/原型对照） | 编排者直接改 | — | 通过；修 `foreignOnly` 粘连和空括号 | 类名和文案静态对照比逐页截图便宜，适合做全量对照 |
| 2026-10-26 | 使用反馈第一轮：中文旁的加粗、编辑器空行、按天模式到期边界、目录缩进、嵌套有序列表编号、卡片高度、网格标题字号、新建目录沿用级别、侧边栏收起 | 编排者直接改 | - | 完成 | 每项都能先在真实数据上复现、定位到一两处代码，改动确定，不派工。CommonMark 的左右侧规则遇到中文标点就失效，要在 `scanDelims` 上放宽；编辑器的空段落、连续换行序列化时会被吞，存成 `<br>`；`due <= 截止时刻` 让排到“明天”的卡今天就到期。实测用 `.orch/verify` 里的数据副本和单独端口，不碰用户正在用的后端；那台服务启动时缓存静态文件清单，重新构建后要重启 |
| 2026-10-26 | 编辑器自动保存：停止输入 0.8 秒后保存、新卡第一个字就建、删空的自动建卡关闭时删掉、× 改为保存并关闭、底部保存状态、关页面前保存；后端 10 分钟内的连续 update 日志合并 | 编排者直接改 | - | 完成 | 保存排进一个 Promise 队列，防止新建请求没回来又建一张；计时器回调要读最新渲染的快照（ref），否则拿到旧的类型和颜色。触发点逐个显式调用，不用对 `st` 的 effect，免得往返规范化产生多余保存 |
| 2026-12-02 | 升级 REA 到 7.0.0、抓取 ChatGPT DIL v15 核心前端包（14 个宿主 chunk + runner）与《Git学习摸底》对话 JSON | 编排者直接改 | - | 完成 | 涉及登录态浏览器操作，由编排者抓取并落盘到 `.orch/dil-v15-target/` 与 `.orch/dil-v15-raw/`；首次导出对话 JSON 分片 150KB 触发了 100KB 桥接截断，改为 40KB 分片并做 `JSON.parse` 校验后无损导出 |
| 2026-12-02 | t17-dil-v15-re（REA 7.0.0 建档 + DIL v15 提取） | 逆向分析与文档 | low | 部分完成（生成 rea-evidence.json） | 69 轮 / 10.2 分 / 26849 tok；第一步 REA 建档（425 KB）一次成功，但卡在被截断的对话 JSON 上耗尽上下文，未输出 catalog.json 和报告 |
| 2026-12-02 | t17b-dil-v15-catalog（提取 DIL v15 全量组件字典与人话版报告） | 逆向分析与文档 | low | DONE，小修后通过 | 54 轮 / 8.3 分 / 28308 tok；提取 79 组件、10 API、28 SVG 标签且 100% 覆盖样本。验收发现两处小偏差：正文占位符 `commit-id`/`escape` 被误算成组件、第 5 节体验建议未结合 bnki 现有架构，编排者直接修正并补充真实 `bold`/`label` |
| 2026-12-02 | DIL v15 逆向摸底批次小结 | - | - | - | 编排者侧合计 568.4 万 token（缓存读 97%）、平均上下文 19.6 万；探查与抓取占 50.7%、读文档 18.4%、派工等待 17.8%。教训：派工前务必对大 JSON 输入跑一次 `JSON.parse` 校验，避免本地模型在损坏输入上空转 |
| 2026-12-02 | 交互原型（`prototype/dil-widget-preview.html`）、`AGENTS.md`、`contracts.md` §6、`shared/src/widget.ts` 骨架 | 编排者直接改 | - | 完成 | 用户要求先看原型再动源码，用《Git学习摸底》4 张真实卡片做单文件可交互原型，一次确认 |
| 2026-12-02 | t18b-dil-compiler（DIL 模板编译器 + `#widget=` Markdown 插件） | 共享编译/解析 | low (spark-int4) | 部分完成，编排者收尾 | 9 轮 / 18.3 分 / 42584 tok；完成 `compiler.ts` 主体后写测试前中断。编排者通读修掉 3 处边界 bug（字符串属性引号、无 else 单分支 `#if`、顶层空白节点），补 `plugins.ts` 与测试，54/54 全过 |
| 2026-12-02 | t19-chatgpt-widget-import（ChatGPT 导入交互+静态图示组件） | 后端导入器 | low (spark-int4) | DONE，一次过 | 75 轮 / 27.2 分 / 58676 tok；自动发现 `image/svg+xml` mime 映射和标题剥离 `{#each}` 模板指令，33 tests 全过，真实对话 50 卡导出 72 组件、0 fallback/0 mismatch |
| 2026-12-02 | t20-dil-sandbox（67 组件离线沙箱 + 10 API + 图标 + `DilWidgetFrame`） | 前端沙箱引擎 | low (spark-int4) | DONE，小修后通过 | 122 轮 / 55.8 分 / 152392 tok；30 tests 全过、零 `allow-same-origin`；编排者验收时顺手把 `padding` 数字刻度对齐 Tailwind 4px |
| 2026-12-02 | t21-web-integration（学习弹窗真交互 + 编辑器积木保护 + 列表页角标） | 前端页面接入 | low (sushi-local DeepSeek) | DONE，一次过 | 22 轮 / 3.1 分 / 15988 tok；本机 Sushi DeepSeek 极快且稳，主动处理了 `dilWidget` 旁空段落往返残留问题，218 web tests + build 全过 |
| 2026-12-02 | DIL 交互组件接入批次小结 | - | - | - | 编排者侧合计 812.5 万 token（缓存读 94%）、平均上下文 13.3 万；派工等待占 26.7%、回复思考 18.0%、读代码 17.4%、浏览器子代理仅 2.5%。发现：本机 `sushi-local`（DeepSeek-V4.1-Flash）比 Spark 快近 10 倍，后续任务优先用 `sushi-local` |
| 2026-12-05 | 交互原型（`prototype/chrome-extension-sidepanel.html`）、`design.md` §8.1/`contracts.md` §7、`extension/vendor/modern-screenshot.js` 与 `icons/` | 编排者直接改 | - | 完成 | 预提取 28KB 压缩截图库和 PNG 图标，免得本地模型在二进制与压缩单行上浪费 token |
| 2026-12-05 | t22-chatgpt-incremental-api（增量状态查询、按 `messageIds` 导入含用户消息、指定 `sectionId` 插入目录末尾、多会话映射） | 后端接口 | low (mlx-serve-local DeepSeek-V4.1-Flash-3.0bpw) | DONE，小修后通过 | 17 轮 / 6.4 分 / 21530 tok；378 行测试一次全过。验收修 2 处细节：显式传 `sectionId: null` 时更新 `lastSectionId` 为 null；跳过编辑保护卡片时保留原 `frontHash` |
| 2026-12-05 | t23-chrome-extension（Manifest V3 Chrome 原生侧边栏扩展 + 纯逻辑单测） | Chrome 扩展 | low (mlx-serve-local DeepSeek-V4.1-Flash-3.0bpw) | DONE，小修后通过 | 29 轮 / 11.0 分 / 46949 tok；13 条 `node:test` 全过、零构建。验收修 3 处真实运行边界：`sectionFooter` 点击加 `stopPropagation` 防内联新建目录表单被外部点击瞬间关闭；`background.js` 仅对活动标签页广播更新且同会话不冲勾选；已挂载快速截图路径也补上 `Reveal-` 可见样式 |
| 2026-12-05 | Chrome 侧边栏增量导入批次小结 | - | - | - | 编排者侧合计 309.7 万 token（缓存读 96%）、平均上下文 19.4 万；读代码和文档占 43.0%、探查占 16.4%、派工等待占 15.4%。`mlx-serve-local` 的 `DeepSeek-V4.1-Flash-3.0bpw` 两路并行 11 分钟全部 `DONE`，代码工整度高 |
| 2026-12-09 | 来源关联接口约定（`contracts.md` §8）与共享工具（`shared/src/source.ts`、`types.ts`） | 编排者直接改 | - | 完成 | 先定好 `sources` 表、接口与 `buildSourceJumpUrl` / `parseChatgptConversationId` 纯函数 |
| 2026-12-09 | t26-sources-web（来源纯图标重设计、消除 `🔗` 冲突、关联对话浮层与筛选、编辑器来源行） | 前端页面 | low (dsh mlx-serve-local) | DONE，一次过 | 74 轮 / 8.1 分 / 35885 tok；255 项前端测试 + `vite build` 全部一次通过 |
| 2026-12-09 | t24-sources-server（`sources` 表、老数据幂等回填、导入绑定、来源查询与编辑接口） | 后端接口 | low (dsh mlx-serve-local) | DONE，一次过 | 59 轮 / 8.0 分 / 38532 tok；173 项后端测试全部一次通过 |
| 2026-12-09 | t25-sources-extension（导入上传 `url`/`title`、`?bnki_msg=` 自动滚到对应回答并高亮） | Chrome 扩展 | low (dsh mlx-serve-local) | DONE，一次过 | 21 轮 / 1.9 分 / 8757 tok；18 项扩展单测与语法检查一次通过 |
| 2026-12-09 | 卡片来源与关联对话批次小结 | - | - | - | 三项任务全部由本机 `dsh`（`DeepSeek-V4.1-Flash-3.0bpw`）依次完成并一次通过，全量 495 项 Vitest + 18 项扩展单测 + 3 包 `tsc` + `vite build` 全绿；发现本机 `dsh` 同时并发启动会立即 0 轮退出，按顺序依次跑最稳 |
| 2026-12-13 | 问答合卡接口约定（`contracts.md` §9）、`shared` 类型与默认设置、3 份任务说明 | 编排者直接改 | - | 完成 | 先提交 12 月 10 日未提交的表格图标修复让工作区干净，再落盘 §9 契约与 `t27`–`t29` 任务说明 |
| 2026-12-13 | t27-qa-merge-server（LLM 设置校验/测试接口、规则+本地 LLM 切分引擎、无损双段渲染、`qaMerge` 导入与老卡升级） | 后端接口与引擎 | low (dsh sushi-local DeepSeek) | DONE，小修后通过 | 56 轮 / 19.2 分 / 101314 tok；96 项单测一次全过。编排者验收修掉 2 处增量边界（先导 `[A1,U2]` 再仅导 `[A3]` 补全评价、仅重导 `A1` 不清空已有背面）并补 2 条回归测试；实测 Sushi DeepSeek 时把 `buildLlmPrompt` 折叠 DIL 块并设 `reasoning_effort: 'off'`，30 轮真实对话从 >30s 超时降至 8.4s 且 30/30 命中 |
| 2026-12-13 | t28-llm-settings-web（前端系统设置页「本地模型（智能切分）」分组与连通性测试） | 前端页面 | low (dsh sushi-local DeepSeek) | DONE，一次过 | 20 轮 / 1.8 分 / 11055 tok；主动用 `.settings-wrap .text-input` 避免污染弹窗输入框，9 项设置页测试与 260 项前端测试全绿 |
| 2026-12-13 | t29-qa-merge-extension（Chrome 侧边栏「问答合卡」开关、0ms 规则预切 + 后台 LLM 刷新、单条微调胶囊与评价剥离切换） | Chrome 扩展 | low (dsh sushi-local DeepSeek) | DONE，小修后通过 | 67 轮 / 10.1 分 / 63502 tok；30 项 `node:test` 全过。编排者验收微调 2 处：`btnSelectAll` 的「全选/取消全选」文案对齐非 skip 候选集；切换开启「问答合卡」时触发后台 LLM 校对 |
| 2026-12-13 | ChatGPT 问答合卡与本地 LLM 切分批次小结 | - | - | - | 编排者侧合计 893.2 万 token（缓存读 97%）、平均上下文 20.8 万；读代码和文档占 35.5%、跑检查占 16.0%。三项任务全部由 `dsh`（`sushi-local` / `DeepSeek-V4.1-Flash-1017-Sushi-STQ-2.7bpw`）顺序一次跑通；全仓 46 个测试文件 + 30 项扩展单测 + 3 包 `tsc` + `vite build` 全绿，真实 30 条对话端到端验证通过 |
