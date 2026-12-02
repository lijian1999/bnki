# 任务 18：实现 DIL 模板编译器与 `#widget=` Markdown 渲染扩展

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 4 节与第 6 节）以及 `shared/src/widget.ts`。
本任务改这些文件：
- `shared/src/dil/compiler.ts`
- `shared/src/dil/compiler.test.ts`（新建）
- `shared/src/markdown/plugins.ts`
- `shared/src/markdown/markdown.test.ts`

不要改别的文件（不要改 `shared/src/widget.ts`、`server/`、`web/`）。

## 背景

ChatGPT DIL 模板由若干 `{@body ...}` 顶层声明语句和类似 JSX/Svelte 的模板源码组成（如 `<card gap={3}>...</card>`，内含 `{#each ... as v, i}`、`{#if ...} {:else if ...} {:else} {/if}`、`{expr}` 插值与事件回调 `onClick={()=>...}`）。
本任务负责两件事：
1. 实现 `compileDilTemplate(bodies, source)`，把 DIL 模板编译为可在沙箱中执行的标准 JavaScript 代码字符串。
2. 扩展 `shared/src/markdown/plugins.ts` 的 `addImage`，识别 `#widget=<widgetHash>` 并按 `docs/contracts.md` §6.2 输出 HTML。

## 第一步：实现 `shared/src/dil/compiler.ts`

实现并导出：
```ts
export function compileDilTemplate(bodies: string[], source: string): string;
```

### 运行时目标契约

生成的代码字符串将在沙箱中执行，沙箱环境已注入两个全局对象：
- `DIL`：`DIL.render(fn)`、`DIL.useState`、`DIL.useEffect`、`DIL.useMemo`、`DIL.useRef`、`DIL.useCallback`、`DIL.useConstants`、`DIL.useAppData`、`DIL.useNow`、`DIL.useId`。
- `__dil`：
  - `__dil.h(tag: string, props: Record<string, unknown> | null, ...children: unknown[])`: 创建 VNode（支持嵌套数组 children，自动展平并忽略 `null`/`undefined`/`false`/`true`）。
  - `__dil.Fragment`: 片段标记，用于 `__dil.h(__dil.Fragment, null, ...children)`。
  - `__dil.safe<T>(fn: () => T, fallback: T): T`: 包裹 `try { return fn(); } catch { return fallback; }`。
  - `__dil.each<T>(getList: () => unknown, renderItem: (item: T, index: number) => unknown): unknown[]`: 安全遍历数组，非数组返回 `[]`。
  - `__dil.mdInline(text: string)`: 在非 SVG 文本节点里渲染简单行内 Markdown（`**粗体**`、`` `代码` ``）。

生成的代码结构：
```js
DIL.render(function __dilRoot() {
  // 依次放置 bodies 中的每条语句（每条后跟分号或换行）
  return <编译后的根节点或 __dil.Fragment 表达式>;
});
```

### 必须支持的模板语法规则

1. **标签解析**：
   - 支持普通标签 `<card gap={3}>...</card>`、自闭合标签 `<divider/>`、`<segmented-control ... />`、带连字符和大小写的标签名（如 `grid-item`、`segmented-control`、`linearGradient`）。
   - 解析开始标签结束位置 `>` 时，必须跳过引号字符串（`"..."`、`'...'`）和花括号表达式 `{...}`（花括号内部可能嵌套对象字面量、模板字符串 `` `...` ``、以及箭头函数 `=>` 里的 `>`！不能把 `=>` 或 `n>=1` 里的 `>` 当成标签结束）。
   - 支持属性格式：
     - 布尔简写：`block`、`border`、`disabled` → `{ block: true }`
     - 字符串字面量：`size="sm"`、`viewBox="0 0 340 146"` → `{ size: "sm" }`
     - 表达式属性：`gap={3}`、`onClick={()=>setCommitted(true)}`、`options={[{"label":"A","value":"0"}]}`、`d={`M${x} 94`}` → `{ gap: __dil.safe(()=>(3), undefined), onClick: __dil.safe(()=>((()=>setCommitted(true))), undefined) }`（注意：事件回调/函数属性用 `__dil.safe(()=> (expr), undefined)` 求值后得到函数本身，不要调用它）。
2. **控制流指令**：
   - `{#each <expr> as <item>}` 或 `{#each <expr> as <item>, <index>}` … `{/each}`：
     编译为 `__dil.each(() => (<expr>), (<item>, <index>) => ([...children]))`。
     注意：`<expr>` 中可能包含逗号和数组/对象字面量，如 `{#each [{x:32,y:113,v:"A"},{x:92,y:113,v:"B"}] as p}` 或 `{#each ["A","B","C","D"].slice(0,committed?4:3) as v,i}`，查找 `as` 时应从最外层（括号/方括号/花括号深度为 0、不在字符串内）匹配最后的 ` as `。
   - `{#if <cond>}` … `{:else if <cond2>}` … `{:else}` … `{/if}`：
     编译为三元链 `(__dil.safe(() => Boolean(<cond>), false) ? [...] : (__dil.safe(() => Boolean(<cond2>), false) ? [...] : [...]))`。支持任意嵌套（如 `{#each}` 里套 `{#if}`，`{#if}` 里套 `{#each}`）。
   - `{@body ...}` 若意外残留在 `source` 中，应安全忽略或收集到函数体顶部，不能当作文本渲染。
3. **文本与插值**：
   - `{<expr>}`（不以 `#`、`/`、`:`、`@` 开头）：编译为 `__dil.safe(() => (<expr>), "")`。读取 `{...}` 必须按括号平衡 + 跳过字符串/模板字符串，防止 `{a ? {x:1} : {x:2}}` 提前截断。
   - 普通文本节点：
     - 去掉纯空白缩进换行节点（只含 `\s` 且包含 `\n` 的节点忽略，保留行内空格）。
     - 在非 `<svg>` 子树内，若文本包含 `**` 或 `` ` ``，编译为 `__dil.mdInline("...")`；否则直接输出字符串字面量。
     - 在 `<svg>` 子树内（即当前在 `<svg>` 标签内部任意层级），所有文本原样输出字符串字面量，不调用 `__dil.mdInline`。
4. **多根节点与空模板**：
   - 若顶层有多个节点，包在 `__dil.h(__dil.Fragment, null, ...)` 中返回；空模板返回 `null`。
5. **代码合法性**：
   - 编译输出必须是语法合法的 JS（可用 `new Function('DIL', '__dil', code)` 验证无语法错误）。

在 `shared/src/dil/compiler.test.ts` 中编写单元测试（在测试里构造一个极简 mock `DIL` 与 `__dil`，真正用 `new Function` 执行编译后的代码并断言 VNode 树和状态切换结果）：
- 测试 1：`git commit` 交互模板（含 `DIL.useState(false)`、`{#each ["A","B","C","D"].slice(0,committed?4:3) as v,i}`、`{#if i>0}`、模板字符串 `` `M${15+i*90} 94` ``、`onClick={()=>setCommitted(true)}`、`disabled={committed}`），验证初始 3 个圆、触发 `onClick` 重渲染后变成 4 个圆。
- 测试 2：多分支 3 段切换模板（`segmented-control` + `options={[...]}` + `{#each [{x:32,y:113,v:"A"}] as p}` + `{#if n>=1}` + `{#if n===2}`），验证 `step` 为 `"0"`、`"1"`、`"2"` 时渲染树正确变化。
- 测试 3：`{:else if}` 和 `{:else}` 分支、嵌套 `{#if}`/`{#each}`、对象字面量属性 `style={{color:'red'}}`、布尔简写属性 `border`。
- 测试 4：非 SVG 文本中的 `**粗体**` 与 `` `code` `` 走 `__dil.mdInline`，而 `<svg>` 内的 `<text>` 文本不走 `__dil.mdInline`。
- 测试 5：表达式抛异常时由 `__dil.safe` 兜底，不崩溃。

```sh
npx vitest run shared/src/dil/compiler.test.ts
```

应全部通过。

## 第二步：扩展 `shared/src/markdown/plugins.ts` 支持 `#widget=`

按 `docs/contracts.md` §6.2 修改 `addImage(md)`：
- 使用 `parseWidgetSrc`（从 `../widget` 导入）解析图片 `src`。
- 若 `widgetHash` 为 `null`，保持原有行为完全不变。
- 若 `widgetHash` 存在：
  - `fullSrc = raw.startsWith('media/') ? '/' + raw : raw`
  - `coverSrc = cover.startsWith('media/') ? '/' + cover : cover`
  - 当 `env?.editor` 为真时，输出：
    `<div class="dil-widget-node" data-widget="${esc(widgetHash)}" data-cover="${esc(coverSrc)}" data-alt="${esc(alt)}"><img src="${esc(fullSrc)}" alt="${esc(alt)}"></div>`
  - 当 `env?.editor` 为假时，输出：
    `<span class="widget-wrap" data-widget="${esc(widgetHash)}" data-cover="${esc(coverSrc)}"><img src="${esc(fullSrc)}" alt="${esc(alt)}" data-widget="${esc(widgetHash)}"><span class="widget-badge">可交互</span></span>`

在 `shared/src/markdown/markdown.test.ts` 中新增测试：
- 普通图片 `![](media/a.png)` 渲染结果保持不变。
- 非编辑器模式 `![演示](media/a.png#widget=0123456789abcdef)` 输出 `.widget-wrap`、`data-widget`、`data-cover="/media/a.png"` 和 `.widget-badge`。
- 编辑器模式 `renderMarkdown('![演示](media/a.png#widget=0123456789abcdef)', { editor: true })` 输出 `.dil-widget-node`、`data-widget`、`data-cover="/media/a.png"`、`data-alt="演示"`。

```sh
npx vitest run shared/src/markdown/markdown.test.ts
```

应全部通过。

## 最后一步：收尾检查

```sh
npx vitest run shared/
npx tsc -p shared --noEmit
```

通过的标准：
- `shared/` 下全部测试通过（0 failed）。
- `tsc -p shared --noEmit` 退出码为 0 且无任何报错输出。
- 全部通过后最后一行输出 `DONE`。
