// 纯逻辑单元测试：目录块、行布局、落点计算。数据自己造。
import { describe, expect, it } from 'vitest';
import type { CardItem, Item, SectionItem } from '@bnki/shared';
import { beforeBlock, buildRows, computeDrop, insertAfterId, moveToSectionEnd, pickAnchor, sectionAncestors, sectionBlock, visibleIds, type Anchor } from './model';

function sec(id: string, level: 1 | 2 | 3, collapsed = false): SectionItem {
  return {
    id, deckId: 'd1', kind: 'section', position: 0, level,
    title: `目录${id}`, collapsed, createdAt: 1, updatedAt: 1,
  };
}

function card(id: string, front = `内容${id}`, hint = '', back = ''): CardItem {
  return {
    id, deckId: 'd1', kind: 'card', position: 0, cardType: 'note',
    front, hint, back, color: 'default', createdAt: 1, updatedAt: 1, state: null,
  };
}

describe('sectionBlock', () => {
  it('返回目录块的起止下标', () => {
    // 说明：按 sectionBlock 的定义（下一个同级或更高级目录截断），示例里的 C 得是 A 的嵌套子目录（level 2）才满足 A=[0,5)、B=[2,4)
    const items: Item[] = [sec('A', 1), card('a1'), sec('B', 2), card('b1'), sec('C', 2)];
    expect(sectionBlock(items, 'A')).toEqual([0, 5]);
    expect(sectionBlock(items, 'B')).toEqual([2, 4]);
  });
});

describe('sectionAncestors', () => {
  const items: Item[] = [sec('A', 1), sec('B', 2), sec('C', 3), card('c1'), sec('D', 2), sec('E', 1)];

  it('返回从外到内的上级目录，不含自己', () => {
    expect(sectionAncestors(items, 'C')).toEqual(['A', 'B']);
    expect(sectionAncestors(items, 'D')).toEqual(['A']);
    expect(sectionAncestors(items, 'E')).toEqual([]);
  });

  it('卡片或不存在时返回空', () => {
    expect(sectionAncestors(items, 'c1')).toEqual([]);
    expect(sectionAncestors(items, '不存在')).toEqual([]);
  });
});

describe('buildRows', () => {
  const items: Item[] = [sec('A', 1), card('c1'), sec('B', 2), card('c2'), card('c3'), sec('C', 1)];

  it('折叠时隐藏块内全部内容，count 含子目录卡片', () => {
    const a = sec('A', 1, true);
    const rows = buildRows([a, ...items.slice(1)], '');
    expect(rows.map((r) => (r.kind === 'section' ? r.item.id : 'cards'))).toEqual(['A', 'C']);
    const rowA = rows[0];
    expect(rowA.kind === 'section' && rowA.count).toBe(3);
  });

  it('展开时目录和卡片按顺序出现，连续卡片合成一行', () => {
    const rows = buildRows(items, '');
    expect(rows.map((r) => (r.kind === 'section' ? `s:${r.item.id}` : `g:${r.cards.map((c) => c.id).join(',')}`))).toEqual([
      's:A', 'g:c1', 's:B', 'g:c2,c3', 's:C',
    ]);
    expect(visibleIds(rows)).toEqual(['A', 'c1', 'B', 'c2', 'c3', 'C']);
  });

  it('卡片行带上所属目录级别，不在目录下的为 0', () => {
    const items: Item[] = [card('c0'), sec('A', 1), card('c1'), sec('B', 2), card('c2'), sec('C', 1), card('c3')];
    const levels = buildRows(items, '').flatMap((r) => (r.kind === 'cards' ? [r.level] : []));
    expect(levels).toEqual([0, 1, 2, 1]);
  });

  it('搜索时忽略折叠，只显示命中的卡片', () => {
    const a = sec('A', 1, true);
    const items2: Item[] = [a, card('c1', '苹果'), sec('B', 2), card('c2', '橘子')];
    const rows = buildRows(items2, '橘子');
    expect(rows.map((r) => (r.kind === 'section' ? `s:${r.item.id}` : `g:${r.cards.map((c) => c.id).join(',')}`))).toEqual([
      's:A', 's:B', 'g:c2',
    ]);
    expect(buildRows(items2, '不存在').some((r) => r.kind === 'cards')).toBe(false);
  });

  it('命中搜索词时折叠目录仍显示其块内卡片', () => {
    const a = sec('A', 1, true);
    const rows = buildRows([a, card('c1', '挖空'), sec('B', 2), card('c2', '别的')], '挖空');
    expect(visibleIds(rows)).toContain('c1');
    expect(visibleIds(rows)).not.toContain('c2');
  });
});

describe('insertAfterId', () => {
  const items: Item[] = [sec('A', 1, true), sec('s', 2), card('b1'), sec('C', 1)];

  it('选中折叠目录 → 块里最后一项', () => {
    expect(insertAfterId(items, 'A')).toBe('b1');
  });
  it('选中展开项 → 它自己', () => {
    expect(insertAfterId(items, 'C')).toBe('C');
  });
  it('没有选中 → undefined', () => {
    expect(insertAfterId(items, undefined)).toBeUndefined();
  });
});

describe('computeDrop', () => {
  it('卡片拖到另一张卡片前面', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), card('3')];
    expect(computeDrop(items, '3', '1', false, false)).toEqual({ ids: ['3'], afterId: 'A' });
  });

  it('带块拖拽时目标在块里返回 null', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), card('3')];
    expect(computeDrop(items, 'A', '3', true, false)).toBeNull();
  });

  it('只拖目录标题（onlyHeading）到块内后面', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), card('3')];
    expect(computeDrop(items, 'A', '3', true, true)).toEqual({ ids: ['A'], afterId: '3' });
  });

  it('拖到第一项前面 afterId 为 null', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2')];
    expect(computeDrop(items, '2', 'A', false, false)).toEqual({ ids: ['2'], afterId: null });
  });

  it('目标折叠目录时 afterId 是它块里最后一项', () => {
    const items: Item[] = [sec('A', 1), card('1'), sec('B', 1, true), card('2')];
    expect(computeDrop(items, '1', 'B', true, false)).toEqual({ ids: ['1'], afterId: '2' });
  });

  it('框选多张后拖其中一张：选区里的卡片一起移动，按页面顺序排列', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), card('3'), card('4')];
    // 选区顺序来自点击先后，结果要按 items 顺序
    expect(computeDrop(items, '3', '4', true, false, ['3', '1'])).toEqual({ ids: ['1', '3'], afterId: '4' });
    expect(computeDrop(items, '1', '4', false, false, ['1', '3'])).toEqual({ ids: ['1', '3'], afterId: '2' });
  });

  it('选区里的目录不跟着卡片走', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), sec('B', 1), card('3')];
    expect(computeDrop(items, '1', '3', false, false, ['1', 'B'])).toEqual({ ids: ['1'], afterId: 'B' });
  });

  it('拖拽目标本身在选区里时返回 null', () => {
    const items: Item[] = [sec('A', 1), card('1'), card('2'), card('3')];
    expect(computeDrop(items, '1', '2', false, false, ['1', '2'])).toBeNull();
  });
});

describe('beforeBlock', () => {
  it('返回块前面那一项；块在最前面时为 null', () => {
    const items: Item[] = [sec('A', 1), card('1'), sec('B', 1), card('2')];
    expect(beforeBlock(items, ['B', '2'])).toBe('1');
    expect(beforeBlock(items, ['A', '1'])).toBeNull();
  });
});

describe('pickAnchor', () => {
  const sec = (id: string, top: number): Anchor => ({ id, card: false, rect: { top, bottom: top + 40, left: 0, right: 800 } });
  const card = (id: string, top: number, left: number, width = 200): Anchor => ({
    id, card: true, rect: { top, bottom: top + 200, left, right: left + width },
  });

  it('行间空隙：插到下一行前面', () => {
    expect(pickAnchor([sec('a', 0), sec('b', 58)], 400, 50)).toEqual({ id: 'b', after: false });
  });

  it('目录和它的第一张卡之间：贴着目录之后（提示线是横线）', () => {
    expect(pickAnchor([sec('a', 0), card('c1', 68, 0), card('c2', 68, 220)], 400, 60)).toEqual({ id: 'a', after: true });
  });

  it('两张卡之间 / 卡片下方：仍然按卡片算', () => {
    expect(pickAnchor([sec('a', 0), card('c1', 68, 0), card('c2', 68, 220)], 400, 300)).toEqual({ id: 'c2', after: true });
  });

  it('列表末尾的空白：追加到最后一项后面', () => {
    expect(pickAnchor([sec('a', 0), sec('b', 58)], 400, 900)).toEqual({ id: 'b', after: true });
  });

  it('卡片横向空隙：按中点插到右边卡前面，右边没有就接在最后一张后面', () => {
    expect(pickAnchor([card('c1', 0, 0), card('c2', 0, 220)], 150, 100)).toEqual({ id: 'c2', after: false });
    expect(pickAnchor([card('c1', 0, 0), card('c2', 0, 220)], 500, 100)).toEqual({ id: 'c2', after: true });
  });

  it('没有可见项时返回 null', () => {
    expect(pickAnchor([], 0, 0)).toBeNull();
  });
});

describe('moveToSectionEnd', () => {
  it('卡片移到目录块末尾，忽略目录 id', () => {
    const items: Item[] = [sec('A', 1), card('c1'), sec('B', 1), card('c2'), card('c3')];
    expect(moveToSectionEnd(items, ['c1', 'A'], 'B')).toEqual({ ids: ['c1'], afterId: 'c3' });
    // 卡片本来就在 A 块最前时，块末尾仍是 A 后面紧接的位置
    expect(moveToSectionEnd(items, ['c1'], 'A')).toEqual({ ids: ['c1'], afterId: 'A' });
  });
});
