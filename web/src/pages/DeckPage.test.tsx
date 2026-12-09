// 卡片集页交互测试：stub fetch 提供卡片集 d1（目录 A、笔记卡 c1、目录 B、到期的问答卡 c2）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, type CardItem, type CardState, type DeckSource, type DeckSummary, type Item, type Settings } from '@bnki/shared';
import { plainText } from '@bnki/shared/markdown';
import DeckPage from './DeckPage';
import Overlays from '../ui/Overlays';
import { useUI } from '../store';

let calls: { url: string; method: string; body?: unknown }[];
let itemsArr: Item[];
let sourcesArr: DeckSource[];

const reviewState: CardState = {
  state: 2, due: Date.now() - 86_400_000, stability: 5, difficulty: 5, elapsedDays: 1, scheduledDays: 5,
  learningSteps: 0, reps: 2, lapses: 0, lastReview: Date.now() - 5 * 86_400_000, mastered: false,
};

function baseItems(): Item[] {
  return [
    { id: 'A', deckId: 'd1', kind: 'section', position: 1, level: 1, title: '目录A', collapsed: false, createdAt: 1, updatedAt: 1 },
    { id: 'c1', deckId: 'd1', kind: 'card', position: 2, cardType: 'note', front: '这个{{挖空}}很关键', hint: '', back: '', color: 'default', createdAt: 1, updatedAt: 1, state: null,
      source: { id: 's1', kind: 'chatgpt', url: 'https://chatgpt.com/c/conv1', title: '进程调度讨论', ref: 'm1' } },
    { id: 'B', deckId: 'd1', kind: 'section', position: 3, level: 1, title: '目录B', collapsed: false, createdAt: 1, updatedAt: 1 },
    { id: 'c2', deckId: 'd1', kind: 'card', position: 4, cardType: 'qa', front: '问题2', hint: '', back: '答案2', color: 'default', createdAt: 1, updatedAt: 1, state: reviewState,
      source: { id: 's2', kind: 'url', url: 'https://example.com/article', title: '', ref: null } },
  ];
}

function baseSources(): DeckSource[] {
  return [
    { id: 's1', kind: 'chatgpt', externalId: 'conv1', url: 'https://chatgpt.com/c/conv1', title: '进程调度讨论', createdAt: 1, updatedAt: 2, cardCount: 1, lastSyncedAt: null },
    { id: 's2', kind: 'url', externalId: null, url: 'https://example.com/article', title: '', createdAt: 1, updatedAt: 3, cardCount: 1, lastSyncedAt: null },
  ];
}

function deckOf(): DeckSummary {
  return {
    id: 'd1', title: '我的卡片集', description: '', folderId: null, cover: null, pinnedAt: null,
    createdAt: Date.UTC(2026, 9, 22), updatedAt: Date.UTC(2026, 9, 22), openedAt: null, studiedAt: null, deletedAt: null,
    studyCfg: {}, displayCfg: {},
    counts: { total: 2, fresh: 1, due: 1, learned: 1, pct: 50, nextDue: null },
  };
}

let deckObj: DeckSummary;
let settingsOverride: Partial<Settings> = {};

function mockFetch() {
  const url = (u: unknown) => String(u).split('?')[0];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
      const path = url(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      let body: unknown;
      try {
        body = init?.body ? JSON.parse(init.body) : undefined;
      } catch {
        body = init?.body;
      }
      calls.push({ url: path, method, body });
      const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
      if (path === '/api/settings') return json({ ...DEFAULT_SETTINGS, ...settingsOverride });
      if (path === '/api/folders') return json([]);
      if (path === '/api/decks') return json([deckObj]);
      if (path === '/api/decks/d1' && method === 'GET') return json(deckObj);
      if (path === '/api/decks/d1/items') return json(itemsArr);
      if (path === '/api/decks/d1/sources') return json(sourcesArr);
      if (path === '/api/decks/d1/open') return json({ ok: true });
      if (path.startsWith('/api/sources/') && method === 'PATCH') {
        const id = path.split('/').pop()!;
        sourcesArr = sourcesArr.map((s) => (s.id === id ? ({ ...s, ...(body as object) } as DeckSource) : s));
        return json(sourcesArr.find((s) => s.id === id));
      }
      if (path === '/api/decks/d1' && method === 'PATCH') {
        deckObj = { ...deckObj, ...(body as object) } as DeckSummary;
        return json(deckObj);
      }
      if (path.startsWith('/api/items/') && method === 'PATCH') {
        const id = path.split('/').pop()!;
        itemsArr = itemsArr.map((x) => (x.id === id ? ({ ...x, ...(body as object) } as Item) : x));
        const it = itemsArr.find((x) => x.id === id);
        return json(it ?? { id });
      }
      if (path === '/api/items' && method === 'POST') {
        const b = body as { level: 1 | 2 | 3 | 4 | 5; title: string };
        const it: Item = { id: `S${itemsArr.length}`, deckId: 'd1', kind: 'section', position: itemsArr.length + 1, level: b.level, title: b.title, collapsed: false, createdAt: 1, updatedAt: 1 };
        itemsArr = [...itemsArr, it];
        return json(it);
      }
      if (path === '/api/items/delete') {
        const ids = (body as { ids: string[] }).ids;
        itemsArr = itemsArr.filter((x) => !ids.includes(x.id));
        return json({ ok: true });
      }
      if (path === '/api/items/restore') {
        itemsArr = baseItems();
        return json({ ok: true });
      }
      return json({ ok: true });
    }),
  );
}

function renderDeck(path = '/deck/d1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/deck/:deckId" element={<DeckPage />} />
        </Routes>
        <Overlays />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls = [];
  itemsArr = baseItems();
  sourcesArr = baseSources();
  deckObj = deckOf();
  settingsOverride = {};
  mockFetch();
});

afterEach(() => {
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Escape' });
  });
  cleanup();
  vi.unstubAllGlobals();
});

const waitTitle = async () => {
  await waitFor(() => expect(screen.getByDisplayValue('我的卡片集')).toBeTruthy());
};

describe('卡片集页', () => {
  it('显示标题、目录和卡片', async () => {
    const { container } = renderDeck();
    await waitTitle();
    // 目录行和侧边目录各显示一次，不用 getByText 避免多匹配
    expect(container.querySelectorAll('.section-h')).toHaveLength(2);
    expect(container.querySelectorAll('.mini-card')).toHaveLength(2);
    expect(container.textContent).toContain('目录A');
    expect(container.textContent).toContain('目录B');
    expect(container.querySelector('.cloze')).toBeTruthy();
    const due = container.querySelector('.state-dot.due');
    expect(due?.textContent).toBe('需复习');
  });

  it('点目录 A 的折叠箭头：PATCH collapsed 并隐藏块内卡片', async () => {
    const { container } = renderDeck();
    await waitTitle();
    const caret = container.querySelectorAll('.section-h .caret')[0];
    fireEvent.click(caret);
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'PATCH' && c.url === '/api/items/A' && (c.body as { collapsed?: boolean })?.collapsed === true)).toBe(true);
    });
    await waitFor(() => expect(container.textContent).not.toContain('这个挖空很关键'));
    expect(container.textContent).toContain('答案2');
  });

  it('目录改名时行不可拖拽，点击或双击输入框不清掉选中项', async () => {
    const { container } = renderDeck();
    await waitTitle();
    const rowA = container.querySelector('.section-h[data-item="A"]') as HTMLElement;
    fireEvent.click(rowA);
    await waitFor(() => expect(rowA.classList.contains('sel')).toBe(true));
    fireEvent.doubleClick(rowA);
    const input = await waitFor(() => {
      const el = container.querySelector('#rename-input') as HTMLInputElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    // 改名时外层目录行不再是拖拽源，输入框里拖选文字不会被行拖拽接走
    expect(rowA.getAttribute('draggable')).toBe('false');
    fireEvent.click(input);
    expect(rowA.classList.contains('sel')).toBe(true);
    fireEvent.doubleClick(input);
    expect(rowA.classList.contains('sel')).toBe(true);
  });

  it('点目录面板的嵌套目录：展开所有上级目录并滚到该目录标题', async () => {
    itemsArr = [
      { id: 'A', deckId: 'd1', kind: 'section', position: 1, level: 1, title: '目录A', collapsed: true, createdAt: 1, updatedAt: 1 },
      { id: 'B', deckId: 'd1', kind: 'section', position: 2, level: 2, title: '目录B', collapsed: true, createdAt: 1, updatedAt: 1 },
      { id: 'c1', deckId: 'd1', kind: 'card', position: 3, cardType: 'note', front: '嵌套卡片', hint: '', back: '', color: 'default', createdAt: 1, updatedAt: 1, state: null },
    ];
    const main = document.createElement('main');
    main.id = 'main';
    main.scrollTo = vi.fn();
    document.body.appendChild(main);
    renderDeck();
    await waitTitle();
    fireEvent.click(screen.getByText('目录B'));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'PATCH' && c.url === '/api/items/A' && (c.body as { collapsed?: boolean })?.collapsed === false)).toBe(true);
      expect(calls.some((c) => c.method === 'PATCH' && c.url === '/api/items/B' && (c.body as { collapsed?: boolean })?.collapsed === false)).toBe(true);
    });
    await waitFor(() => expect(main.scrollTo).toHaveBeenCalled());
    main.remove();
  });

  it('新建目录沿用上次新建的级别，新建后改过级别的按改后的算', async () => {
    localStorage.removeItem('bnki.lastSection.d1');
    // 浮动工具栏挂在 #main 上
    const main = document.createElement('main');
    main.id = 'main';
    document.body.appendChild(main);
    const { container } = renderDeck();
    await waitTitle();
    const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/items').map((c) => (c.body as { level: number }).level);
    fireEvent.click(screen.getByText('☰ 新建目录'));
    await waitFor(() => expect(posts()).toEqual([1]));
    // 新目录是选中状态，从浮动工具栏改成二级
    fireEvent.click(await screen.findByTitle('目录级别'));
    fireEvent.click(await screen.findByText('二级目录'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && (c.body as { level?: number })?.level === 2)).toBe(true));
    expect(JSON.parse(localStorage.getItem('bnki.lastSection.d1')!)).toEqual({ id: 'S4', level: 2 });
    // 取消选中后再新建：沿用二级
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    await waitFor(() => expect(container.querySelector('.section-h.sel')).toBeNull());
    fireEvent.click(screen.getByText('☰ 新建目录'));
    await waitFor(() => expect(posts()).toEqual([1, 2]));
    localStorage.removeItem('bnki.lastSection.d1');
    main.remove();
  });

  it('选中卡片按 Backspace：删除并出现撤销', async () => {
    renderDeck();
    await waitTitle();
    const cards = document.querySelectorAll('.mini-card');
    fireEvent.click(cards[0]);
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.url === '/api/items/delete' && JSON.stringify((c.body as { ids: string[] })?.ids) === '["c1"]')).toBe(true);
    });
    expect(await screen.findByText('撤销')).toBeTruthy();
  });

  it('框选多张后拖其中一张：整块一起移动', async () => {
    itemsArr = [
      { id: 'A', deckId: 'd1', kind: 'section', position: 1, level: 1, title: '目录A', collapsed: false, createdAt: 1, updatedAt: 1 },
      ...['c1', 'c2', 'c3', 'c4'].map((id, i): CardItem => ({
        id, deckId: 'd1', kind: 'card', position: i + 2, cardType: 'note',
        front: `卡片${id}`, hint: '', back: '', color: 'default', createdAt: 1, updatedAt: 1, state: null,
      })),
    ];
    const { container } = renderDeck();
    await waitTitle();
    const cardEl = (id: string) => container.querySelector(`.mini-card[data-item="${id}"]`) as HTMLElement;
    fireEvent.click(cardEl('c1'));
    fireEvent.click(cardEl('c2'), { metaKey: true });
    await waitFor(() => {
      expect(cardEl('c1').classList.contains('sel')).toBe(true);
      expect(cardEl('c2').classList.contains('sel')).toBe(true);
    });
    const dt = { effectAllowed: '' };
    fireEvent.dragStart(cardEl('c1'), { dataTransfer: dt });
    // 拖拽中的两张卡都标成 dragging，不是只有按住的那一张
    expect(cardEl('c1').classList.contains('dragging')).toBe(true);
    expect(cardEl('c2').classList.contains('dragging')).toBe(true);
    fireEvent.dragOver(cardEl('c4'), { dataTransfer: dt, clientX: 0, clientY: 0 });
    fireEvent.drop(cardEl('c4'), { dataTransfer: dt, clientX: 0, clientY: 0 });
    await waitFor(() => {
      const mv = calls.find((c) => c.method === 'POST' && c.url === '/api/items/move');
      expect(mv).toBeTruthy();
      expect((mv!.body as { ids: string[]; afterId: string }).ids).toEqual(['c1', 'c2']);
      expect((mv!.body as { ids: string[]; afterId: string }).afterId).toBe('c3');
    });
  });

  it('搜索只留命中的卡片并高亮', async () => {
    const { container } = renderDeck();
    await waitTitle();
    const btn = Array.from(document.querySelectorAll('.icon-btn')).find((b) => b.textContent === '⌕');
    expect(btn).toBeTruthy();
    fireEvent.click(btn!);
    const input = await waitFor(() => {
      const el = document.getElementById('deck-search') as HTMLInputElement;
      expect(el).toBeTruthy();
      return el;
    });
    fireEvent.change(input, { target: { value: '挖空' } });
    await waitFor(() => expect(container.textContent).not.toContain('问题2'));
    expect(container.textContent).toContain('这个挖空很关键');
    expect(container.querySelectorAll('.mini-card')).toHaveLength(1);
    expect(container.querySelector('mark.hit')).toBeTruthy();
  });

  it('空卡片集显示引导', async () => {
    itemsArr = [];
    renderDeck();
    await waitTitle();
    expect(screen.getByText('开始搭建你的卡片集')).toBeTruthy();
  });

  it('?card= 定位：展开所在目录并选中卡片', async () => {
    itemsArr = itemsArr.map((x) => (x.id === 'B' ? { ...x, collapsed: true } : x));
    Element.prototype.scrollIntoView = vi.fn();
    renderDeck('/deck/d1?card=c2');
    await waitFor(() => {
      const el = document.querySelector('.mini-card[data-item="c2"]');
      expect(el?.classList.contains('sel')).toBe(true);
    });
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === 'PATCH' && c.url === '/api/items/B' && (c.body as { collapsed?: boolean })?.collapsed === false,
        ),
      ).toBe(true);
    });
  });

  it('朗读：点按钮开始朗读，再点停止', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const speak = vi.fn();
    const cancel = vi.fn();
    class Utterance {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel });
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    renderDeck();
    await waitTitle();
    const btn = Array.from(document.querySelectorAll('.icon-btn')).find((b) => b.getAttribute('title') === '朗读');
    expect(btn).toBeTruthy();
    fireEvent.click(btn!);
    await waitFor(() => expect(speak).toHaveBeenCalled());
    const first = itemsArr.find((x) => x.kind === 'card') as CardItem;
    expect((speak.mock.calls[0]?.[0] as Utterance).text).toBe(plainText(first.front));
    const stop = Array.from(document.querySelectorAll('.icon-btn')).find((b) => b.getAttribute('title') === '停止朗读');
    expect(stop).toBeTruthy();
    fireEvent.click(stop!);
    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------- 朗读（按设置）

/** 最小 SpeechSynthesisUtterance：记录 text，测试里可以手动调它的 onend。 */
class FakeUtter {
  text: string;
  rate = 1;
  lang = '';
  onend: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

function stubSpeech(): { speak: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> } {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtter);
  return { speak, cancel };
}

const spokenText = (speak: ReturnType<typeof vi.fn>, i: number): string => (speak.mock.calls[i]?.[0] as FakeUtter | undefined)?.text ?? '';

function clickSpeakBtn(): void {
  const btn = Array.from(document.querySelectorAll('.icon-btn')).find((b) => b.getAttribute('title') === '朗读');
  expect(btn).toBeTruthy();
  fireEvent.click(btn!);
}

describe('朗读（按设置）', () => {
  beforeEach(() => {
    useUI.getState().closeStudy();
  });
  it('loop：读完最后一张从第一张重新开始', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { speak } = stubSpeech();
    settingsOverride = { ttsMode: 'loop' };
    renderDeck();
    await waitTitle();
    clickSpeakBtn();
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    const u1 = speak.mock.calls[0]?.[0] as FakeUtter;
    act(() => u1.onend?.());
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(2));
    const u2 = speak.mock.calls[1]?.[0] as FakeUtter;
    act(() => u2.onend?.());
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(3));
    // 第三条 = 回到第一张卡
    const first = itemsArr.find((x) => x.kind === 'card') as CardItem;
    expect(spokenText(speak, 2)).toBe(plainText(first.front));
    expect(spokenText(speak, 2)).toBe(spokenText(speak, 0));
  });

  it('visible 且答案关着：问答卡只读正面', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { speak } = stubSpeech();
    settingsOverride = { ttsScope: 'visible' };
    deckObj = { ...deckObj, displayCfg: { ...deckObj.displayCfg, showAnswer: false } };
    renderDeck();
    await waitTitle();
    clickSpeakBtn();
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    // 第一张是笔记卡，触发它的 onend 才轮到问答卡
    act(() => (speak.mock.calls[0]?.[0] as FakeUtter).onend?.());
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(2));
    const qa = itemsArr.find((x) => x.kind === 'card' && x.cardType === 'qa') as CardItem;
    expect(spokenText(speak, 1)).toBe(plainText(qa.front));
    expect(spokenText(speak, 1)).not.toContain('答案2');
  });
});

describe('卡片直达与复制链接', () => {
  beforeEach(() => {
    useUI.getState().closeStudy();
  });

  it('带 ?card=<id>&open=view 时展开折叠目录并直接打开预览弹窗', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    itemsArr = baseItems().map((x) => (x.id === 'B' && x.kind === 'section' ? { ...x, collapsed: true } : x));
    renderDeck('/deck/d1?card=c2&open=view');
    await waitTitle();
    await waitFor(() => {
      const st = useUI.getState().study;
      expect(st).toBeTruthy();
      expect(st?.viewer).toBe(true);
      if (st?.viewer) {
        expect(st.deckId).toBe('d1');
        expect(st.cardId).toBe('c2');
        expect(st.cardIds).toContain('c2');
      }
    });
  });

  it('卡片菜单点击“复制卡片定位链接”写入 /card/<id>', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    // FloatToolbar 依赖 #main 容器
    const main = document.createElement('main');
    main.id = 'main';
    document.body.appendChild(main);
    try {
      const { container } = renderDeck();
      await waitTitle();
      const cardEl = container.querySelector<HTMLElement>('.mini-card[data-item="c1"]');
      expect(cardEl).toBeTruthy();
      fireEvent.click(cardEl!);
      const moreBtn = await waitFor(() => {
        const b = main.querySelector<HTMLButtonElement>('button[title="更多"]');
        expect(b).toBeTruthy();
        return b!;
      });
      fireEvent.click(moreBtn);
      const copyItem = await screen.findByText('复制卡片定位链接');
      fireEvent.click(copyItem);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/card/c1`));
    } finally {
      main.remove();
    }
  });
});

describe('卡片来源', () => {
  it('小卡片右上角纯图标：点击打开来源且不选中卡片', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const { container } = renderDeck();
    await waitTitle();
    const card = container.querySelector('.mini-card[data-item="c1"]') as HTMLElement;
    const btn = card.querySelector('.mini-card-source') as HTMLElement | null;
    expect(btn).toBeTruthy();
    expect(btn!.getAttribute('title')).toBe('打开原对话：进程调度讨论');
    expect(btn!.getAttribute('aria-label')).toBe('打开原对话：进程调度讨论');
    expect(btn!.textContent).toBe(''); // 纯图标，不显示文字链接
    fireEvent.click(btn!);
    expect(open).toHaveBeenCalledWith('https://chatgpt.com/c/conv1?bnki_msg=m1', '_blank', 'noopener,noreferrer');
    expect(card.classList.contains('sel')).toBe(false);
  });

  it('顶部关联对话浮层：展示列表、按对话筛选卡片并清除筛选', async () => {
    const { container } = renderDeck();
    await waitTitle();
    const trigger = container.querySelector('.sources-trigger') as HTMLElement;
    expect(trigger).toBeTruthy();
    expect(trigger.getAttribute('title')).toBe('关联对话');
    expect(trigger.textContent).toContain('2');

    fireEvent.click(trigger);
    await waitFor(() => expect(container.querySelector('.sources-popover')).toBeTruthy());
    expect(container.textContent).toContain('进程调度讨论');
    expect(container.textContent).toContain('example.com');
    expect(container.textContent).toContain('1 张卡');

    const item = Array.from(container.querySelectorAll('.source-item')).find((el) => el.textContent?.includes('进程调度讨论'))!;
    fireEvent.click(item);
    await waitFor(() => expect(container.querySelector('.source-filter-bar')).toBeTruthy());
    expect(container.textContent).toContain('正在筛选对话：进程调度讨论（1 张卡）');
    expect(container.querySelectorAll('.mini-card')).toHaveLength(1);
    expect(container.querySelector('.mini-card[data-item="c1"]')).toBeTruthy();
    expect(container.querySelector('.mini-card[data-item="c2"]')).toBeNull();
    expect(trigger.classList.contains('on')).toBe(true);

    fireEvent.click(screen.getByText('清除筛选'));
    await waitFor(() => expect(container.querySelector('.source-filter-bar')).toBeNull());
    expect(container.querySelectorAll('.mini-card')).toHaveLength(2);
  });

  it('浮层内联修改来源标题：PATCH /api/sources/:id 并刷新列表', async () => {
    const { container } = renderDeck();
    await waitTitle();
    fireEvent.click(container.querySelector('.sources-trigger') as HTMLElement);
    await waitFor(() => expect(container.querySelector('.sources-popover')).toBeTruthy());

    const item = Array.from(container.querySelectorAll('.source-item')).find((el) => el.textContent?.includes('进程调度讨论'))!;
    fireEvent.click(item.querySelector('button[title="编辑来源"]') as HTMLElement);
    const inputs = item.querySelectorAll('input');
    expect(inputs).toHaveLength(2);
    fireEvent.change(inputs[0], { target: { value: '改名后的对话' } });
    fireEvent.click(Array.from(item.querySelectorAll('button')).find((b) => b.textContent === '保存')!);

    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === 'PATCH' && c.url === '/api/sources/s1' && (c.body as { title?: string })?.title === '改名后的对话',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(container.textContent).toContain('改名后的对话'));
  });
});
