# 任务 21：接入学习弹窗真交互、编辑器积木保护与列表页角标样式

先读 `AGENTS.md`，再读接口约定 `docs/contracts.md`（重点第 4、5、6 节）、`web/src/dil/DilWidgetFrame.tsx` 与 `web/src/editor/schema.ts`。
本任务改这些文件：
- `web/src/ui/WidgetRichText.tsx`（新建）
- `web/src/study/StudyModal.tsx`
- `web/src/editor/schema.ts`
- `web/src/editor/roundtrip.test.ts`
- `web/src/styles/app.css`

不要改别的文件（不要改 `shared/`、`server/`、`web/src/dil/`）。

## 背景

目前：
- `shared/src/markdown/plugins.ts` 已把带 `#widget=<hash>` 的图片在普通模式下渲染为 `<span class="widget-wrap" data-widget="<hash>" data-cover="<coverSrc>"><img ...><span class="widget-badge">可交互</span></span>`，在编辑器模式下渲染为 `<div class="dil-widget-node" data-widget="<hash>" data-cover="<coverSrc>" data-alt="<alt>"><img ...></div>`。
- `web/src/dil/DilWidgetFrame.tsx` 已实现交互沙箱宿主组件 `DilWidgetFrame`。
本任务负责把它们接到学习弹窗、富文本编辑器与样式表里：
1. **学习弹窗（`StudyModal.tsx`）**：使用新组件 `WidgetRichText`，把 Markdown 中的 `.widget-wrap[data-widget]` 自动升级为真实可点击的 `<DilWidgetFrame>`；普通无 widget 的卡片保持原样零开销。
2. **列表页（`DeckPage.tsx`）**：继续直接渲染 `renderMarkdown` 输出的 HTML，通过 `app.css` 中的 `.widget-wrap` / `.widget-badge` 样式自然呈现「封面图 + 右上角可交互角标」，不加载 iframe。
3. **编辑器（`schema.ts`）**：新增 `DilWidget` 原子节点（`atom: true`），把交互/图示组件作为不可拆碎的完整积木保护起来，编辑周围文字、画重点、挖空后，序列化回 Markdown 完整保留 `![alt](media/...#widget=<hash>)`。

## 第一步：实现 `web/src/ui/WidgetRichText.tsx`

导出具名组件与默认导出：
```tsx
export interface WidgetRichTextProps {
  markdown: string;
  className?: string;
}

export function WidgetRichText(props: WidgetRichTextProps): JSX.Element;
```

实现要求：
1. 调用 `renderMarkdown(props.markdown)`（来自 `@bnki/shared/markdown`）得到 HTML 字符串。
2. **零开销快速路径**：若 HTML 不含 `data-widget=`，直接返回 `<div className={props.className} dangerouslySetInnerHTML={{ __html: html }} />`。
3. **含 widget 时的渲染**：
   - 将 HTML 按 `<span class="widget-wrap" data-widget="..." data-cover="...">...</span>` 拆分（或用 `DOMParser` 解析后把连续非 widget 节点拼回片段，遇到 `.widget-wrap[data-widget]` 处插入 `<DilWidgetFrame widgetHash={...} coverSrc={...} alt={...} />`；注意当 `<p>` 里只包着一个 `.widget-wrap` 时直接提升为块级 `<DilWidgetFrame>`，避免 `<div>` 嵌在 `<p>` 里导致 React hydration/DOM 结构异常）。
   - 注意保留原有 Markdown 内的挖空 `<span class="cloze" data-i="...">`、卡片链接 `data-card-link` 等结构与事件冒泡不受影响（`StudyModal` 会在外层容器上查找 `.cloze` 并绑定点击事件）。

## 第二步：接入 `web/src/study/StudyModal.tsx`

把 `StudyModal.tsx` 中 4 处渲染卡片 Markdown 的 `dangerouslySetInnerHTML={{ __html: renderMarkdown(...) }}`（问题 `qSrc`、提示 `card.hint`、答案 `aSrc`、笔记卡 `card.front`）替换为 `<WidgetRichText className="..." markdown={...} />`：
- `<WidgetRichText className="q-part md" markdown={qSrc} />`
- `<WidgetRichText className="hint-shown md" markdown={card.hint} />`
- `<WidgetRichText className="md" markdown={aSrc} />`
- `<WidgetRichText className="md" markdown={card.front} />`

检查 `StudyModal.tsx` 中对挖空 `.cloze` 计数和点击揭示的逻辑（`contentRef.current?.querySelectorAll('.cloze')` 等），确保替换后挖空功能、卡片链接跳转、问答卡翻面与提示完全不受影响。

## 第三步：在 `web/src/editor/schema.ts` 中新增 `DilWidget` 原子节点与序列化

1. 新增并导出 `DilWidget` 块级原子节点（`Node.create`）：
   - `name: 'dilWidget'`、`group: 'block'`、`atom: true`、`selectable: true`、`draggable: false`
   - 属性：
     - `widget`（`data-widget`）
     - `cover`（`data-cover`）
     - `alt`（`data-alt`）
   - `parseHTML`：匹配 `div.dil-widget-node[data-widget]`，读取 `data-widget`、`data-cover`、`data-alt`；
     同时注意：如果编辑器内 `<p>` 包着 `<div class="dil-widget-node">`，Tiptap 会自动把块级节点提升到段落外。
   - `renderHTML`：输出 `['div', { class: 'dil-widget-node', 'data-widget': node.attrs.widget, 'data-cover': node.attrs.cover, 'data-alt': node.attrs.alt }, ['img', { src: formatWidgetSrc(node.attrs.cover, node.attrs.widget), alt: node.attrs.alt || '' }]]`
   - `addNodeView`：创建一个美观的整体积木 DOM（带 `.dil-widget-atom` 类）：
     - 头部栏显示 `🧩 可交互组件（整体保护）` + 标题（`node.attrs.alt`）；
     - 主体显示静态封面图 `<img src={node.attrs.cover} alt={node.attrs.alt || ''} />`。
2. 在 `editorExtensions()` 中注册 `DilWidget`（放在 `Image` 之前，确保优先匹配）。
3. 在 `serializer` 节点映射中新增 `dilWidget`：
   ```ts
   dilWidget: (s, n) => {
     const cover = String(n.attrs.cover || '').replace(/^\/media\//, 'media/');
     const src = formatWidgetSrc(cover, String(n.attrs.widget || ''));
     s.write(`![${s.esc(String(n.attrs.alt || ''))}](${src})`);
     s.closeBlock(n);
   },
   ```
4. 在 `web/src/editor/roundtrip.test.ts` 中新增往返测试：
   - 纯交互组件 `![git commit 演示](media/aaaa1111bbbb2222.png#widget=0123456789abcdef)` 经 `renderMarkdown(src, { editor: true })` → Tiptap Editor → `docToMarkdown` 后原样返回；
   - 上下带文字、马克笔和挖空的卡片（如 `前文 ==重点==\n\n![演示](media/a.png#widget=0123456789abcdef)\n\n后文 {{挖空}}`）往返后组件完整保留且文字格式不丢。

```sh
npx vitest run web/src/editor/roundtrip.test.ts
```

应全部通过。

## 第四步：在 `web/src/styles/app.css` 末尾追加组件样式

在 `web/src/styles/app.css` 末尾追加以下样式（兼容亮色与 `:root[data-theme="dark"]`）：
1. **列表页/静态预览 `.widget-wrap` 与 `.widget-badge`**：
   - `.md .widget-wrap`：`position: relative; display: block; margin: 10px 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--panel-2);`
   - `.md .widget-wrap img`：`display: block; width: 100%; margin: 0;`
   - `.md .widget-badge`：右上角悬浮圆角小角标（`position: absolute; top: 8px; right: 8px; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: rgba(59, 130, 246, 0.92); color: #fff; pointer-events: none; line-height: 1.5;`）。
2. **编辑器整体积木 `.dil-widget-atom`**：
   - 虚线圆角边框（`border: 1.5px dashed var(--line-2); border-radius: 12px; padding: 10px 12px; margin: 10px 0; background: var(--panel-2); user-select: none;`），选中态（`.ProseMirror-selectednode .dil-widget-atom, .dil-widget-atom:hover`）边框高亮为 `var(--accent)`；
   - 头部栏 `.dil-widget-atom-head` 展示图标与标题（`font-size: 12px; color: var(--text-2); margin-bottom: 8px; display: flex; align-items: center; gap: 6px;`）；
   - 封面图圆角适配（`border-radius: 8px; display: block; max-width: 100%;`）。
3. **学习弹窗中的交互组件容器 `.widget-host-block`**：
   - `margin: 12px 0;`

## 最后一步：收尾检查

```sh
npx vitest run web/
npx tsc -p web --noEmit
npm run build
```

通过的标准：
- `web/` 下全部测试通过（0 failed）。
- `tsc -p web --noEmit` 退出码为 0 且无任何报错。
- `npm run build` 前端生产构建退出码为 0。
- 全部通过后最后一行输出 `DONE`。
