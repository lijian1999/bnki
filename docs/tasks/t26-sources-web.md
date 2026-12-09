# 任务 t26-sources-web：前端来源图标重设计、关联对话列表与编辑器接入

本任务按 `docs/contracts.md` 第 8.5 节实现前端的卡片来源跳转图标、消除右上角 `🔗` 冲突、卡片集顶部「关联对话」浮层列表（筛选 + 重命名/改链接 + 跳转）以及编辑器来源链接输入。

## 允许改动的文件

- `web/src/api.ts`
- `web/src/queries.ts`
- `web/src/deck/menus.tsx`
- `web/src/study/StudyModal.tsx`
- `web/src/pages/DeckPage.tsx`
- `web/src/editor/EditorModal.tsx`
- `web/src/styles/app.css`
- 可新增小组件文件：`web/src/ui/SourceIcon.tsx`（纯 SVG 外链图标组件）与 `web/src/deck/SourcesPopover.tsx`（关联对话浮层面板）
- 测试文件：`web/src/pages/DeckPage.test.tsx`、`web/src/study/StudyModal.test.tsx`、`web/src/editor/EditorModal.test.tsx`（或新增 `web/src/deck/SourcesPopover.test.tsx`）

不要修改 `shared/`、`server/`、`extension/`、`data/`、`package.json`。

---

## 第一步：API 客户端与 Query 封装（`web/src/api.ts`、`web/src/queries.ts`）

1. 在 `web/src/api.ts` 中：
   - 从 `@bnki/shared` 导入 `DeckSource`, `Source`。
   - `ItemCreateBody` 与 `ItemPatch` 增加可选字段：
     - `sourceUrl?: string | null;`
     - `sourceTitle?: string | null;`
     - `sourceId?: ID | null;`
     - `sourceRef?: string | null;`
   - `api.decks` 增加 `sources: (id: ID) => request<DeckSource[]>('GET', \`/api/decks/${id}/sources\`)`。
   - 新增 `api.sources = { update: (id: ID, patch: { title?: string; url?: string }) => request<Source>('PATCH', \`/api/sources/${id}\`, patch) }`。
2. 在 `web/src/queries.ts` 中：
   - 增加 `deckSources(deckId: ID)` query key（如 `['deck-sources', deckId]`）和 `useDeckSources(deckId)` hook。
   - 在卡片增删改/移动/来源更新后失效 `['deck-sources', deckId]` 与相关 `items` 缓存（具体遵循 `queries.ts` 现有写法）。

检查命令：
```sh
npx tsc -p web --noEmit 2>&1 | grep -E '^web/src/(api|queries)\.ts' || true
```
预期：无输出。

---

## 第二步：图标重设计（消除 `🔗` 冲突）

1. 新建 `web/src/ui/SourceIcon.tsx`：
   - 导出简洁的 14×14 / 15×15 `currentColor` SVG 图标：
     - `ExternalSourceIcon`：用于「打开原对话 / 来源链接」（方框带右上外跳箭头，干净清晰，不显示文字 URL）。
     - `SourcesListIcon`：用于卡片集顶部「关联对话」入口（对话气泡或书签外链图标）。
   - 导出辅助函数 `sourceTooltip(source: CardSource): string`：
     - `source.kind === 'chatgpt'` 时返回 `source.title ? \`打开原对话：${source.title}\` : '打开原对话'`；
     - 其他类型返回 `source.title ? \`打开来源：${source.title}\` : \`打开来源：${source.url}\``。
   - 导出辅助函数 `openCardSource(source: CardSource): void`：调用 `@bnki/shared` 的 `buildSourceJumpUrl(source)`，用 `window.open(url, '_blank', 'noopener,noreferrer')` 打开。
2. **学习弹窗 `web/src/study/StudyModal.tsx`**：
   - 右上角操作栏（当前 `width: 100` 可适当放宽为 `minWidth: 120` 防止换行）：
     - 若 `card.source` 存在，在最左侧渲染纯图标按钮：`<button className="icon-btn source-jump-btn" onClick={() => openCardSource(card.source!)} title={sourceTooltip(card.source)} aria-label={sourceTooltip(card.source)}><ExternalSourceIcon /></button>`。
     - 原来的复制卡片链接按钮图标从 `🔗` 改为 `⌖`，`title` 改为 `"复制卡片定位链接"`（保留 `onClick={() => copyCardLink(card.id)}`）。
     - 保持 `✎`（编辑）和 `⋮`（更多）在右侧不变。
3. **右键菜单 `web/src/deck/menus.tsx`**：
   - 「复制链接」文案改为 `复制卡片定位链接`，图标改为 `⌖`。
   - 当 `it.kind === 'card' && it.source` 时，在菜单中增加 `{ label: it.source.kind === 'chatgpt' ? '打开原对话' : '打开来源链接', icon: '↗', onClick: () => openCardSource(it.source!) }`。

---

## 第三步：卡片集网格小卡片图标 + 顶部「关联对话」浮层与筛选（`web/src/pages/DeckPage.tsx`、`web/src/deck/SourcesPopover.tsx`、`web/src/styles/app.css`）

1. **小卡片右上角纯图标（`DeckPage.tsx` 的 `cardCell`）**：
   - 当 `c.source` 存在时，在 `.mini-card` 内右上角渲染一个低调的纯图标按钮（`.mini-card-source`）：
     - 仅显示 `<ExternalSourceIcon />`，绝不显示文字链接；
     - `title={sourceTooltip(c.source)}`、`aria-label={sourceTooltip(c.source)}`；
     - `onMouseDown={(e) => e.stopPropagation()}`、`onClick={(e) => { e.stopPropagation(); openCardSource(c.source!); }}`（避免触发卡片选中或框选）；
     - 样式：绝对定位在右上角（如 `top: 6px; right: 6px`），默认淡色半透明（不抢卡片正文视觉），悬停卡片或按钮时清晰高亮。
2. **顶部「关联对话」入口与浮层面板（`web/src/deck/SourcesPopover.tsx` + `DeckPage.tsx`）**：
   - 在 `DeckPage.tsx` 调用 `useDeckSources(deckId)` 获取 `sources`。
   - 当 `sources.length > 0` 时，在 `.deck-top` 工具栏（搜索按钮旁边）渲染一个图标按钮（`.sources-trigger`）：
     - 显示 `<SourcesListIcon />` + 紧凑数字角标 `{sources.length}`，`title="关联对话"`，当浮层打开或处于按对话筛选状态时带 `.on` 高亮样式。
   - 点击打开 `SourcesPopover`（点击外部或按 `Esc` 关闭）：
     - 标题：「关联对话」（或「关联来源」），显示总数。
     - 列表每项展示：
       - 对话标题（无标题时显示简化域名/链接），副行显示 `${s.cardCount} 张卡`（如有 `lastSyncedAt` 或 `updatedAt` 显示简短相对/日期时间）；
       - 点击条目（或「筛选」按钮）切换按该来源筛选当前卡片集的卡片（再次点击取消筛选）；当前已选中项高亮标识；
       - 「编辑」小图标按钮 `✎`：在当前行内展开简洁的标题 + 链接输入框和「保存 / 取消」，调用 `api.sources.update(s.id, { title, url })`，保存后刷新 `deckSources` 和 `items` 列表；
       - 「打开 ↗」纯图标按钮：调用 `window.open(s.url, '_blank', 'noopener,noreferrer')`。
   - **按对话筛选状态**：
     - `DeckPage.tsx` 新增 `sourceFilterId: ID | null` 状态；
     - 当 `sourceFilterId` 非空时：
       - 只展示 `c.source?.id === sourceFilterId` 的卡片（目录行按现有筛选逻辑隐藏空目录）；
       - 在卡片区上方显示一行清爽的筛选提示条（`.source-filter-bar`）：显示「正在筛选对话：<标题>（N 张卡）」 + 「打开对话 ↗」 + 「清除筛选」按钮。

---

## 第四步：编辑器来源链接设置（`web/src/editor/EditorModal.tsx`）

- 在编辑器弹窗底部或元数据区增加一个低调紧凑的「来源链接」输入行（不抢编辑正文空间）：
  - 若卡片已有 `source`，输入框显示 `source.url`（若已有 `source.title` 可在旁边以淡色提示或 tooltip 显示），并提供清空按钮 `×`；
  - 若卡片尚无来源，输入框 placeholder 为 `粘贴来源链接（如 ChatGPT 对话链接，可选）`；
  - 修改来源链接后纳入现有保存/自动保存逻辑：在 `api.items.create` / `api.items.update` 时传递 `sourceUrl`（清空时传 `null`），保存成功后刷新 `deckSources` 缓存。

---

## 第五步：样式与测试

1. 在 `web/src/styles/app.css` 中为 `.mini-card-source`、`.source-jump-btn`、`.sources-trigger`、`.sources-popover`、`.source-filter-bar`、编辑器来源行补齐浅色与深色模式（复用现有 CSS 变量）的清爽样式。
2. 补充测试：
   - `StudyModal.test.tsx`：验证有 `source` 的卡片右上角渲染外链图标按钮且 tooltip 含来源标题、点击调用 `window.open` 带 `?bnki_msg=`；验证复制卡片链接按钮图标为 `⌖`；无 `source` 时不渲染外链按钮。
   - `DeckPage.test.tsx`（或新增 `SourcesPopover.test.tsx`）：验证小卡片右上角纯图标渲染与点击跳转；验证顶部「关联对话」浮层展示列表、按对话筛选卡片与清除筛选、以及内联修改来源标题调用 `PATCH /api/sources/:id`。
   - `EditorModal.test.tsx`：验证编辑卡片时可以填写/清空来源链接并正确传给接口。

检查命令：
```sh
npx tsc -p web --noEmit && npx vitest run web/src/study/StudyModal.test.tsx web/src/pages/DeckPage.test.tsx web/src/editor/EditorModal.test.tsx
```
预期：类型检查无报错，测试全部通过。
