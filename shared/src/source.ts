// 来源链接的解析与跳转 URL 构造（前后端共用纯函数）。
import type { SourceKind } from './types';

const CHATGPT_CONV_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-zA-Z_-]{8,})/i;
const CHATGPT_HOST_RE = /(^|\.)(chatgpt\.com|chat\.openai\.com)$/i;

/** 从 ChatGPT 对话链接中提取 conversationId；非 ChatGPT 对话链接返回 null。 */
export function parseChatgptConversationId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (!CHATGPT_HOST_RE.test(u.hostname)) return null;
    const m = u.pathname.match(CHATGPT_CONV_RE);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** 规范化待存库的来源链接：去掉空白和临时的 `bnki_msg` 参数。 */
export function cleanSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.searchParams.delete('bnki_msg');
    return u.toString();
  } catch {
    return trimmed;
  }
}

/** 根据来源类型与锚点构造跳转链接：ChatGPT 来源带 `ref` 时附加 `?bnki_msg=<ref>` 供扩展自动定位。 */
export function buildSourceJumpUrl(source: { kind: SourceKind; url: string; ref?: string | null }): string {
  const base = cleanSourceUrl(source.url);
  if (!base) return '';
  if (source.kind !== 'chatgpt' || !source.ref) return base;
  try {
    const u = new URL(base);
    u.searchParams.set('bnki_msg', source.ref);
    return u.toString();
  } catch {
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}bnki_msg=${encodeURIComponent(source.ref)}`;
  }
}
