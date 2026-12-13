// 设置接口测试（contracts.md §3.6）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../app';
import type { Settings } from '@bnki/shared';

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bnki-'));
  return await buildApp({ dataDir: dir, memory: true });
}

describe('settings 接口', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('GET 返回默认设置，dataDir 是运行时目录', async () => {
    const { app, ctx } = await setup();
    const res = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(res.statusCode).toBe(200);
    const s = res.json() as Settings & { dataDir: string };
    expect(s.retention).toBe(0.9);
    expect(s.dataDir).toBe(ctx.dataDir);
    expect(s.llmEnabled).toBe(false);
    expect(s.llmBaseUrl).toBe('');
    expect(s.llmModel).toBe('');
    expect(s.llmApiKey).toBe('');
    await app.close();
  });

  it('PUT 后 GET 能读回新值', async () => {
    const { app } = await setup();
    const put = await app.inject({ method: 'PUT', url: '/api/settings', payload: { retention: 0.85, theme: 'dark' } });
    expect(put.statusCode).toBe(200);
    expect((put.json() as Settings).retention).toBe(0.85);
    const res = await app.inject({ method: 'GET', url: '/api/settings' });
    const s = res.json() as Settings;
    expect(s.retention).toBe(0.85);
    expect(s.theme).toBe('dark');
    await app.close();
  });

  it('越界、未知键、非法枚举都返回 400', async () => {
    const { app } = await setup();
    for (const payload of [{ retention: 2 }, { foo: 1 }, { dayHour: 3 }]) {
      const res = await app.inject({ method: 'PUT', url: '/api/settings', payload });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });

  it('PUT 可更新 LLM 设置并自动 trim，非法接口地址返回 400', async () => {
    const { app } = await setup();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        llmEnabled: true,
        llmBaseUrl: '  http://127.0.0.1:12345/v1  ',
        llmModel: '  local-model  ',
        llmApiKey: '  secret-key  ',
      },
    });
    expect(put.statusCode).toBe(200);
    const s = put.json() as Settings;
    expect(s.llmEnabled).toBe(true);
    expect(s.llmBaseUrl).toBe('http://127.0.0.1:12345/v1');
    expect(s.llmModel).toBe('local-model');
    expect(s.llmApiKey).toBe('  secret-key  ');

    const bad = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { llmBaseUrl: 'ftp://x' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'bad_request', message: 'llmBaseUrl 必须以 http:// 或 https:// 开头' });
    await app.close();
  });
});

describe('POST /api/settings/llm/test', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function enableLlm() {
    const { app, ctx } = await setup();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { llmEnabled: true, llmBaseUrl: 'http://127.0.0.1:12345/v1', llmModel: 'local-model' },
    });
    expect(put.statusCode).toBe(200);
    return { app, ctx };
  }

  it('缺少接口地址或模型名称返回 400', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/settings/llm/test', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ message: '请先填写接口地址与模型名称' });

    const badUrl = await app.inject({
      method: 'POST',
      url: '/api/settings/llm/test',
      payload: { llmBaseUrl: 'ftp://x', llmModel: 'm' },
    });
    expect(badUrl.statusCode).toBe(400);
    await app.close();
  });

  it('正常返回 content 时返回 ok 与耗时', async () => {
    const { app } = await enableLlm();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({
      method: 'POST',
      url: '/api/settings/llm/test',
      payload: { llmBaseUrl: ' http://127.0.0.1:12345/v1/ ', llmModel: ' local-model ', llmApiKey: ' key ' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; latencyMs?: number; model?: string };
    expect(body.ok).toBe(true);
    expect(typeof body.latencyMs).toBe('number');
    expect(body.model).toBe('local-model');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:12345/v1/chat/completions');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer key');
    const payload = JSON.parse(String((init as RequestInit).body));
    expect(payload).toMatchObject({
      model: 'local-model',
      messages: [{ role: 'user', content: 'Reply OK' }],
      max_tokens: 256,
      temperature: 0,
      stream: false,
    });
    await app.close();
  });

  it('只返回 reasoning_content 也视为连通', async () => {
    const { app } = await enableLlm();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { reasoning_content: '思考中…' } }] }),
    })));
    const res = await app.inject({ method: 'POST', url: '/api/settings/llm/test', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, model: 'local-model' });
    await app.close();
  });

  it('HTTP 非 2xx 与网络异常都返回 200 { ok: false }', async () => {
    const { app } = await enableLlm();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    })));
    const httpFail = await app.inject({ method: 'POST', url: '/api/settings/llm/test', payload: {} });
    expect(httpFail.statusCode).toBe(200);
    expect(httpFail.json()).toMatchObject({ ok: false });
    expect(typeof (httpFail.json() as { error?: string }).error).toBe('string');

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }));
    const netFail = await app.inject({ method: 'POST', url: '/api/settings/llm/test', payload: {} });
    expect(netFail.statusCode).toBe(200);
    const body = netFail.json() as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('ECONNREFUSED');
    await app.close();
  });
});
