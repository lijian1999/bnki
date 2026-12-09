// 卡片集页的纯逻辑：目录块、行布局、插入/拖拽/移动的落点计算。不依赖 React 和网络。
import type { CardItem, ID, Item, SectionItem } from '@bnki/shared';
import { plainText } from '@bnki/shared/markdown';

/** 目录块：[目录本身的下标, 下一个同级或更高级目录的下标（没有就是 items.length）) */
export function sectionBlock(items: Item[], sectionId: string): [number, number] {
  const i = items.findIndex((x) => x.id === sectionId);
  if (i < 0) return [items.length, items.length];
  const level = (items[i] as SectionItem).level;
  for (let j = i + 1; j < items.length; j++) {
    const x = items[j];
    if (x.kind === 'section' && x.level <= level) return [i, j];
  }
  return [i, items.length];
}

/** 页面上要显示的行。q 是搜索词（去掉首尾空白、不区分大小写）。 */
export type Row =
  | { kind: 'section'; item: SectionItem; count: number } // count = 这个目录块里的卡片数（含子目录里的）
  | { kind: 'cards'; cards: CardItem[]; level: number }; // 连续的一组卡片，渲染成一个网格；level = 所属目录级别（0 = 不在目录下）

function isMatch(c: CardItem, q: string): boolean {
  return plainText(`${c.front} ${c.hint} ${c.back}`).toLowerCase().includes(q);
}

export function buildRows(items: Item[], q: string): Row[] {
  const query = q.trim().toLowerCase();
  const rows: Row[] = [];
  let grid: CardItem[] | null = null;
  // 当前这组卡片所属的目录级别，0 = 还没遇到目录
  let gridLevel = 0;
  // 折叠目录之后要隐藏到的层级（搜索时不用）
  let hiddenUntil: number | null = null;
  const flush = (): void => {
    if (grid) {
      rows.push({ kind: 'cards', cards: grid, level: gridLevel });
      grid = null;
    }
  };
  items.forEach((it, idx) => {
    if (it.kind === 'section') {
      if (!query && hiddenUntil !== null && it.level > hiddenUntil) return;
      hiddenUntil = null;
      flush();
      gridLevel = it.level;
      const [, end] = sectionBlock(items, it.id);
      let n = 0;
      for (let j = idx + 1; j < end; j++) if (items[j].kind === 'card') n++;
      rows.push({ kind: 'section', item: it, count: n });
      if (it.collapsed && !query) hiddenUntil = it.level;
    } else {
      if (hiddenUntil !== null) return;
      if (query && !isMatch(it, query)) return;
      if (!grid) grid = [];
      grid.push(it);
    }
  });
  flush();
  return rows;
}

/** 可见项 id（目录和卡片，按页面顺序），用于方向键、⇧ 点击、⌘A。 */
export function visibleIds(rows: Row[]): string[] {
  const out: string[] = [];
  for (const r of rows) if (r.kind === 'section') out.push(r.item.id);
  else for (const c of r.cards) out.push(c.id);
  return out;
}

/** 新建时的 afterId：选中项是折叠的目录时，返回它的目录块里最后一项的 id；否则返回选中项 id；没有选中返回 undefined（= 末尾）。 */
export function insertAfterId(items: Item[], selectedId: string | undefined): string | undefined {
  if (selectedId === undefined) return undefined;
  const it = items.find((x) => x.id === selectedId);
  if (!it) return undefined;
  if (it.kind === 'section' && it.collapsed) {
    const [, end] = sectionBlock(items, it.id);
    return items[end - 1].id;
  }
  return it.id;
}

/** 拖拽：把 dragId 放到 targetId 的前面（after=false）或后面（after=true）。
 *  拖的是目录且 onlyHeading=false 时带上整个目录块。
 *  extraIds 是一起移动的卡片（框选多张后拖其中一张时传整个选区）；目录项忽略，
 *  结果按 items 里的页面顺序排列。目标在被拖的块里时返回 null。 */
export function computeDrop(
  items: Item[],
  dragId: ID,
  targetId: ID,
  after: boolean,
  onlyHeading: boolean,
  extraIds: readonly ID[] = [],
): { ids: ID[]; afterId: ID | null } | null {
  const it = items.find((x) => x.id === dragId);
  if (!it) return null;
  const ids: ID[] =
    it.kind === 'section' && !onlyHeading
      ? items.slice(...sectionBlock(items, dragId)).map((x) => x.id)
      : it.kind === 'card'
        ? items.filter((x) => x.kind === 'card' && (x.id === dragId || extraIds.includes(x.id))).map((x) => x.id)
        : [dragId];
  if (ids.includes(targetId)) return null;
  const gone = new Set(ids);
  const rest = items.filter((x) => !gone.has(x.id));
  const t = rest.findIndex((x) => x.id === targetId);
  if (t < 0) return null;
  if (!after) return { ids, afterId: t > 0 ? rest[t - 1].id : null };
  const tgt = rest[t];
  if (tgt.kind === 'section' && tgt.collapsed) {
    const [, end] = sectionBlock(rest, targetId);
    return { ids, afterId: rest[end - 1].id };
  }
  return { ids, afterId: targetId };
}

/** 页面上一个可见项的位置，用来算“指针落在空隙里”时的落点。 */
export interface Anchor {
  id: ID;
  card: boolean;
  rect: { top: number; bottom: number; left: number; right: number };
}

/** 指针不在任何行/卡上（行间空隙、末尾空白）时的落点：
 *  指针落在某一行卡片的竖向范围里时按横向中点决定插到哪张卡前后；
 *  否则插到第一个“顶边在指针下方”的项前面，没有就追加到最后一项后面。 */
export function pickAnchor(anchors: Anchor[], x: number, y: number): { id: ID; after: boolean } | null {
  if (!anchors.length) return null;
  const band = anchors.filter((a) => a.card && y >= a.rect.top && y <= a.rect.bottom);
  if (band.length) {
    for (const a of band) {
      if (x < a.rect.left + (a.rect.right - a.rect.left) / 2) return { id: a.id, after: false };
    }
    return { id: band[band.length - 1].id, after: true };
  }
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    if (a.rect.top < y) continue;
    const prev = anchors[i - 1];
    // 目录和它的第一张卡之间：贴着目录“之后”，提示线是横线而不是卡片左边的竖线
    if (a.card && prev && !prev.card && prev.rect.bottom <= y) return { id: prev.id, after: true };
    return { id: a.id, after: false };
  }
  const last = anchors[anchors.length - 1];
  return { id: last.id, after: true };
}

/** 拖动块原来前面的那一项；null = 原本在最前面。撤销时把块放回它后面。 */
export function beforeBlock(items: Item[], ids: ID[]): ID | null {
  const i = items.findIndex((x) => x.id === ids[0]);
  return i > 0 ? items[i - 1].id : null;
}

/** 把卡片移到某个目录块的末尾（只移动卡片，目录忽略）。 */
export function moveToSectionEnd(items: Item[], ids: ID[], sectionId: ID): { ids: ID[]; afterId: ID | null } {
  const wanted = new Set(ids);
  const moving = items.filter((x) => wanted.has(x.id) && x.kind === 'card') as CardItem[];
  const moved = new Set(moving.map((c) => c.id));
  const rest = items.filter((x) => !moved.has(x.id));
  const [, end] = sectionBlock(rest, sectionId);
  return { ids: moving.map((c) => c.id), afterId: rest.length ? rest[end - 1].id : null };
}

/** 目录 → 它所在的各级上级目录 id（从外到内，不含自己）。 */
export function sectionAncestors(items: Item[], sectionId: ID): ID[] {
  const stack: SectionItem[] = [];
  for (const it of items) {
    if (it.kind !== 'section') continue;
    while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
    if (it.id === sectionId) return stack.map((s) => s.id);
    stack.push(it);
  }
  return [];
}

/** 卡片 → 它所在的各级目录 id（从外到内）。 */
export function sectionPaths(items: Item[]): Record<string, ID[]> {
  const out: Record<string, ID[]> = {};
  const stack: SectionItem[] = [];
  for (const it of items) {
    if (it.kind === 'section') {
      while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
      stack.push(it);
    } else {
      out[it.id] = stack.map((s) => s.id);
    }
  }
  return out;
}
