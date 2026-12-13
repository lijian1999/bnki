// 全局设置接口（contracts.md §3.6）。
import type { FastifyInstance } from 'fastify';
import type { Settings } from '@bnki/shared';
import type { Ctx } from '../app';
import { getSettings, putSettings } from '../settings';
import { badRequest } from '../util';

/** 本地 LLM 测试请求的超时时间（毫秒）。 */
const LLM_TEST_TIMEOUT_MS = 15_000;

interface ChatCompletionMessage {
  content?: unknown;
  reasoning_content?: unknown;
}

export default async function register(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/settings', async () => getSettings(ctx.db, ctx.dataDir));

  app.put('/api/settings', async (req) => {
    const patch = (req.body ?? {}) as Partial<Settings>;
    return putSettings(ctx.db, patch, ctx.dataDir);
  });

  // 本地 LLM 连通性测试：任何失败都返回 HTTP 200 { ok: false }，便于前端直接展示原因。
  app.post('/api/settings/llm/test', async (req) => {
    const body = (req.body ?? {}) as { llmBaseUrl?: unknown; llmModel?: unknown; llmApiKey?: unknown };
    const current = getSettings(ctx.db, ctx.dataDir);
    const pick = (v: unknown, fallback: string): string => (typeof v === 'string' ? v.trim() : fallback);
    const baseUrl = pick(body.llmBaseUrl, current.llmBaseUrl);
    const model = pick(body.llmModel, current.llmModel);
    const apiKey = pick(body.llmApiKey, current.llmApiKey);

    if (!baseUrl || !model) throw badRequest('请先填写接口地址与模型名称');
    if (!/^https?:\/\//i.test(baseUrl)) throw badRequest('llmBaseUrl 必须以 http:// 或 https:// 开头');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM_TEST_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply OK' }],
          max_tokens: 256,
          temperature: 0,
          stream: false,
        }),
        signal: controller.signal,
      });
      const latencyMs = Date.now() - t0;
      if (!res.ok) return { ok: false, error: `接口返回 HTTP ${res.status}` };

      let data: { choices?: { message?: ChatCompletionMessage }[] };
      try {
        data = (await res.json()) as { choices?: { message?: ChatCompletionMessage }[] };
      } catch {
        return { ok: false, error: '接口返回的不是合法 JSON' };
      }
      const msg = data?.choices?.[0]?.message;
      const hasContent = typeof msg?.content === 'string' && msg.content.trim().length > 0;
      const hasReasoning = typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim().length > 0;
      if (msg && (hasContent || hasReasoning)) return { ok: true, latencyMs, model };
      return { ok: false, error: '接口返回内容为空' };
    } catch (err) {
      if (controller.signal.aborted) return { ok: false, error: '请求超时（15 秒）' };
      const detail = err instanceof Error && err.message ? err.message : '未知错误';
      return { ok: false, error: `连接失败：${detail}` };
    } finally {
      clearTimeout(timer);
    }
  });
}
