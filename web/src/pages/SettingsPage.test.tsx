// 设置页：显示设置内容、改选项立刻 PUT、间隔预览、立即备份接口。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, type Settings } from '@bnki/shared';
import SettingsPage from './SettingsPage';
import Overlays from '../ui/Overlays';

let calls: { url: string; method: string; body?: unknown }[];
let llmResult: { ok: boolean; latencyMs?: number; model?: string; error?: string } | undefined;

function mockFetch() {
  const settings: Settings = { ...DEFAULT_SETTINGS, dataDir: '/tmp/bnki' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url === '/api/settings/llm/test') {
        return { ok: true, status: 200, json: async () => llmResult ?? { ok: true, latencyMs: 120, model: 'test-m' } } as Response;
      }
      if (url.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => settings } as Response;
      if (url.startsWith('/api/backups')) return { ok: true, status: 200, json: async () => [] } as Response;
      if (url === '/api/backup') return { ok: true, status: 200, json: async () => ({ name: '20261022-180000' }) } as Response;
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    }),
  );
}

beforeEach(() => {
  calls = [];
  llmResult = undefined;
  mockFetch();
});

afterEach(() => {
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Escape' });
  });
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SettingsPage />
      <Overlays />
    </QueryClientProvider>,
  );
}

/** 找到「本地模型（智能切分）」分组。 */
function llmGroup(): HTMLElement {
  const groups = Array.from(document.querySelectorAll<HTMLElement>('.set-group'));
  const group = groups.find((el) => el.querySelector('h3')?.textContent === '本地模型（智能切分）');
  if (!group) throw new Error('未找到本地模型分组');
  return group;
}

describe('系统设置页', () => {
  it('显示数据目录', async () => {
    const { container } = renderSettings();
    await waitFor(() => expect(screen.getByText('系统设置')).toBeTruthy());
    expect(container.textContent).toContain('/tmp/bnki');
  });

  it('点外观的深色发出 PUT /api/settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByText('外观')).toBeTruthy());
    fireEvent.click(screen.getByText('深色'));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.url === '/api/settings' && JSON.stringify(c.body) === '{"theme":"dark"}')).toBe(true),
    );
  });

  it('间隔预览那一行用箭头连接', async () => {
    const { container } = renderSettings();
    await waitFor(() => expect(container.textContent).toContain('新卡一直点'));
    const row = Array.from(container.querySelectorAll('.set-row')).find((el) => el.textContent?.includes('新卡一直点'));
    expect(row?.textContent).toContain('→');
  });

  it('点立即备份调用 POST /api/backup', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByText('自动备份')).toBeTruthy());
    fireEvent.click(screen.getByText('立即备份'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/backup')).toBe(true));
    await waitFor(() => expect(screen.getByText('已备份：20261022-180000')).toBeTruthy());
  });

  it('显示本地模型分组，默认开关关闭、地址与模型为空', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByText('系统设置')).toBeTruthy());
    const group = llmGroup();
    expect(group.querySelector('.switch')?.className).not.toContain('on');
    const inputs = Array.from(group.querySelectorAll<HTMLInputElement>('input.text-input'));
    expect(inputs).toHaveLength(3);
    expect(inputs[0]?.value).toBe('');
    expect(inputs[1]?.value).toBe('');
    expect(inputs[2]?.value).toBe('');
    expect(inputs[2]?.type).toBe('password');
  });

  it('点启用开关发出 PUT /api/settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByText('系统设置')).toBeTruthy());
    fireEvent.click(llmGroup().querySelector('.switch') as HTMLElement);
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'PUT' && c.url === '/api/settings' && JSON.stringify(c.body) === '{"llmEnabled":true}'),
      ).toBe(true),
    );
  });

  it('修改接口地址并失焦发出 PUT /api/settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByText('系统设置')).toBeTruthy());
    const input = screen.getByPlaceholderText('http://127.0.0.1:12345/v1');
    fireEvent.change(input, { target: { value: 'http://127.0.0.1:12345/v1' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'PUT' &&
            c.url === '/api/settings' &&
            JSON.stringify(c.body) === '{"llmBaseUrl":"http://127.0.0.1:12345/v1"}',
        ),
      ).toBe(true),
    );
  });

  it('测试连接成功时展示耗时', async () => {
    llmResult = { ok: true, latencyMs: 120, model: 'test-m' };
    renderSettings();
    await waitFor(() => expect(screen.getByText('测试连接')).toBeTruthy());
    fireEvent.click(screen.getByText('测试连接'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/settings/llm/test')).toBe(true));
    await waitFor(() => expect(screen.getAllByText('连接成功（120 ms）').length).toBeGreaterThan(0));
  });

  it('测试连接失败时展示失败原因', async () => {
    llmResult = { ok: false, error: '连接超时' };
    renderSettings();
    await waitFor(() => expect(screen.getByText('测试连接')).toBeTruthy());
    fireEvent.click(screen.getByText('测试连接'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/settings/llm/test')).toBe(true));
    await waitFor(() => expect(screen.getAllByText('连接失败：连接超时').length).toBeGreaterThan(0));
  });
});
