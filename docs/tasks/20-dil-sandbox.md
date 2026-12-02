# 任务 20：实现 DIL 沙箱渲染器（67 组件 + 10 API + 图标 + 主题）与 `DilWidgetFrame`

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 6.4 节）以及 `shared/src/widget.ts`、`docs/dil-archive/v15/catalog.json`（只读参考组件属性与设计令牌）。
本任务新建这些文件：
- `web/src/dil/icons.ts`
- `web/src/dil/components.ts`
- `web/src/dil/sandboxHtml.ts`
- `web/src/dil/DilWidgetFrame.tsx`
- `web/src/dil/sandbox.test.ts`

不要改别的文件（不要改 `shared/`、`server/`、也不要改 `web/src/study/` 或 `web/src/pages/`）。

## 背景

bnki 学习弹窗需要安全、离线地渲染 ChatGPT DIL 交互组件和静态图示组件（67 个可离线组件：一档 37 + 二档 30，加上 28 个 SVG 标签和 10 个 `DIL.*` 运行时 API）。
渲染代码运行在 `<iframe sandbox="allow-scripts">` 隔离沙箱内，通过 `postMessage` 与宿主同步高度、主题与错误状态。

## 第一步：内置 SVG 图标库（`web/src/dil/icons.ts`）

导出 `DIL_ICONS: Record<string, string>` 和 `DEFAULT_DIL_ICON: string`（均为内联 `<svg viewBox="0 0 24 24" ...>` 字符串，使用 `currentColor` 以自动适配亮/暗主题）。
至少覆盖以下图标名（包含真实对话中高频出现的全部图标 + 常用教学图标，共 35+ 个）：
- 必须包含：`alert-triangle`, `arrow-down`, `arrow-down-up`, `arrow-left`, `arrow-right`, `arrow-up`, `book`, `check`, `check-circle`, `check-circle-filled`, `chevron-down`, `chevron-right`, `clock`, `code`, `copy`, `cpu`, `database`, `file`, `file-code`, `file-text`, `file-x`, `folder`, `folder-open`, `git-branch`, `git-commit`, `git-merge`, `github`, `globe`, `info`, `laptop`, `layers`, `link`, `lock`, `play`, `plus`, `refresh-cw`, `rotate-ccw`, `search`, `server`, `settings`, `sparkles`, `square`, `terminal`, `trash-2`, `user`, `x`, `x-circle`, `zap`。
- 找不到图标名时回退到 `DEFAULT_DIL_ICON`。

## 第二步：67 个可离线组件与运行时脚本（`web/src/dil/components.ts`）

设计并导出：
- `SUPPORTED_DIL_COMPONENTS: readonly string[]`：明确列出全部 **67 个**可离线组件（与 `shared/src/widget.ts` 的 `TIER1_DIL_TAGS` 37 个 + `TIER2_DIL_TAGS` 30 个一字不差）：
  - 一档 37 个：`accordion`, `badge`, `bold`, `box`, `button`, `caption`, `card`, `checkbox`, `code`, `column`, `divider`, `grid`, `grid-item`, `icon`, `image`, `input`, `label`, `list`, `list-item`, `math`, `radio`, `radio-group`, `row`, `segmented-control`, `segmented-control-option`, `select`, `slider`, `spacer`, `svg`, `switch`, `tab`, `table`, `table-cell`, `table-row`, `tabs`, `text`, `title`
  - 二档 30 个：`alert`, `bento`, `blockquote`, `carousel-item`, `chip-input`, `citation-pill`, `flashcard-flip`, `flow`, `flow-item`, `heading`, `link`, `list-item-description`, `loading`, `loading-block`, `loading-indicator`, `markdown`, `menu`, `native-menu`, `popover-content`, `popover-trigger`, `pressable`, `pulse-indicator`, `shimmer-text`, `stack`, `stack-item`, `table-row-label`, `table-section`, `textarea`, `toolbar`, `tooltip`
- `SVG_TAGS: ReadonlySet<string>`：28 个标准 SVG 标签（`svg`, `g`, `path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`, `text`, `tspan`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `pattern`, `marker`, `use`, `symbol`, `title`, `desc`, `foreignObject`, `image`, `filter`, `feGaussianBlur`, `feDropShadow`）。
- `SANDBOX_RUNTIME_JS: string`：自包含的纯浏览器 JS 运行时源码字符串，注入到沙箱 `<script>` 中，提供：
  1. **10 个 `DIL.*` API**：
     - `DIL.render(rootFn)`：注册根渲染函数并立即挂载到 `#root`，状态变更时自动重渲染并维持 hook 顺序。
     - `DIL.useState(init)`：支持初始值或函数初始化，setter 支持新值或 updater 函数 `(prev) => next`。
     - `DIL.useEffect(fn, deps?)`：挂载/依赖变化时异步调度执行，支持 cleanup 函数。
     - `DIL.useMemo(fn, deps?)`：按依赖浅比较缓存计算结果。
     - `DIL.useRef(init)`：返回稳定 `{ current: init }` 对象。
     - `DIL.useCallback(fn, deps?)`：缓存函数引用。
     - `DIL.useConstants()`：返回宿主传入的 `constants` 对象（默认 `{}`）。
     - `DIL.useAppData(selector?)`：支持无参返回 `appData` 或传入 `selector(appData)`。
     - `DIL.useNow(intervalMs?)`：返回当前时间戳（ms），若传 `intervalMs > 0` 则按间隔定时触发重渲染。
     - `DIL.useId()`：返回组件内稳定唯一 ID 字符串。
  2. **`__dil` 辅助对象**：
     - `__dil.h(tag, props, ...children)`、`__dil.Fragment`、`__dil.safe(fn, fallback)`、`__dil.each(getList, renderItem)`、`__dil.mdInline(str)`（把 `**text**` 转 `<strong>`、`` `code` `` 转 `<code>`）。
  3. **全部 67 个组件渲染映射 + 28 个 SVG 元素创建**：
     - 进入 `<svg>` 时切换到 `document.createElementNS('http://www.w3.org/2000/svg', tag)` 上下文，处理 SVG 驼峰属性到短横线属性转换（`strokeWidth`→`stroke-width`、`fillOpacity`→`fill-opacity`、`strokeOpacity`→`stroke-opacity`、`textAnchor`→`text-anchor`、`fontSize`→`font-size`、`fontWeight`→`font-weight`、`fontFamily`→`font-family`、`strokeDasharray`→`stroke-dasharray`、`strokeLinecap`→`stroke-linecap`、`strokeLinejoin`→`stroke-linejoin`、`markerEnd`→`marker-end`、`markerStart`→`marker-start`、`viewBox` 保持原样）。
     - 布局属性支持：`gap`（数字按 `n * 4px` 或令牌 `xs/sm/md/lg/xl`）、`padding`、`radius`、`border`、`background`（如 `surface-secondary`）、`align`、`justify`、`columns`、`colSpan`、`width`、`height`、`direction`、`wrap`、`style`。
     - 关键交互控件完整可用：
       - `button`：`onClick`、`disabled`、`block`、`variant`（`primary`/`secondary`/`ghost`/`outline`）、`color`（`primary`/`secondary`/`danger`/`success`）、`size`。
       - `segmented-control`：支持 `options={[{label, value}]}` 属性或 `<segmented-control-option>` 子节点，`value` + `onChange(val)`。
       - `tabs` + `tab`：支持受控 `value`/`onChange` 与非受控内部切换。
       - `accordion`：支持展开/折叠切换。
       - `checkbox` / `switch` / `radio-group` + `radio` / `select` / `slider` / `input` / `textarea` / `chip-input`：支持受控与非受控及 `onChange`。
       - `flashcard-flip`：点击在正反面之间翻转。
       - `tooltip` / `popover-trigger` + `popover-content` / `menu` / `alert` / `badge` / `icon` / `table` / `list` / `code` / `math`（美观的等宽/斜体数学排版兜底）等全部 67 个标签均有清晰实现，无未知标签报错。
     - 未知标签优雅退化为普通容器渲染其子节点。

## 第三步：沙箱 HTML 生成器（`web/src/dil/sandboxHtml.ts`）

导出：
```ts
export interface SandboxOptions {
  id: string;
  theme: 'light' | 'dark';
  constants?: Record<string, unknown>;
  appData?: Record<string, unknown>;
}

export function buildSandboxHtml(compiledCode: string, opts: SandboxOptions): string;
```

要求：
- 输出完整自包含 `<!doctype html>`，不加载任何外网 CDN 资源（100% 离线）。
- 内置亮色/暗色 CSS 变量（对齐 bnki 风格，`:root[data-theme="dark"]` 切暗色），包含全部 67 个组件的精致样式。
- 监听 `window.addEventListener('message', ...)`：收到 `{ type: 'dil:theme', theme }` 时切换 `document.documentElement.setAttribute('data-theme', theme)`。
- 使用 `ResizeObserver`（以及每次渲染后 `requestAnimationFrame`）向父窗口发送 `{ type: 'dil:resize', id, height }`。
- 用 `try/catch` 和 `window.onerror` 捕获运行时异常，发送 `{ type: 'dil:error', id, message }`。
- 安全转义内联脚本中的 `</script>` 避免标签提前闭合。

## 第四步：React 宿主组件（`web/src/dil/DilWidgetFrame.tsx`）

按 `docs/contracts.md` §6.4 导出 `DilWidgetFrame`（同时具名导出和默认导出）：
```ts
export interface DilWidgetFrameProps {
  widgetHash: string;
  coverSrc: string;
  alt?: string;
}
```

行为要求：
1. 挂载时 `fetch('/media/' + widgetHash + '.widget.json')` 拉取 `DilWidgetPayload`（加内存级缓存 `Map<string, DilWidgetPayload>` 避免切换卡片重复请求）。
2. 调用 `compileDilTemplate(payload.bodies, payload.source)`（来自 `@bnki/shared`）得到编译后代码，再调用 `buildSandboxHtml` 生成 `srcDoc`。
3. 检测当前主题（读取 `document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'`，并用 `MutationObserver` 监听 `data-theme` 变化，实时 `iframeRef.current?.contentWindow?.postMessage({ type: 'dil:theme', theme }, '*')`）。
4. 监听 `window` 的 `message` 事件，按本实例唯一 `id` 过滤：
   - 收到 `dil:resize` 时更新 iframe 高度（下限 80px、上限 2400px，平滑无滚动条）。
   - 收到 `dil:error` 时切入错误降级态，显示封面图与简洁错误提示。
5. 外框 UI（对齐原型风格）：
   - 顶部轻量工具栏：左侧显示状态圆点 + 标题（`payload.title || alt || '交互组件'`）；右侧按钮在「🖼️ 切回静态图」与「⚡ 恢复实时渲染」之间切换。
   - 静态图模式 / 加载中 / 加载失败时，显示 `<img src={coverSrc} alt={alt || ''} />`。
   - 实时模式挂载 `<iframe sandbox="allow-scripts" srcDoc={srcDoc} style={{ width: '100%', height, border: 0, display: 'block' }} title={...} />`（严禁加 `allow-same-origin`）。

## 第五步：编写测试（`web/src/dil/sandbox.test.ts`）

在 `web/src/dil/sandbox.test.ts` 中编写单元测试（在 jsdom 环境中执行 `SANDBOX_RUNTIME_JS`）：
1. 校验 `SUPPORTED_DIL_COMPONENTS` 包含全部 67 个标签，且与 `OFFLINE_DIL_TAGS`（来自 `@bnki/shared`）集合完全一致。
2. 校验 `DIL_ICONS` 覆盖《Git学习摸底》全部 13 个真实图标（`alert-triangle`, `arrow-down`, `arrow-down-up`, `arrow-up`, `check-circle-filled`, `file-code`, `file-x`, `folder`, `folder-open`, `git-branch`, `github`, `laptop`, `server`）。
3. 在 jsdom 中运行 `SANDBOX_RUNTIME_JS`，验证全部 10 个 `DIL.*` API 存在且可用（`useState` 触发重渲染、`useMemo` 缓存、`useRef` 持久、`useId` 唯一、`useConstants`/`useAppData` 返回传入值、`useNow` 返回数字）。
4. 在 jsdom 中渲染交互控件（`button` 点击更新状态、`segmented-control` 切换值、`tabs` 切换、`accordion` 展开折叠、`flashcard-flip` 翻转、`svg` 内 `<text>` 走 SVG 命名空间且 `strokeWidth` 转为 `stroke-width`）。
5. 校验 `buildSandboxHtml` 输出包含 `data-theme="dark"`、不含外网 `http://`/`https://` CDN 脚本、正确转义 `</script>`。

## 最后一步：收尾检查

```sh
npx vitest run web/src/dil/sandbox.test.ts
npx tsc -p web --noEmit 2>&1 | grep -E '^web/src/dil/' || true
```

通过的标准：
- `web/src/dil/sandbox.test.ts` 全部通过（0 failed）。
- `tsc -p web --noEmit` 在 `web/src/dil/` 下无任何报错输出（其他文件的报错不算本任务问题）。
- 全部通过后最后一行输出 `DONE`。
