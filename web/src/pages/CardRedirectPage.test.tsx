// 卡片直达路由测试：/card/:cardId 查所在卡片集并跳 /deck/<deckId>?card=<id>&open=view。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { CardItem, SectionItem } from '@bnki/shared';
import CardRedirectPage from './CardRedirectPage';

vi.mock('../ui/toast', () => ({ toast: vi.fn() }));
import { toast } from '../ui/toast';

function Locator() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/card/:cardId" element={<CardRedirectPage />} />
        <Route path="*" element={<Locator />} />
      </Routes>
    </MemoryRouter>,
  );
}

const card = (id: string, deckId: string): CardItem => ({
  id,
  deckId,
  kind: 'card',
  position: 1,
  cardType: 'note',
  front: '正面',
  hint: '',
  back: '',
  color: 'default',
  createdAt: 1,
  updatedAt: 1,
  state: null,
});

const section = (id: string, deckId: string): SectionItem => ({
  id,
  deckId,
  kind: 'section',
  position: 1,
  level: 1,
  title: '目录',
  collapsed: false,
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(() => {
  vi.mocked(toast).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CardRedirectPage', () => {
  it('查到卡片后跳转到对应卡片集并带 open=view', async () => {
    const get = vi.fn(async (..._args: unknown[]) => ({ ok: true, status: 200, json: async () => card('c1', 'd9') }));
    vi.stubGlobal('fetch', get);
    renderAt('/card/c1');
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/deck/d9?card=c1&open=view'));
    expect(String(get.mock.calls[0]?.[0])).toBe('/api/items/c1');
  });

  it('卡片不存在时提示并回到首页', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'not_found', message: '条目不存在' }) }) as Response),
    );
    renderAt('/card/missing');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('卡片不存在或已删除'));
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/'));
  });

  it('目标不是卡片（例如目录 id）时提示并回到首页', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => section('s1', 'd9') })),
    );
    renderAt('/card/s1');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('卡片不存在或已删除'));
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/'));
  });
});
