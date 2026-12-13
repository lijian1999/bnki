// ChatGPT 学习模式对话导入：把每条 AI 回答转成一张笔记卡的 Markdown。
// 回答正文里混着 DIL 组件标记（<box>、<icon>、<radio-group> 等），文字部分直接保留 Markdown，
// 图示/组件重画成 SVG（foreignObject + HTML，和网页里的盒子、图标、徽章、连接线一致）；
// 选择题按复制出来的静态文字保留，不做成交互组件。
import { createHash } from 'node:crypto';
import {
  OFFLINE_DIL_TAGS,
  TIER3_FALLBACK_TAGS,
  INTERACTIVE_DIL_TAGS,
  formatWidgetSrc,
  type DilWidgetPayload,
} from '@bnki/shared';

/** 组件树节点：文本或 DIL 标签。 */
export interface DilNode {
  type: 'text' | 'tag';
  tag?: string;
  attrs?: Record<string, DilAttr>;
  children?: DilNode[];
  text?: string;
  /** 该标签的完整源码（从开始标签到闭合标签），用于整块存成交互/图示组件档案。 */
  rawSource?: string;
}

export type DilAttr =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'object'; value: Record<string, string | number | boolean> }
  | { kind: 'raw'; value: string };

export interface ChatgptMessage {
  id: string;
  role: string;
  contentType: string;
  text: string;
}

export interface RenderOptions {
  /** 保存一张 SVG；已经存在时返回同一路径并标 created=false。 */
  saveMedia: (svg: string) => { path: string; created: boolean };
}

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

const FONT_STACK =
  "-apple-system-body, ui-sans-serif, -apple-system, system-ui, 'Segoe UI', Helvetica, 'Apple Color Emoji', Arial, sans-serif, 'Segoe UI Emoji', 'Segoe UI Symbol'";

const COMPONENT_WIDTH = 768;

const STYLE = `
strong { font-weight: 600; }
.dil-code { font-family: ui-monospace, SFMono-Regular, "SF Mono", menlo, consolas, monospace; font-size: 14.88px; background: rgba(243,243,243,0.82); border-radius: 3.72px; padding: 0.744px 4.1664px; }
.dil-item:not(:last-child)::after { content: ""; position: absolute; left: 11px; top: 28px; width: 2px; height: calc(100% - 22px); background: rgba(13,13,13,0.1); }
`;

const ICONS: Record<string, string> = {
  // Lucide 线性图标
  'arrow-down-up':
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/></svg>',
  server:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>',
  // ChatGPT 自己的填充图标（从页面里取到的 path）
  terminal:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor"><path d="M8.7587 3H15.2413C16.0463 2.99999 16.7106 2.99998 17.2518 3.04419C17.8139 3.09012 18.3306 3.18868 18.816 3.43597C19.5686 3.81947 20.1805 4.43139 20.564 5.18404C20.8113 5.66937 20.9099 6.18608 20.9558 6.74817C21 7.28936 21 7.95372 21 8.75868V15.2413C21 16.0463 21 16.7106 20.9558 17.2518C20.9099 17.8139 20.8113 18.3306 20.564 18.816C20.1805 19.5686 19.5686 20.1805 18.816 20.564C18.3306 20.8113 17.8139 20.9099 17.2518 20.9558C16.7106 21 16.0463 21 15.2413 21H8.75868C7.95372 21 7.28936 21 6.74817 20.9558C6.18608 20.9099 5.66937 20.8113 5.18404 20.564C4.43139 20.1805 3.81947 19.5686 3.43597 18.816C3.18868 18.3306 3.09012 17.8139 3.04419 17.2518C2.99998 16.7106 2.99999 16.0463 3 15.2413V8.7587C2.99999 7.95373 2.99998 7.28937 3.04419 6.74817C3.09012 6.18608 3.18868 5.66937 3.43597 5.18404C3.81947 4.43139 4.43139 3.81947 5.18404 3.43597C5.66937 3.18868 6.18608 3.09012 6.74817 3.04419C7.28937 2.99998 7.95373 2.99999 8.7587 3ZM6.91104 5.03755C6.47262 5.07337 6.24842 5.1383 6.09202 5.21799C5.7157 5.40973 5.40973 5.7157 5.21799 6.09202C5.1383 6.24842 5.07337 6.47262 5.03755 6.91104C5.00078 7.36113 5 7.94342 5 8.8V15.2C5 16.0566 5.00078 16.6389 5.03755 17.089C5.07337 17.5274 5.1383 17.7516 5.21799 17.908C5.40973 18.2843 5.7157 18.5903 6.09202 18.782C6.24842 18.8617 6.47262 18.9266 6.91104 18.9624C7.36113 18.9992 7.94342 19 8.8 19H15.2C16.0566 19 16.6389 18.9992 17.089 18.9624C17.5274 18.9266 17.7516 18.8617 17.908 18.782C18.2843 18.5903 18.5903 18.2843 18.782 17.908C18.8617 17.7516 18.9266 17.5274 18.9624 17.089C18.9992 16.6389 19 16.0566 19 15.2V8.8C19 7.94342 18.9992 7.36113 18.9624 6.91104C18.9266 6.47262 18.8617 6.24842 18.782 6.09202C18.5903 5.7157 18.2843 5.40973 17.908 5.21799C17.7516 5.1383 17.5274 5.07337 17.089 5.03755C16.6389 5.00078 16.0566 5 15.2 5H8.8C7.94342 5 7.36113 5.00078 6.91104 5.03755ZM7.29289 9.29289C7.68342 8.90237 8.31658 8.90237 8.70711 9.29289L10.7071 11.2929C11.0976 11.6834 11.0976 12.3166 10.7071 12.7071L8.70711 14.7071C8.31658 15.0976 7.68342 15.0976 7.29289 14.7071C6.90237 14.3166 6.90237 13.6834 7.29289 13.2929L8.58579 12L7.29289 10.7071C6.90237 10.3166 6.90237 9.68342 7.29289 9.29289ZM12 14C12 13.4477 12.4477 13 13 13H16C16.5523 13 17 13.4477 17 14C17 14.5523 16.5523 15 16 15H13C12.4477 15 12 14.5523 12 14Z"/></svg>',
  square:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor"><path d="M8.7587 3H15.2413C16.0463 2.99999 16.7106 2.99998 17.2518 3.04419C17.8139 3.09012 18.3306 3.18868 18.816 3.43597C19.5686 3.81947 20.1805 4.43139 20.564 5.18404C20.8113 5.66937 20.9099 6.18608 20.9558 6.74817C21 7.28936 21 7.95372 21 8.75868V15.2413C21 16.0463 21 16.7106 20.9558 17.2518C20.9099 17.8139 20.8113 18.3306 20.564 18.816C20.1805 19.5686 19.5686 20.1805 18.816 20.564C18.3306 20.8113 17.8139 20.9099 17.2518 20.9558C16.7106 21 16.0463 21 15.2413 21H8.75868C7.95372 21 7.28936 21 6.74817 20.9558C6.18608 20.9099 5.66937 20.8113 5.18404 20.564C4.43139 20.1805 3.81947 19.5686 3.43597 18.816C3.18868 18.3306 3.09012 17.8139 3.04419 17.2518C2.99998 16.7106 2.99999 16.0463 3 15.2413V8.7587C2.99999 7.95373 2.99998 7.28937 3.04419 6.74817C3.09012 6.18608 3.18868 5.66937 3.43597 5.18404C3.81947 4.43139 4.43139 3.81947 5.18404 3.43597C5.66937 3.18868 6.18608 3.09012 6.74817 3.04419C7.28937 2.99998 7.95373 2.99999 8.7587 3ZM6.91104 5.03755C6.47262 5.07337 6.24842 5.1383 6.09202 5.21799C5.7157 5.40973 5.40973 5.7157 5.21799 6.09202C5.1383 6.24842 5.07337 6.47262 5.03755 6.91104C5.00078 7.36113 5 7.94342 5 8.8V15.2C5 16.0566 5.00078 16.6389 5.03755 17.089C5.07337 17.5274 5.1383 17.7516 5.21799 17.908C5.40973 18.2843 5.7157 18.5903 6.09202 18.782C6.24842 18.8617 6.47262 18.9266 6.91104 18.9624C7.36113 18.9992 7.94342 19 8.8 19H15.2C16.0566 19 16.6389 18.9992 17.089 18.9624C17.5274 18.9266 17.7516 18.8617 17.908 18.782C18.2843 18.5903 18.5903 18.2843 18.782 17.908C18.8617 17.7516 18.9266 17.5274 18.9624 17.089C18.9992 16.6389 19 16.0566 19 15.2V8.8C19 7.94342 18.9992 7.36113 18.9624 6.91104C18.9266 6.47262 18.8617 6.24842 18.782 6.09202C18.5903 5.7157 18.2843 5.40973 17.908 5.21799C17.7516 5.1383 17.5274 5.07337 17.089 5.03755C16.6389 5.00078 16.0566 5 15.2 5H8.8C7.94342 5 7.36113 5.00078 6.91104 5.03755Z"/></svg>',
  'trash-2':
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M10.5555 4C10.099 4 9.70052 4.30906 9.58693 4.75114L9.29382 5.8919H14.715L14.4219 4.75114C14.3083 4.30906 13.9098 4 13.4533 4H10.5555ZM16.7799 5.8919L16.3589 4.25342C16.0182 2.92719 14.8226 2 13.4533 2H10.5555C9.18616 2 7.99062 2.92719 7.64985 4.25342L7.22886 5.8919H4C3.44772 5.8919 3 6.33961 3 6.8919C3 7.44418 3.44772 7.8919 4 7.8919H4.10069L5.31544 19.3172C5.47763 20.8427 6.76455 22 8.29863 22H15.7014C17.2354 22 18.5224 20.8427 18.6846 19.3172L19.8993 7.8919H20C20.5523 7.8919 21 7.44418 21 6.8919C21 6.33961 20.5523 5.8919 20 5.8919H16.7799ZM17.888 7.8919H6.11196L7.30423 19.1057C7.3583 19.6142 7.78727 20 8.29863 20H15.7014C16.2127 20 16.6417 19.6142 16.6958 19.1057L17.888 7.8919ZM10 10C10.5523 10 11 10.4477 11 11V16C11 16.5523 10.5523 17 10 17C9.44772 17 9 16.5523 9 16V11C9 10.4477 9.44772 10 10 10ZM14 10C14.5523 10 15 10.4477 15 11V16C15 16.5523 14.5523 17 14 17C13.4477 17 13 16.5523 13 16V11C13 10.4477 13.4477 10 14 10Z"/></svg>',
};

const DEFAULT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/></svg>';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function attr(node: DilNode, name: string): DilAttr | undefined {
  return node.attrs?.[name];
}

function strAttr(node: DilNode, name: string, fallback = ''): string {
  const a = attr(node, name);
  if (!a) return fallback;
  if (a.kind === 'string' || a.kind === 'raw') return a.value;
  if (a.kind === 'number' || a.kind === 'boolean') return String(a.value);
  return fallback;
}

function numAttr(node: DilNode, name: string, fallback = 0): number {
  const a = attr(node, name);
  if (!a) return fallback;
  if (a.kind === 'number') return a.value;
  if (a.kind === 'string' || a.kind === 'raw') {
    const n = Number(a.value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function boolAttr(node: DilNode, name: string): boolean {
  const a = attr(node, name);
  return !!a && (a.kind === 'boolean' ? a.value : true);
}

/** 标签结束位置：跳过引号和 {} 里的内容，避免把箭头函数的 `>` 当成标签结尾。 */
function findTagEnd(src: string, start: number): number {
  let quote: string | null = null;
  let braces = 0;
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || (braces > 0 && ch === '`')) {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      braces++;
      continue;
    }
    if (ch === '}') {
      braces = Math.max(0, braces - 1);
      continue;
    }
    if (ch === '>' && braces === 0) return i;
  }
  return -1;
}

/** 找到从 start（必须是 `{`）开始的配对 `}`，跳过引号和嵌套花括号。 */
function findMatchingBrace(src: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseAttrValue(raw: string): DilAttr {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"')) return { kind: 'string', value: v.slice(1, -1) };
  if (v.startsWith("'") && v.endsWith("'")) return { kind: 'string', value: v.slice(1, -1) };
  if (v.startsWith('{') && v.endsWith('}')) {
    const inner = v.slice(1, -1).trim();
    if (inner.startsWith('{') && inner.endsWith('}')) {
      const obj = parseObjectLiteral(inner.slice(1, -1));
      return { kind: 'object', value: obj };
    }
    const n = Number(inner);
    if (Number.isFinite(n)) return { kind: 'number', value: n };
    return { kind: 'raw', value: inner };
  }
  const n = Number(v);
  if (Number.isFinite(n) && v !== '') return { kind: 'number', value: n };
  if (v === 'true') return { kind: 'boolean', value: true };
  if (v === 'false') return { kind: 'boolean', value: false };
  return { kind: 'raw', value: v };
}

function parseObjectLiteral(src: string): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /[\s,]/.test(src[i])) i++;
    if (i >= src.length) break;
    let key = '';
    if (src[i] === '"' || src[i] === "'") {
      const q = src[i];
      i++;
      while (i < src.length && src[i] !== q) key += src[i++];
      i++;
    } else {
      while (i < src.length && /[\w$-]/.test(src[i])) key += src[i++];
    }
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src[i] !== ':') break;
    i++;
    while (i < src.length && /\s/.test(src[i])) i++;
    let val = '';
    if (src[i] === '"' || src[i] === "'") {
      const q = src[i];
      i++;
      while (i < src.length && src[i] !== q) val += src[i++];
      i++;
      out[key] = val;
    } else {
      while (i < src.length && !/[,}]/.test(src[i])) val += src[i++];
      const t = val.trim();
      const n = Number(t);
      out[key] = Number.isFinite(n) && t !== '' ? n : t === 'true' ? true : t === 'false' ? false : t;
    }
  }
  return out;
}

function parseTag(raw: string): { tag: string; attrs: Record<string, DilAttr>; closing: boolean; selfClosing: boolean } | null {
  const closing = raw.startsWith('</');
  const selfClosing = !closing && raw.endsWith('/>');
  const inner = raw.slice(closing ? 2 : 1, raw.length - (selfClosing ? 2 : 1));
  // 标签名必须紧跟 `<` 或 `</`，避免把 `a < b > c` 误当成标签。
  const m = inner.match(/^([a-zA-Z][\w-]*)/);
  if (!m) return null;
  const tag = m[1];
  const body = inner.trimEnd();
  if (closing) {
    return body.length === tag.length ? { tag, attrs: {}, closing: true, selfClosing: false } : null;
  }
  const attrs: Record<string, DilAttr> = {};
  let i = m[0].length;
  // 标签名后若还有内容，必须以空白分隔，避免把 `<bag文件路径>` 截成 `<bag>`。
  if (i < body.length && !/\s/.test(body[i])) return null;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i++;
    if (i >= body.length) break;
    const nm = body.slice(i).match(/^([a-zA-Z][\w-]*)/);
    if (!nm) return null;
    const name = nm[1];
    i += name.length;
    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] === '=') {
      i++;
      while (i < body.length && /\s/.test(body[i])) i++;
      const start = i;
      if (body[i] === '"' || body[i] === "'") {
        const q = body[i];
        i++;
        while (i < body.length && body[i] !== q) {
          if (body[i] === '\\' && i + 1 < body.length) i++;
          i++;
        }
        if (i >= body.length) return null;
        i++;
      } else if (body[i] === '{') {
        const end = findMatchingBrace(body, i);
        if (end < 0) return null;
        i = end + 1;
      } else {
        while (i < body.length && !/\s/.test(body[i])) i++;
      }
      attrs[name] = parseAttrValue(body.slice(start, i));
    } else {
      attrs[name] = { kind: 'boolean', value: true };
    }
  }
  return { tag, attrs, closing, selfClosing };
}

/** 如果 pos 在行首且是围栏代码块（``` 或 ~~~）的开头，返回闭合围栏之后的位置，否则返回 -1。 */
function skipFencedCode(src: string, pos: number): number {
  if (pos > 0 && src[pos - 1] !== '\n') return -1;
  const lineEnd = src.indexOf('\n', pos);
  const firstLine = lineEnd >= 0 ? src.slice(pos, lineEnd) : src.slice(pos);
  const m = firstLine.match(/^[ \t]*(`{3,}|~{3,})/);
  if (!m) return -1;
  const fenceChar = m[1][0];
  const fenceLen = m[1].length;
  // CommonMark 规定反引号围栏的 info string 不能包含反引号（避免把行首 ```a``` 行内代码误判成围栏）。
  if (fenceChar === '`' && firstLine.slice(m[0].length).includes('`')) return -1;
  if (lineEnd < 0) return src.length;
  const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*\\r?$`);
  let cur = lineEnd + 1;
  while (cur < src.length) {
    const nextNl = src.indexOf('\n', cur);
    const line = nextNl >= 0 ? src.slice(cur, nextNl) : src.slice(cur);
    if (closeRe.test(line)) return nextNl >= 0 ? nextNl + 1 : src.length;
    if (nextNl < 0) break;
    cur = nextNl + 1;
  }
  return src.length;
}

/** 跳过行内代码（`...` / ``...``），不跨空行；找不到配对时返回 -1。 */
function skipInlineCode(src: string, pos: number): number {
  let len = 0;
  while (pos + len < src.length && src[pos + len] === '`') len++;
  let i = pos + len;
  while (i < src.length) {
    if (src[i] === '\n' && src[i + 1] === '\n') return -1;
    if (src[i] === '`') {
      let run = 0;
      while (i + run < src.length && src[i + run] === '`') run++;
      if (run === len) return i + run;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

/** 合并相邻的文本节点，确保未闭合标签回退为纯文本后不会把段落或表格行切碎。 */
function mergeAdjacentText(nodes: DilNode[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const cur = nodes[i];
    if (cur.type === 'tag' && cur.children) {
      mergeAdjacentText(cur.children);
      continue;
    }
    if (cur.type === 'text') {
      while (i + 1 < nodes.length && nodes[i + 1].type === 'text') {
        cur.text = (cur.text ?? '') + (nodes[i + 1].text ?? '');
        nodes.splice(i + 1, 1);
      }
    }
  }
}

/** 把回答正文解析成组件树，同时收集 `{@body ...}` 初始化代码（支持多行）。 */
function parseDilWithBodies(src: string): { nodes: DilNode[]; bodies: string[] } {
  const root: DilNode[] = [];
  const bodies: string[] = [];
  const stack: Array<{ node: DilNode; raw: string; parent: DilNode[]; start: number }> = [];
  let i = 0;
  let textStart = 0;

  const pushText = (t: string) => {
    if (!t) return;
    const node: DilNode = { type: 'text', text: t };
    if (stack.length) stack[stack.length - 1].node.children!.push(node);
    else root.push(node);
  };

  // 未闭合的开始标签（例如正文里的 `<bag_file>` 占位符）还原成普通文本，并把它的子节点提回父级。
  const unwindFrom = (fromIdx: number) => {
    for (let k = stack.length - 1; k >= fromIdx; k--) {
      const entry = stack[k];
      const pos = entry.parent.indexOf(entry.node);
      if (pos >= 0) {
        const replacement: DilNode[] = [{ type: 'text', text: entry.raw }, ...(entry.node.children ?? [])];
        entry.parent.splice(pos, 1, ...replacement);
      }
    }
    stack.length = fromIdx;
  };

  while (i < src.length) {
    // 围栏代码块里的 `<...>` 是代码字面量，不是 DIL 标签。
    if (i === 0 || src[i - 1] === '\n') {
      const fenceEnd = skipFencedCode(src, i);
      if (fenceEnd >= 0) {
        i = fenceEnd;
        continue;
      }
    }
    // 行内代码里的 `<...>` 同样是代码字面量。
    if (src[i] === '`') {
      const inlineEnd = skipInlineCode(src, i);
      if (inlineEnd >= 0) {
        i = inlineEnd;
        continue;
      }
      while (i < src.length && src[i] === '`') i++;
      continue;
    }
    if (src[i] === '{' && src.slice(i, i + 6) === '{@body') {
      // 先把 JSX 初始化代码之前的正文推出去，再跳过整个 `{@body ...}`（支持多行）。
      pushText(src.slice(textStart, i));
      const braceEnd = findMatchingBrace(src, i);
      if (braceEnd >= 0) {
        bodies.push(src.slice(i + 6, braceEnd).trim());
        i = braceEnd + 1;
        if (src[i] === '\r') i++;
        if (src[i] === '\n') i++;
      } else {
        const end = src.indexOf('\n', i);
        i = end >= 0 ? end + 1 : src.length;
      }
      textStart = i;
      continue;
    }
    if (src[i] === '<') {
      const end = findTagEnd(src, i);
      if (end < 0) {
        i++;
        continue;
      }
      const rawTag = src.slice(i, end + 1);
      const parsed = parseTag(rawTag);
      if (!parsed) {
        i++;
        continue;
      }
      if (parsed.closing) {
        const idx = stack.map((e) => e.node.tag).lastIndexOf(parsed.tag);
        if (idx < 0) {
          // 孤立的闭合标签按普通文本保留。
          i = end + 1;
          continue;
        }
        pushText(src.slice(textStart, i));
        const closed = stack[idx];
        const closedStart = closed.start;
        unwindFrom(idx + 1);
        stack.length = idx;
        // 闭合标签也算进源码，组件档案要能还原整块结构。
        closed.node.rawSource = src.slice(closedStart, end + 1);
      } else {
        pushText(src.slice(textStart, i));
        const node: DilNode = { type: 'tag', tag: parsed.tag, attrs: parsed.attrs, children: [] };
        const parent = stack.length ? stack[stack.length - 1].node.children! : root;
        parent.push(node);
        if (parsed.selfClosing) node.rawSource = src.slice(i, end + 1);
        else stack.push({ node, raw: rawTag, parent, start: i });
      }
      i = end + 1;
      textStart = i;
      continue;
    }
    i++;
  }
  pushText(src.slice(textStart));
  if (stack.length > 0) unwindFrom(0);
  mergeAdjacentText(root);
  return { nodes: root, bodies };
}

/** 把回答正文解析成组件树。`{@body ...}` 这类 JSX 初始化代码不是回答内容，直接丢掉。 */
export function parseDil(src: string): DilNode[] {
  return parseDilWithBodies(src).nodes;
}

function isMeaningful(node: DilNode): boolean {
  if (node.type === 'text') return (node.text ?? '').trim().length > 0;
  return true;
}

function textContent(node: DilNode): string {
  return (node.children ?? []).map((c) => (c.type === 'text' ? c.text ?? '' : textContent(c))).join('');
}

/** 去掉 DIL 源码缩进（避免 `<list-item>` 里的 4 空格缩进在 Markdown 中变成代码块），保留围栏代码块内部缩进。 */
function dedentMarkdown(s: string): string {
  const lines = s.split('\n');
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      out.push(trimmed);
      continue;
    }
    out.push(inFence ? line : trimmed);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function convertLatex(s: string): string {
  return s
    .replace(/\\\[([\s\S]*?)\\\]/g, (_w, body: string) => `$$\n${body.trim()}\n$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_w, body: string) => `$${body.trim()}$`);
}

/** 把文字类 DIL 容器（list-item / title / blockquote / table）转成干净的 Markdown，保留行内链接与公式。 */
function richTextMarkdown(node: DilNode): string {
  const blocks: string[] = [];
  let buf = '';
  const flush = () => {
    const t = dedentMarkdown(convertLatex(buf));
    if (t) blocks.push(t);
    buf = '';
  };
  const walk = (n: DilNode) => {
    if (n.type === 'text') {
      buf += n.text ?? '';
      return;
    }
    const tag = n.tag ?? '';
    if (tag === 'Cite' || tag === 'FileCite') {
      buf += '〔引用〕';
      return;
    }
    if (tag === 'Link') {
      const url = strAttr(n, 'url');
      const title = strAttr(n, 'title') || url;
      buf += url ? `[${title}](${url})` : title;
      return;
    }
    if (tag === 'badge') {
      buf += textContent(n).trim();
      return;
    }
    flush();
    if (tag === 'divider') {
      blocks.push('---');
      return;
    }
    if (tag === 'list') {
      const md = listMarkdown(n);
      if (md) blocks.push(md);
      return;
    }
    if (tag === 'blockquote') {
      const md = blockquoteMarkdown(n);
      if (md) blocks.push(md);
      return;
    }
    for (const c of n.children ?? []) walk(c);
    flush();
  };
  for (const c of node.children ?? []) walk(c);
  flush();
  return blocks.join('\n\n');
}

function listMarkdown(node: DilNode): string {
  const ordered = strAttr(node, 'marker', 'bullet') === 'number';
  const items = (node.children ?? []).filter((c) => c.type === 'tag' && c.tag === 'list-item');
  if (items.length === 0) return richTextMarkdown(node);
  const out: string[] = [];
  items.forEach((item, idx) => {
    const body = richTextMarkdown(item);
    if (!body) return;
    const prefix = ordered ? `${idx + 1}. ` : '- ';
    const indent = ' '.repeat(prefix.length);
    const lines = body.split('\n');
    out.push(lines.map((line, li) => (li === 0 ? prefix + line : line ? indent + line : '')).join('\n'));
  });
  return out.join('\n\n');
}

function blockquoteMarkdown(node: DilNode): string {
  const body = richTextMarkdown(node);
  if (!body) return '';
  return body
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}

/**
 * 组件采集不到时的退化文字：按子节点逐段收集，保留段落分隔，
 * 而不是把所有文字粘成一坨。
 */
function fallbackText(node: DilNode): string {
  const out: string[] = [];
  const walk = (n: DilNode) => {
    if (n.type === 'text') {
      const t = (n.text ?? '').trim();
      if (t) out.push(t);
      return;
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(node);
  return out.join('\n\n');
}

function paragraphs(node: DilNode): string[] {
  const raw = (node.type === 'text' ? node.text ?? '' : textContent(node)).trim();
  if (!raw) return [];
  return raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
}

function inlineHtml(text: string): string {
  const codes: string[] = [];
  let s = escapeHtml(text);
  // 先把行内代码换成占位符，这样 **粗体里带 `代码`** 也能被粗体正则整体匹配。
  s = s.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(escapeHtml(code));
    return `\u0000CODE${codes.length - 1}\u0000`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx: string) => `<code class="dil-code">${codes[Number(idx)]}</code>`);
  return s;
}

function mapTextColor(name: string): string {
  switch (name) {
    case 'secondary':
      return '#5d5d5d';
    case 'info':
      return 'rgb(2,133,255)';
    case 'success':
      return 'rgb(0,105,42)';
    case 'danger':
      return 'rgb(250,66,62)';
    case 'subtle':
      return 'rgba(0,0,0,0.1)';
    default:
      return '#0d0d0d';
  }
}

function mapIconColor(name: string): string {
  return mapTextColor(name);
}

function mapBackground(name: string): string {
  switch (name) {
    case 'surface-secondary':
      return '#fcfcfc';
    case 'surface':
      return '#f3f3f3';
    case 'subtle':
      return 'rgba(0,0,0,0.03)';
    default:
      return name.startsWith('rgba(') || name.startsWith('rgb(') || name.startsWith('#') ? name : '';
  }
}

function mapRadius(name: string): number {
  switch (name) {
    case 'xl':
      return 16;
    case 'lg':
      return 12;
    case 'md':
      return 8;
    case 'sm':
      return 4;
    default:
      return 8;
  }
}

function mapBorderColor(name: string): string {
  switch (name) {
    case 'info':
      return 'rgba(2,133,255,0.2)';
    case 'success':
      return 'rgba(22,163,74,0.3)';
    case 'danger':
      return 'rgba(220,38,38,0.3)';
    case 'subtle':
      return 'rgba(0,0,0,0.05)';
    default:
      return name.startsWith('rgba(') || name.startsWith('rgb(') || name.startsWith('#') ? name : 'rgba(0,0,0,0.1)';
  }
}

function badgeColors(name: string): { bg: string; fg: string } {
  switch (name) {
    case 'info':
      return { bg: 'rgba(2,133,255,0.13)', fg: 'rgb(2,133,255)' };
    case 'success':
      return { bg: 'rgba(22,163,74,0.13)', fg: 'rgb(0,105,42)' };
    case 'danger':
      return { bg: 'rgba(220,38,38,0.13)', fg: 'rgb(250,66,62)' };
    default:
      return { bg: 'rgba(0,0,0,0.06)', fg: '#0d0d0d' };
  }
}

function fontSpec(size: string): { size: number; line: number } {
  switch (size) {
    case 'xs':
      return { size: 12, line: 16 };
    case 'sm':
      return { size: 14, line: 20 };
    case '3xs':
      return { size: 9, line: 9 };
    default:
      return { size: 16, line: 26 };
  }
}

function mapWeight(name: string): number {
  switch (name) {
    case 'medium':
      return 500;
    case 'bold':
      return 600;
    default:
      return 400;
  }
}

/** 估算一段文字在给定宽度里占几行。宁可多估一行，也不要让 SVG 把内容裁掉。 */
function estimateLines(text: string, width: number, fontSize: number, weight: number): number {
  const plain = text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/==([^=]+)==/g, '$1');
  const boldFactor = weight >= 600 ? 1.08 : 1;
  let lines = 1;
  let x = 0;
  for (const ch of plain) {
    let w: number;
    if (ch === ' ') w = fontSize * 0.3;
    else if (CJK.test(ch)) w = fontSize;
    else w = fontSize * 0.58;
    w *= boldFactor;
    if (x + w > width && x > 0) {
      lines++;
      x = 0;
    }
    x += w;
  }
  return lines;
}

interface LayoutCtx {
  width: number;
  gap: number;
  prevType: string | null;
  isFirst: boolean;
}

interface RenderedNode {
  html: string;
  height: number;
  marginTop: number;
}

function renderParagraph(text: string, size: string, color: string, weight: string, width: number, marginTop: number): RenderedNode {
  const f = fontSpec(size);
  const lines = estimateLines(text, width, f.size, mapWeight(weight));
  const hasCode = /`[^`]+`/.test(text);
  const height = marginTop + lines * f.line + (hasCode ? 1 : 0);
  const style = [
    `margin:${marginTop}px 0 0 0`,
    `font-size:${f.size}px`,
    `line-height:${f.line}px`,
    `color:${mapTextColor(color)}`,
    `font-weight:${mapWeight(weight)}`,
  ].join(';');
  return { html: `<p style="${style}">${inlineHtml(text)}</p>`, height, marginTop };
}

function renderTextNode(node: DilNode, ctx: LayoutCtx): RenderedNode {
  const paras = paragraphs(node);
  const size = strAttr(node, 'size');
  const color = strAttr(node, 'color');
  const weight = strAttr(node, 'weight');
  const marginTop = ctx.prevType && ctx.prevType !== 'text' && ctx.gap === 0 && !ctx.isFirst ? 12 : 0;
  const parts: RenderedNode[] = [];
  for (let i = 0; i < paras.length; i++) {
    parts.push(renderParagraph(paras[i], size, color, weight, ctx.width, i === 0 ? marginTop : 0));
  }
  return {
    html: parts.map((p) => p.html).join(''),
    height: parts.reduce((s, p) => s + p.height, 0),
    marginTop,
  };
}

function renderIcon(node: DilNode): RenderedNode {
  const size = strAttr(node, 'size') === 'sm' ? 14 : strAttr(node, 'size') === 'lg' ? 18 : 18;
  const color = mapIconColor(strAttr(node, 'color'));
  const svg = ICONS[strAttr(node, 'name')] ?? DEFAULT_ICON;
  return {
    html: `<span style="display:inline-flex;align-items:center;justify-content:center;color:${color};font-size:${size}px;line-height:${size}px;">${svg}</span>`,
    height: size,
    marginTop: 0,
  };
}

function renderBadge(node: DilNode): RenderedNode {
  const { bg, fg } = badgeColors(strAttr(node, 'color', 'info'));
  return {
    html: `<span style="display:inline-flex;align-items:center;height:20px;padding:0 6.65px;border-radius:9999px;background:${bg};color:${fg};font-size:12px;font-weight:500;line-height:20px;white-space:nowrap;">${inlineHtml(textContent(node).trim())}</span>`,
    height: 20,
    marginTop: 0,
  };
}

function renderCaption(node: DilNode): RenderedNode {
  return {
    html: `<div style="font-size:14px;line-height:18.2px;color:#5d5d5d;">${inlineHtml(textContent(node).trim())}</div>`,
    height: 18.2,
    marginTop: 0,
  };
}

function renderDivider(node: DilNode): RenderedNode {
  const color = strAttr(node, 'color') === 'subtle' ? 'rgba(0,0,0,0.05)' : 'rgba(0,0,0,0.1)';
  return {
    html: `<div style="height:17px;display:flex;align-items:center;"><div style="width:100%;height:1px;background:${color};"></div></div>`,
    height: 17,
    marginTop: 0,
  };
}

function renderListItem(node: DilNode, width: number, gap: number, marker: string, index: number): RenderedNode {
  const contentWidth = Math.max(0, width - 24 - gap);
  const children = (node.children ?? []).filter(isMeaningful);
  const rendered: RenderedNode[] = [];
  let prevType: string | null = null;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const r = renderNode(child, { width: contentWidth, gap: 0, prevType, isFirst: i === 0 });
    rendered.push(r);
    prevType = child.type === 'tag' ? child.tag ?? null : 'text';
  }
  const contentHeight = rendered.reduce((s, r) => s + r.height, 0);
  const height = Math.max(26, contentHeight);
  const markerText = marker === 'number' ? String(index + 1) : '•';
  return {
    html: `<div class="dil-item" style="display:flex;gap:${gap}px;position:relative;"><div class="dil-marker" style="width:24px;height:26px;display:flex;align-items:center;justify-content:center;color:#0d0d0d;font-size:16px;line-height:26px;">${markerText}</div><div class="dil-content" style="flex:1;">${rendered.map((r) => r.html).join('')}</div></div>`,
    height,
    marginTop: 0,
  };
}

function renderList(node: DilNode, ctx: LayoutCtx): RenderedNode {
  const gap = numAttr(node, 'gap', 0) * 4;
  const marker = strAttr(node, 'marker', 'bullet');
  const items = (node.children ?? []).filter((c) => c.tag === 'list-item');
  const rendered = items.map((item, i) => renderListItem(item, ctx.width, gap, marker, i));
  const height = rendered.reduce((s, r) => s + r.height, 0) + gap * Math.max(0, items.length - 1);
  return {
    html: `<div style="display:flex;flex-direction:column;gap:${gap}px;">${rendered.map((r) => r.html).join('')}</div>`,
    height,
    marginTop: 0,
  };
}

function renderBox(node: DilNode, ctx: LayoutCtx): RenderedNode {
  const padding = numAttr(node, 'padding', 0) * 4;
  const gap = numAttr(node, 'gap', 0) * 4;
  const radius = mapRadius(strAttr(node, 'radius', 'md'));
  const background = mapBackground(strAttr(node, 'background'));
  const widthAttr = strAttr(node, 'width');
  const sizeAttr = strAttr(node, 'size');
  const flexAttr = strAttr(node, 'flex');
  const align = strAttr(node, 'align') === 'center';
  const justify = strAttr(node, 'justify') === 'center';
  const direction = strAttr(node, 'direction', 'col') === 'row' ? 'row' : 'column';

  const borderAttr = attr(node, 'border');
  let borderSize = 0;
  let borderCss = '';
  if (borderAttr) {
    if (borderAttr.kind === 'object') {
      borderSize = Number(borderAttr.value.size ?? 1);
      borderCss = `border:${borderSize}px solid ${mapBorderColor(String(borderAttr.value.color ?? 'default'))};`;
    } else {
      borderSize = 1;
      borderCss = `border:1px solid ${mapBorderColor('default')};`;
    }
  }

  let width = ctx.width;
  if (widthAttr.endsWith('%')) width = ctx.width * (Number.parseFloat(widthAttr) / 100);
  else if (widthAttr.endsWith('px')) width = Number.parseFloat(widthAttr);
  else if (sizeAttr.endsWith('px')) width = Number.parseFloat(sizeAttr);

  const contentWidth = Math.max(0, width - padding * 2 - borderSize * 2);
  const children = (node.children ?? []).filter(isMeaningful);
  const rendered: RenderedNode[] = [];
  let prevType: string | null = null;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const r = renderNode(child, { width: contentWidth, gap, prevType, isFirst: i === 0 });
    rendered.push(r);
    prevType = child.type === 'tag' ? child.tag ?? null : 'text';
  }

  let height = padding * 2 + borderSize * 2 + rendered.reduce((s, r) => s + r.height, 0) + gap * Math.max(0, children.length - 1);
  if (sizeAttr.endsWith('px')) height = Number.parseFloat(sizeAttr);

  const style = [
    'display:flex',
    `flex-direction:${direction}`,
    `gap:${gap}px`,
    `padding:${padding}px`,
    `border-radius:${radius}px`,
    borderCss,
    background ? `background:${background}` : '',
    widthAttr ? `width:${widthAttr}` : sizeAttr ? `width:${sizeAttr};height:${sizeAttr};flex-shrink:0` : '',
    flexAttr ? `flex:${flexAttr}` : '',
    align ? 'align-items:center' : '',
    justify ? 'justify-content:center' : '',
    'box-sizing:border-box',
  ]
    .filter(Boolean)
    .join(';');

  return {
    html: `<div style="${style}">${rendered.map((r) => r.html).join('')}</div>`,
    height,
    marginTop: 0,
  };
}

function renderRow(node: DilNode, ctx: LayoutCtx): RenderedNode {
  const gap = numAttr(node, 'gap', 0) * 4;
  const align = strAttr(node, 'align') === 'center';
  const justify = strAttr(node, 'justify');
  const children = (node.children ?? []).filter(isMeaningful);

  // 先算每个孩子的宽度：百分比/固定像素/flex 三种。
  const widths: number[] = [];
  let flexCount = 0;
  let fixedTotal = 0;
  for (const child of children) {
    if (child.type === 'tag' && child.tag === 'box') {
      const w = strAttr(child, 'width');
      const size = strAttr(child, 'size');
      const flex = strAttr(child, 'flex');
      if (w.endsWith('%')) widths.push(ctx.width * (Number.parseFloat(w) / 100));
      else if (w.endsWith('px')) widths.push(Number.parseFloat(w));
      else if (size.endsWith('px')) widths.push(Number.parseFloat(size));
      else if (flex) {
        widths.push(-1);
        flexCount++;
      } else widths.push(ctx.width);
    } else {
      widths.push(ctx.width);
    }
    if (widths[widths.length - 1] >= 0) fixedTotal += widths[widths.length - 1];
  }
  const remaining = Math.max(0, ctx.width - fixedTotal - gap * Math.max(0, children.length - 1));
  const flexWidth = flexCount ? remaining / flexCount : 0;

  const rendered = children.map((child, i) => {
    const w = widths[i] < 0 ? flexWidth : widths[i];
    return renderNode(child, { width: w, gap: 0, prevType: null, isFirst: i === 0 });
  });
  const height = rendered.reduce((s, r) => Math.max(s, r.height), 0);

  const style = [
    'display:flex',
    'flex-direction:row',
    `gap:${gap}px`,
    align ? 'align-items:center' : '',
    justify === 'end' ? 'justify-content:flex-end' : justify === 'center' ? 'justify-content:center' : '',
    'box-sizing:border-box',
  ]
    .filter(Boolean)
    .join(';');

  return {
    html: `<div style="${style}">${rendered.map((r) => r.html).join('')}</div>`,
    height,
    marginTop: 0,
  };
}

function renderNode(node: DilNode, ctx: LayoutCtx): RenderedNode {
  if (node.type === 'text') {
    const paras = paragraphs(node);
    if (paras.length === 0) return { html: '', height: 0, marginTop: 0 };
    const marginTop = ctx.prevType && ctx.prevType !== 'text' && ctx.gap === 0 && !ctx.isFirst ? 12 : 0;
    const parts = paras.map((p, i) => renderParagraph(p, '', '', '', ctx.width, i === 0 ? marginTop : 0));
    return {
      html: parts.map((p) => p.html).join(''),
      height: parts.reduce((s, p) => s + p.height, 0),
      marginTop,
    };
  }
  switch (node.tag) {
    case 'text':
      return renderTextNode(node, ctx);
    case 'icon':
      return renderIcon(node);
    case 'badge':
      return renderBadge(node);
    case 'caption':
      return renderCaption(node);
    case 'divider':
      return renderDivider(node);
    case 'list':
      return renderList(node, ctx);
    case 'list-item':
      return renderListItem(node, ctx.width, 0, 'bullet', 0);
    case 'box':
      return renderBox(node, ctx);
    case 'row':
      return renderRow(node, ctx);
    default: {
      const text = textContent(node).trim();
      if (!text) return { html: '', height: 0, marginTop: 0 };
      return renderParagraph(text, '', '', '', ctx.width, 0);
    }
  }
}

const EVAL_FAIL = Symbol('eval-fail');
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 只读表达式求值器：用于展开选择题里的 `{#each}` / `{#if}` / `{expr}`，绝不调用 eval/Function。 */
function evalDilExpr(src: string, env: Record<string, unknown>): unknown {
  let i = 0;
  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  const peek = (s: string) => src.startsWith(s, i);
  const consume = (s: string): boolean => {
    skipWs();
    if (!src.startsWith(s, i)) return false;
    i += s.length;
    return true;
  };

  const parseExpr = (): unknown => parseTernary();

  const parseTernary = (): unknown => {
    const cond = parseOr();
    if (cond === EVAL_FAIL) return EVAL_FAIL;
    skipWs();
    if (!peek('?')) return cond;
    i++;
    const thenVal = parseExpr();
    if (thenVal === EVAL_FAIL || !consume(':')) return EVAL_FAIL;
    const elseVal = parseExpr();
    if (elseVal === EVAL_FAIL) return EVAL_FAIL;
    return cond ? thenVal : elseVal;
  };

  const parseOr = (): unknown => {
    let left = parseAnd();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      if (!peek('||')) return left;
      i += 2;
      const right = parseAnd();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      left = left || right;
    }
  };

  const parseAnd = (): unknown => {
    let left = parseEquality();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      if (!peek('&&')) return left;
      i += 2;
      const right = parseEquality();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      left = left && right;
    }
  };

  const parseEquality = (): unknown => {
    let left = parseRelational();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      const op = peek('===') ? '===' : peek('!==') ? '!==' : peek('==') ? '==' : peek('!=') ? '!=' : '';
      if (!op) return left;
      i += op.length;
      const right = parseRelational();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      if (op === '===') left = left === right;
      else if (op === '!==') left = left !== right;
      else if (op === '==') left = left == right;
      else left = left != right;
    }
  };

  const parseRelational = (): unknown => {
    let left = parseAdditive();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      const op = peek('<=') ? '<=' : peek('>=') ? '>=' : peek('<') ? '<' : peek('>') ? '>' : '';
      if (!op) return left;
      i += op.length;
      const right = parseAdditive();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      if (op === '<=') left = (left as number) <= (right as number);
      else if (op === '>=') left = (left as number) >= (right as number);
      else if (op === '<') left = (left as number) < (right as number);
      else left = (left as number) > (right as number);
    }
  };

  const parseAdditive = (): unknown => {
    let left = parseMultiplicative();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      const op = peek('+') ? '+' : peek('-') ? '-' : '';
      if (!op) return left;
      i++;
      const right = parseMultiplicative();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      if (op === '+') {
        left = typeof left === 'string' || typeof right === 'string'
          ? String(left) + String(right)
          : Number(left) + Number(right);
      } else {
        left = Number(left) - Number(right);
      }
    }
  };

  const parseMultiplicative = (): unknown => {
    let left = parseUnary();
    if (left === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      const op = peek('*') ? '*' : peek('/') ? '/' : peek('%') ? '%' : '';
      if (!op) return left;
      i++;
      const right = parseUnary();
      if (right === EVAL_FAIL) return EVAL_FAIL;
      if (op === '*') left = Number(left) * Number(right);
      else if (op === '/') left = Number(left) / Number(right);
      else left = Number(left) % Number(right);
    }
  };

  const parseUnary = (): unknown => {
    skipWs();
    if (peek('!')) {
      i++;
      const v = parseUnary();
      return v === EVAL_FAIL ? EVAL_FAIL : !v;
    }
    if (peek('-')) {
      i++;
      const v = parseUnary();
      return v === EVAL_FAIL ? EVAL_FAIL : -Number(v);
    }
    if (peek('+')) {
      i++;
      const v = parseUnary();
      return v === EVAL_FAIL ? EVAL_FAIL : +Number(v);
    }
    return parsePostfix();
  };

  const STRING_GLOBAL = Symbol('String');

  const parsePostfix = (): unknown => {
    let val = parsePrimary();
    if (val === EVAL_FAIL) return EVAL_FAIL;
    while (true) {
      skipWs();
      if (peek('.')) {
        i++;
        skipWs();
        const m = src.slice(i).match(/^([a-zA-Z_$][\w$]*)/);
        if (!m) return EVAL_FAIL;
        const prop = m[1];
        i += prop.length;
        if (val === STRING_GLOBAL && prop === 'fromCharCode') {
          if (!consume('(')) return EVAL_FAIL;
          const args: number[] = [];
          skipWs();
          if (!peek(')')) {
            while (true) {
              const a = parseExpr();
              if (a === EVAL_FAIL) return EVAL_FAIL;
              args.push(Number(a));
              if (!consume(',')) break;
            }
          }
          if (!consume(')')) return EVAL_FAIL;
          val = String.fromCharCode(...args);
          continue;
        }
        if (FORBIDDEN_KEYS.has(prop) || val == null) return EVAL_FAIL;
        if (typeof val === 'string' || Array.isArray(val)) {
          if (prop === 'length') {
            val = val.length;
            continue;
          }
          return EVAL_FAIL;
        }
        if (typeof val === 'object' && Object.prototype.hasOwnProperty.call(val, prop)) {
          val = (val as Record<string, unknown>)[prop];
          continue;
        }
        return EVAL_FAIL;
      }
      if (peek('[')) {
        i++;
        const key = parseExpr();
        if (key === EVAL_FAIL || !consume(']')) return EVAL_FAIL;
        if (val == null) return EVAL_FAIL;
        if (Array.isArray(val) || typeof val === 'string') {
          const idx = Number(key);
          if (!Number.isInteger(idx) || idx < 0 || idx >= val.length) return EVAL_FAIL;
          val = val[idx];
          continue;
        }
        const k = String(key);
        if (FORBIDDEN_KEYS.has(k)) return EVAL_FAIL;
        if (typeof val === 'object' && Object.prototype.hasOwnProperty.call(val, k)) {
          val = (val as Record<string, unknown>)[k];
          continue;
        }
        return EVAL_FAIL;
      }
      return val;
    }
  };

  const parseString = (): string | typeof EVAL_FAIL => {
    const q = src[i++];
    let out = '';
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\' && i + 1 < src.length) {
        const next = src[++i];
        out += next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next;
        i++;
      } else {
        out += src[i++];
      }
    }
    if (src[i] !== q) return EVAL_FAIL;
    i++;
    return out;
  };

  const parsePrimary = (): unknown => {
    skipWs();
    if (i >= src.length) return EVAL_FAIL;
    if (peek('(')) {
      i++;
      const v = parseExpr();
      if (v === EVAL_FAIL || !consume(')')) return EVAL_FAIL;
      return v;
    }
    if (src[i] === '"' || src[i] === "'") return parseString();
    if (peek('[')) {
      i++;
      const arr: unknown[] = [];
      skipWs();
      while (i < src.length && !peek(']')) {
        const el = parseExpr();
        if (el === EVAL_FAIL) return EVAL_FAIL;
        arr.push(el);
        skipWs();
        if (peek(',')) {
          i++;
          skipWs();
        } else break;
      }
      if (!consume(']')) return EVAL_FAIL;
      return arr;
    }
    if (peek('{')) {
      i++;
      const obj: Record<string, unknown> = {};
      skipWs();
      while (i < src.length && !peek('}')) {
        let key: string | typeof EVAL_FAIL;
        if (src[i] === '"' || src[i] === "'") {
          key = parseString();
        } else {
          const km = src.slice(i).match(/^([a-zA-Z_$][\w$]*)/);
          if (!km) return EVAL_FAIL;
          key = km[1];
          i += km[0].length;
        }
        if (key === EVAL_FAIL || FORBIDDEN_KEYS.has(key) || !consume(':')) return EVAL_FAIL;
        const val = parseExpr();
        if (val === EVAL_FAIL) return EVAL_FAIL;
        obj[key] = val;
        skipWs();
        if (peek(',')) {
          i++;
          skipWs();
        } else break;
      }
      if (!consume('}')) return EVAL_FAIL;
      return obj;
    }
    const nm = src.slice(i).match(/^\d+(?:\.\d+)?/);
    if (nm) {
      i += nm[0].length;
      return Number(nm[0]);
    }
    const im = src.slice(i).match(/^([a-zA-Z_$][\w$]*)/);
    if (im) {
      i += im[0].length;
      const ident = im[1];
      if (ident === 'true') return true;
      if (ident === 'false') return false;
      if (ident === 'null') return null;
      if (ident === 'undefined') return undefined;
      if (ident === 'String') return STRING_GLOBAL;
      if (Object.prototype.hasOwnProperty.call(env, ident)) return env[ident];
      return EVAL_FAIL;
    }
    return EVAL_FAIL;
  };

  const result = parseExpr();
  skipWs();
  return i === src.length && result !== STRING_GLOBAL ? result : EVAL_FAIL;
}

/** 从 `{@body ...}` 中提取静态常量绑定（如 `const questions = [...]`），跳过 useState 等运行时调用。 */
function extractBodyEnv(bodies: string[]): Record<string, unknown> {
  const env: Record<string, unknown> = {};
  for (const body of bodies) {
    let i = 0;
    let depth = 0;
    let quote: string | null = null;
    while (i < body.length) {
      const ch = body[i];
      if (quote) {
        if (ch === '\\' && i + 1 < body.length) i++;
        else if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '{' || ch === '[' || ch === '(') {
        depth++;
        i++;
        continue;
      }
      if (ch === '}' || ch === ']' || ch === ')') {
        depth = Math.max(0, depth - 1);
        i++;
        continue;
      }
      if (depth === 0) {
        const m = body.slice(i).match(/^(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=/);
        if (m && (i === 0 || !/[\w$.]/.test(body[i - 1]))) {
          const name = m[1];
          const exprStart = i + m[0].length;
          let j = exprStart;
          let d = 0;
          let q: string | null = null;
          while (j < body.length) {
            const c = body[j];
            if (q) {
              if (c === '\\' && j + 1 < body.length) j++;
              else if (c === q) q = null;
              j++;
              continue;
            }
            if (c === '"' || c === "'" || c === '`') {
              q = c;
              j++;
              continue;
            }
            if (c === '{' || c === '[' || c === '(') d++;
            else if (c === '}' || c === ']' || c === ')') d = Math.max(0, d - 1);
            else if (d === 0 && c === ';') break;
            else if (d === 0 && c === '\n') {
              const rest = body.slice(j + 1).trimStart();
              if (/^(?:const|let|var|function)\b/.test(rest)) break;
            }
            j++;
          }
          const val = evalDilExpr(body.slice(exprStart, j).trim(), env);
          if (val !== EVAL_FAIL) env[name] = val;
          i = j + 1;
          continue;
        }
      }
      i++;
    }
  }
  return env;
}

type ChoiceToken =
  | { kind: 'node'; node: DilNode }
  | { kind: 'each'; expr: string; itemVar: string; indexVar?: string }
  | { kind: 'end-each' }
  | { kind: 'if'; expr: string }
  | { kind: 'else-if'; expr: string }
  | { kind: 'else' }
  | { kind: 'end-if' };

function tokenizeChoiceChildren(children: DilNode[]): ChoiceToken[] {
  const tokens: ChoiceToken[] = [];
  for (const child of children) {
    if (child.type !== 'text') {
      tokens.push({ kind: 'node', node: child });
      continue;
    }
    const s = child.text ?? '';
    let i = 0;
    let textStart = 0;
    const flushText = (end: number) => {
      if (end > textStart) tokens.push({ kind: 'node', node: { type: 'text', text: s.slice(textStart, end) } });
    };
    while (i < s.length) {
      if (s[i] === '{' && (s[i + 1] === '#' || s[i + 1] === '/' || s[i + 1] === ':')) {
        const end = findMatchingBrace(s, i);
        if (end >= 0) {
          const inner = s.slice(i + 1, end).trim();
          const eachM = inner.match(/^#each\s+([\s\S]+?)\s+as\s+([a-zA-Z_$][\w$]*)(?:\s*,\s*([a-zA-Z_$][\w$]*))?$/);
          const ifM = inner.match(/^#if\s+([\s\S]+)$/);
          const elifM = inner.match(/^:else\s+if\s+([\s\S]+)$/);
          if (eachM) {
            flushText(i);
            tokens.push({ kind: 'each', expr: eachM[1].trim(), itemVar: eachM[2], indexVar: eachM[3] });
            i = end + 1;
            textStart = i;
            continue;
          }
          if (inner === '/each') {
            flushText(i);
            tokens.push({ kind: 'end-each' });
            i = end + 1;
            textStart = i;
            continue;
          }
          if (ifM) {
            flushText(i);
            tokens.push({ kind: 'if', expr: ifM[1].trim() });
            i = end + 1;
            textStart = i;
            continue;
          }
          if (elifM) {
            flushText(i);
            tokens.push({ kind: 'else-if', expr: elifM[1].trim() });
            i = end + 1;
            textStart = i;
            continue;
          }
          if (inner === ':else') {
            flushText(i);
            tokens.push({ kind: 'else' });
            i = end + 1;
            textStart = i;
            continue;
          }
          if (inner === '/if') {
            flushText(i);
            tokens.push({ kind: 'end-if' });
            i = end + 1;
            textStart = i;
            continue;
          }
        }
      }
      i++;
    }
    flushText(s.length);
  }
  return tokens;
}

function interpolateText(s: string, env: Record<string, unknown>): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === '{') {
      const end = findMatchingBrace(s, i);
      if (end >= 0) {
        const inner = s.slice(i + 1, end).trim();
        const val = evalDilExpr(inner, env);
        if (val !== EVAL_FAIL) {
          out += val == null ? '' : String(val);
          i = end + 1;
          continue;
        }
      }
    }
    out += s[i++];
  }
  return out;
}

function expandChoiceChildren(children: DilNode[], env: Record<string, unknown>): DilNode[] {
  const tokens = tokenizeChoiceChildren(children);
  const out: DilNode[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.kind === 'node') {
      if (tok.node.type === 'text') {
        out.push({ type: 'text', text: interpolateText(tok.node.text ?? '', env) });
      } else {
        out.push({ ...tok.node, children: expandChoiceChildren(tok.node.children ?? [], env) });
      }
      i++;
      continue;
    }
    if (tok.kind === 'each') {
      let depth = 1;
      let j = i + 1;
      while (j < tokens.length && depth > 0) {
        if (tokens[j].kind === 'each') depth++;
        else if (tokens[j].kind === 'end-each') depth--;
        if (depth > 0) j++;
      }
      if (depth !== 0) {
        i++;
        continue;
      }
      const list = evalDilExpr(tok.expr, env);
      const bodyNodes = tokens.slice(i + 1, j);
      if (Array.isArray(list)) {
        for (let idx = 0; idx < list.length; idx++) {
          const nextEnv: Record<string, unknown> = { ...env, [tok.itemVar]: list[idx] };
          if (tok.indexVar) nextEnv[tok.indexVar] = idx;
          out.push(...expandChoiceTokens(bodyNodes, nextEnv));
        }
      }
      i = j + 1;
      continue;
    }
    if (tok.kind === 'if') {
      let depth = 1;
      let j = i + 1;
      const branches: Array<{ expr: string | null; start: number; end: number }> = [{ expr: tok.expr, start: i + 1, end: -1 }];
      while (j < tokens.length && depth > 0) {
        const cur = tokens[j];
        if (cur.kind === 'if') depth++;
        else if (cur.kind === 'end-if') {
          depth--;
          if (depth === 0) {
            branches[branches.length - 1].end = j;
            break;
          }
        } else if (depth === 1 && (cur.kind === 'else-if' || cur.kind === 'else')) {
          branches[branches.length - 1].end = j;
          branches.push({ expr: cur.kind === 'else-if' ? cur.expr : null, start: j + 1, end: -1 });
        }
        j++;
      }
      if (depth !== 0) {
        i++;
        continue;
      }
      for (const br of branches) {
        if (br.expr === null) {
          out.push(...expandChoiceTokens(tokens.slice(br.start, br.end), env));
          break;
        }
        const cond = evalDilExpr(br.expr, env);
        if (cond !== EVAL_FAIL && cond) {
          out.push(...expandChoiceTokens(tokens.slice(br.start, br.end), env));
          break;
        }
      }
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

function expandChoiceTokens(tokens: ChoiceToken[], env: Record<string, unknown>): DilNode[] {
  // 把 token 切片再封装成临时节点列表，复用同一套嵌套展开逻辑。
  const synth: DilNode[] = tokens.map((t) => {
    if (t.kind === 'node') return t.node;
    if (t.kind === 'each') return { type: 'text', text: `{#each ${t.expr} as ${t.itemVar}${t.indexVar ? ',' + t.indexVar : ''}}` };
    if (t.kind === 'end-each') return { type: 'text', text: '{/each}' };
    if (t.kind === 'if') return { type: 'text', text: `{#if ${t.expr}}` };
    if (t.kind === 'else-if') return { type: 'text', text: `{:else if ${t.expr}}` };
    if (t.kind === 'else') return { type: 'text', text: '{:else}' };
    return { type: 'text', text: '{/if}' };
  });
  return expandChoiceChildren(synth, env);
}

function hasChoiceTemplate(node: DilNode): boolean {
  if (node.type === 'text') return /\{(?:#each|#if|\/each|\/if|:else)\b/.test(node.text ?? '');
  return (node.children ?? []).some(hasChoiceTemplate);
}

/**
 * 判断一个 box 是不是选择题（含 radio-group / radio）：选择题保留静态文字，不画成图。
 * 不能仅因含 `<button>` 就判为选择题：交互式演示组件（如 `<box>` 内嵌 `<svg>` + `<button>`）
 * 同样会用按钮驱动本地状态，且用户脚本也只跳过含 radio 的块，否则还会造成截图队列错位。
 */
function isChoiceBox(node: DilNode): boolean {
  if (node.tag === 'radio-group' || node.tag === 'radio') return true;
  return (node.children ?? []).some(isChoiceBox);
}

function collectChoiceText(node: DilNode, out: string[]): void {
  if (node.type === 'text') {
    const t = (node.text ?? '').trim();
    if (t) out.push(t);
    return;
  }
  if (node.tag === 'radio' || node.tag === 'button' || node.tag === 'text') {
    const t = textContent(node).trim();
    if (t) out.push(t);
    return;
  }
  for (const child of node.children ?? []) collectChoiceText(child, out);
}

function choiceMarkdown(node: DilNode, env: Record<string, unknown> = {}): string {
  const expanded: DilNode = hasChoiceTemplate(node)
    ? { ...node, children: expandChoiceChildren(node.children ?? [], env) }
    : node;
  const parts: string[] = [];
  collectChoiceText(expanded, parts);
  return parts.join('\n\n');
}

function componentSvg(node: DilNode): string {
  const rendered = renderNode(node, { width: COMPONENT_WIDTH, gap: 0, prevType: null, isFirst: true });
  const height = Math.max(1, Math.ceil(rendered.height + 4));
  const html = `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${COMPONENT_WIDTH}px;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:#0d0d0d;box-sizing:border-box;"><style>${STYLE}</style>${rendered.html}</div>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${COMPONENT_WIDTH}" height="${height}" viewBox="0 0 ${COMPONENT_WIDTH} ${height}"><foreignObject x="0" y="0" width="${COMPONENT_WIDTH}" height="${height}">${html}</foreignObject></svg>`;
}

/**
 * 抽取对话主线里的原始消息列表（时间正序）。
 * 优先 `messages`，其次 `assistant_messages`，最后从 `mapping` 的 `current_node` 沿 `parent` 回溯。
 */
function extractMainline(conv: Record<string, unknown>): unknown[] {
  if (Array.isArray(conv.messages)) return conv.messages;
  if (Array.isArray(conv.assistant_messages)) return conv.assistant_messages;
  if (conv.mapping && typeof conv.mapping === 'object') {
    const mapping = conv.mapping as Record<string, { parent?: string | null; message?: unknown } | undefined>;
    const currentNode = typeof conv.current_node === 'string' ? conv.current_node : '';
    if (currentNode && mapping[currentNode]) {
      // 从 current_node 沿 parent 回溯主线，再反转为时间正序，避免混入重生成/编辑的历史分支。
      const chain: unknown[] = [];
      const seen = new Set<string>();
      let cur: string | null | undefined = currentNode;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const node: { parent?: string | null; message?: unknown } | undefined = mapping[cur];
        if (!node) break;
        if (node.message) chain.push(node.message);
        cur = node.parent;
      }
      return chain.reverse();
    }
    return Object.values(mapping)
      .map((v) => v?.message)
      .filter(Boolean);
  }
  return [];
}

/** 把原始消息规范化成 { id, role, contentType, text }；不支持的消息返回 null。 */
function normalizeMessage(item: unknown): ChatgptMessage | null {
  const m = item as Record<string, unknown>;
  const author = (m.author ?? {}) as Record<string, unknown>;
  const content = (m.content ?? {}) as Record<string, unknown>;
  const metadata = (m.metadata ?? {}) as Record<string, unknown>;
  if (metadata.is_visually_hidden_from_conversation === true) return null;
  // 离线抓下来的 assistant_messages 条目只有 { id, text }，按 AI 回答处理。
  const isBare = typeof m.text === 'string' && content.content_type === undefined;
  const role = String(author.role ?? (isBare ? 'assistant' : ''));
  const contentType = String(content.content_type ?? (isBare ? 'text' : ''));
  const parts = Array.isArray(content.parts) ? content.parts.filter((p): p is string => typeof p === 'string') : [];
  const text = parts.length > 0 ? parts.join('') : typeof m.text === 'string' ? m.text : '';
  if (role !== 'assistant' && role !== 'user') return null;
  if (contentType !== 'text') return null;
  if (!text.trim()) return null;
  return { id: String(m.id ?? ''), role, contentType, text };
}

/** 从对话 JSON 里挑出要导入的 AI 正文回答：每条一张卡，不查重（重复由用户自己删）。 */
export function selectAssistantMessages(conversation: unknown): ChatgptMessage[] {
  const conv = conversation as Record<string, unknown>;
  if (!Array.isArray(conv.messages) && Array.isArray(conv.assistant_messages)) {
    // 离线抓下来的对话 JSON：已经是 AI 回答，直接按 { id, text } 读。
    return (conv.assistant_messages as Record<string, unknown>[])
      .map((m) => ({
        id: String(m?.id ?? ''),
        role: 'assistant',
        contentType: 'text',
        text: typeof m?.text === 'string' ? m.text : '',
      }))
      .filter((m) => m.text.trim());
  }
  const out: ChatgptMessage[] = [];
  for (const item of extractMainline(conv)) {
    const m = normalizeMessage(item);
    if (m && m.role === 'assistant') out.push(m);
  }
  return out;
}

/**
 * 按 `messageIds` 从对话主线挑消息（用户与 AI 回答都支持）；不传时等同于 `selectAssistantMessages`。
 * 结果保持会话原本的时间顺序，不按 `messageIds` 参数顺序。
 */
export function selectConversationMessages(conversation: unknown, messageIds?: string[]): ChatgptMessage[] {
  if (messageIds === undefined) return selectAssistantMessages(conversation);
  const conv = conversation as Record<string, unknown>;
  const wanted = new Set(messageIds);
  const out: ChatgptMessage[] = [];
  for (const item of extractMainline(conv)) {
    const m = normalizeMessage(item);
    if (m && wanted.has(m.id)) out.push(m);
  }
  return out;
}

/** 从对话主线取出全部可见非空的用户与 AI 消息（时间正序）。 */
export function selectAllConversationMessages(conversation: unknown): ChatgptMessage[] {
  const conv = conversation as Record<string, unknown>;
  const out: ChatgptMessage[] = [];
  for (const item of extractMainline(conv)) {
    const m = normalizeMessage(item);
    if (m) out.push(m);
  }
  return out;
}

/** 用户消息原文作为卡片正面：规范化换行、去掉首尾空白，不走 DIL 解析。 */
export function renderUserMessageMarkdown(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

/** 网页里采集到的图示截图（由用户脚本上传）。 */
export interface CapturedImage {
  /** 对话消息 id（和 ChatgptMessage.id 一致）。 */
  messageId: string;
  /** 该消息里第几个图示（DOM 文档顺序，含公式）。 */
  domIndex: number;
  /** DOM 组件类型：box、badge、math… */
  type: string;
  /** data:image/png;base64,… */
  dataUrl: string;
}

export interface RenderWithImagesOptions {
  /** 保存采集到的图片字节。 */
  saveMedia: (bytes: Buffer, mime: string) => { path: string; created: boolean };
  /**
   * 保存一个可离线组件档案（不传时行为与只截图的旧路线完全一致）。
   * 返回的 hash 用来在 Markdown 图片路径后面拼 `#widget=<hash>`。
   */
  saveWidget?: (payload: DilWidgetPayload) => { hash: string; path: string; created: boolean };
  /** 当前回答的消息 id，写进组件档案便于溯源。 */
  messageId?: string;
  /** 共享截图队列：两段渲染共用同一个池，避免前后段抢图错位。 */
  imagePool?: Map<string, CapturedImage[]>;
}

/** 把截图按 domIndex 升序、type 分组，供多段渲染共享消费。 */
export function buildImagePool(images: CapturedImage[]): Map<string, CapturedImage[]> {
  const pool = new Map<string, CapturedImage[]>();
  for (const im of [...images].sort((a, b) => a.domIndex - b.domIndex)) {
    const list = pool.get(im.type) ?? [];
    list.push(im);
    pool.set(im.type, list);
  }
  return pool;
}

/** 卡片体检：结构性质检查，不针对某个具体组件。 */
export interface CardReport {
  /** 源码里的块级视觉节点数。 */
  visualNodes: number;
  /** 实际用上的块级截图数。 */
  componentImages: number;
  /** 没有网页截图、改用占位 SVG 当封面的组件数。 */
  placeholderCovers: number;
  /** 采集不到、退化成文字的节点数。 */
  fallback: number;
  /** 卡片里残留的 DIL 标签。 */
  leftoverTags: string[];
  /** 卡片里残留的 LaTeX 分隔符个数。 */
  leftoverLatex: number;
  /** 行数与表头不一致的表格个数。 */
  brokenTables: number;
  /** 源码里有、卡片里找不到的文字段落。 */
  missingText: string[];
}

// ---------- 可离线组件（widget）提取 ----------

/** 根标签在这些组件里时，即使不在一档/二档名单里也可以整块存成组件。 */
const WIDGET_ROOT_TAGS = new Set(['svg', 'box', 'card', 'grid', 'row', 'column']);

/** 事件属性：带任何一个就当交互组件处理。 */
const EVENT_ATTR_RE = /\son(?:Click|Change|Input|Submit|Toggle|Select|Focus|Mouse)?\s*=\s*[{"]/;

/** 收集子树里出现的标签名（去重）。 */
function collectTagNames(node: DilNode, out: Set<string>): void {
  if (node.type === 'text') return;
  if (node.tag) out.add(node.tag);
  for (const child of node.children ?? []) collectTagNames(child, out);
}

/** 子树里是否含有必须靠网页截图兜底的三档组件。 */
function hasTier3Tag(node: DilNode): boolean {
  if (node.type === 'text') return false;
  if (node.tag && TIER3_FALLBACK_TAGS.has(node.tag)) return true;
  return (node.children ?? []).some(hasTier3Tag);
}

/** 该块能否整块存成离线组件（三档组件不算）。 */
function isWidgetNode(node: DilNode): boolean {
  if (node.type !== 'tag' || !node.rawSource) return false;
  const root = node.tag ?? '';
  if (!OFFLINE_DIL_TAGS.has(root) && !WIDGET_ROOT_TAGS.has(root)) return false;
  return !hasTier3Tag(node);
}

/** 交互组件判定：① {@body} 里有 useState / DIL.；② 源码里有事件属性；③ 子树里有交互控件。 */
function widgetKindOf(node: DilNode, tags: string[], bodies: string[]): 'interactive' | 'static' {
  if (bodies.some((b) => b.includes('useState') || b.includes('DIL.'))) return 'interactive';
  if (EVENT_ATTR_RE.test(node.rawSource ?? '')) return 'interactive';
  if (tags.some((t) => INTERACTIVE_DIL_TAGS.has(t))) return 'interactive';
  return 'static';
}

/**
 * 去掉文本里的所有 DIL 模板表达式（{@body}/{#each}/{#if}/{:else}/{/each}/{/if} 以及普通插值 {expr}）。
 * 未闭合的 `{` 说明后面的模板代码不完整，从该 `{` 到结尾整段丢弃。
 */
function stripTemplateDirectives(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === '{') {
      const end = findMatchingBrace(s, i);
      if (end < 0) break;
      i = end + 1;
      out += ' ';
      continue;
    }
    out += s[i++];
  }
  return out;
}

/** 清理空白、模板指令与行内标记，取适合当标题的短语。 */
function cleanTitle(s: string): string {
  const t = stripTemplateDirectives(s)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接只留文字
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*|==|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > 24 ? t.slice(0, 24).trimEnd() : t;
}

/** 按钮/选项/标签页一类“分组文本”标签，用来取标题（badge、caption 是行内点缀，不当标题）。 */
const GROUP_TEXT_TAGS = ['button', 'radio', 'radio-group', 'tab', 'segmented-control-option'];

/** 按文档顺序取第一个指定标签的文本。 */
function firstTextByTag(node: DilNode, tags: readonly string[]): string {
  if (node.type === 'text') return '';
  if (node.tag && tags.includes(node.tag)) {
    const t = cleanTitle(textContent(node));
    if (t) return t;
  }
  for (const child of node.children ?? []) {
    const t = firstTextByTag(child, tags);
    if (t) return t;
  }
  return '';
}

/** 组件标题：优先 <title>/<heading> 文本，其次按钮/分组文本，再次纯文本前 24 字。 */
function widgetTitle(node: DilNode, kind: 'interactive' | 'static'): string {
  const heading = firstTextByTag(node, ['title', 'heading']);
  if (heading) return heading;
  const group = firstTextByTag(node, GROUP_TEXT_TAGS);
  if (group) return group;
  const plain = cleanTitle(textContent(node));
  return plain || (kind === 'interactive' ? '交互演示' : '结构图示');
}

/** 把一个块级节点打包成 DilWidgetPayload。 */
function buildWidgetPayload(node: DilNode, tags: string[], bodies: string[], messageId?: string): DilWidgetPayload {
  const kind = widgetKindOf(node, tags, bodies);
  const payload: DilWidgetPayload = {
    version: 1,
    kind,
    title: widgetTitle(node, kind),
    bodies: kind === 'interactive' ? bodies : [],
    source: node.rawSource ?? '',
    tags,
  };
  if (messageId) payload.messageId = messageId;
  return payload;
}

/** 组件档案哈希：对 JSON 取 sha256 前 16 位十六进制，重复导入自然幂等。 */
export function widgetHash(payload: DilWidgetPayload): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

/** SVG 文本转义，保证生成的封面图永远是合法的 UTF-8 SVG。 */
function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 无网页截图时的占位封面：640×160 圆角卡片 + 标题 + 「可交互组件 / 图示组件」角标。
 * 只是封面，组件内容靠 .widget.json 实时渲染，所以保持简洁即可。
 */
export function buildWidgetCoverSvg(title: string, kind: 'interactive' | 'static'): string {
  const fallbackTitle = kind === 'interactive' ? '交互演示' : '结构图示';
  const t = xmlEscape((title.trim() || fallbackTitle).slice(0, 24));
  const badge = kind === 'interactive' ? '可交互组件' : '图示组件';
  const badgeBg = kind === 'interactive' ? 'rgba(2,133,255,0.12)' : 'rgba(0,0,0,0.06)';
  const badgeFg = kind === 'interactive' ? 'rgb(2,133,255)' : '#5d5d5d';
  const badgeWidth = badge.length * 15 + 20;
  const badgeX = 640 - badgeWidth - 24;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="160" viewBox="0 0 640 160" role="img">',
    '<rect x="0.5" y="0.5" width="639" height="159" rx="14" fill="#fcfcfc" stroke="rgba(0,0,0,0.12)"/>',
    '<rect x="24" y="64" width="4" height="40" rx="2" fill="#0d0d0d"/>',
    `<text x="44" y="92" font-family="-apple-system, system-ui, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="22" font-weight="600" fill="#0d0d0d">${t}</text>`,
    `<rect x="${badgeX}" y="20" width="${badgeWidth}" height="26" rx="13" fill="${badgeBg}"/>`,
    `<text x="${badgeX + 10}" y="38" font-family="-apple-system, system-ui, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="14" fill="${badgeFg}">${xmlEscape(badge)}</text>`,
    '</svg>',
  ].join('');
}

/**
 * 图片 alt：换行换成空格；方括号成对且顺序正确时原样保留（markdown-it 能正确解析嵌套方括号），
 * 否则整段去掉方括号——alt 里出现未闭合的 `[` 会让 `![...](...)` 被解析成链接，组件图失效。
 */
function escapeAlt(s: string): string {
  const t = s.replace(/[\n\r]+/g, ' ').trim();
  let depth = 0;
  let balanced = true;
  for (const ch of t) {
    if (ch === '[') depth++;
    else if (ch === ']') {
      if (depth === 0) { balanced = false; break; }
      depth--;
    }
  }
  if (depth !== 0) balanced = false;
  const safe = balanced ? t : t.replace(/[\[\]]/g, '');
  return safe || '图示';
}

const DIL_TAG_RE =
  /<(?:box|badge|Link|AsyncImage|WritingBlock|radio-group|radio|button|grid|grid-item|row|caption|icon|title|list|list-item|text)\b|\{(?:@body|#each|\/each|#if|\/if|:else)\b/g;

function stripCodeFences(md: string): string {
  return md.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** 按未转义的 `|` 切分表格行单元格（`\|` 是内容字符，不是列分隔符）。 */
function splitTableCells(line: string): string[] {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      cur += ch + line[i + 1];
      i++;
      continue;
    }
    if (ch === '|') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.slice(1, -1);
}

/**
 * 图标名 → 字形。`<icon>` 是行内原子元素，不截图、不当块级组件：
 * 表格单元格里的 ✓/✗ 必须留在同一行，否则整张表会被空行拆散。
 */
const ICON_GLYPHS: Record<string, string> = {
  check: '✓',
  'check-circle': '✓',
  'check-circle-filled': '✓',
  'circle-check': '✓',
  x: '✗',
  'x-circle': '✗',
  close: '✗',
  plus: '+',
  minus: '−',
  'arrow-up': '↑',
  'arrow-down': '↓',
  'arrow-left': '←',
  'arrow-right': '→',
  'arrow-down-up': '↕',
  'chevron-up': '▴',
  'chevron-down': '▾',
  'chevron-left': '◂',
  'chevron-right': '▸',
  info: 'ⓘ',
  'alert-triangle': '⚠',
  'alert-circle': '⚠',
  clock: '◷',
  star: '★',
  heart: '♥',
  file: '▤',
  folder: '▣',
};

/** 图标颜色 → 卡片 Markdown 支持的 data-tc 色调（success 绿、secondary 灰，与网页一致）。 */
function iconTone(name: string): string {
  switch (name) {
    case 'success':
      return 'green';
    case 'danger':
      return 'red';
    case 'info':
      return 'blue';
    case 'secondary':
      return 'grey';
    default:
      return '';
  }
}

/** 把认得出的 `<icon>` 转成行内字形；认不出返回 null，交给组件沙箱渲染。 */
function iconMarkdown(node: DilNode): string | null {
  const glyph = ICON_GLYPHS[strAttr(node, 'name')];
  if (!glyph) return null;
  const tone = iconTone(strAttr(node, 'color'));
  return tone ? `<span data-tc="${tone}">${glyph}</span>` : glyph;
}

/** 当前缓冲区是否停在一条尚未结束的表格行里（最后一行以 `|` 开头）。 */
function inTableRow(buf: string): boolean {
  return /(?:^|\n)[ \t]*\|[^\r\n]*$/.test(buf);
}

/** 与网页端采集脚本的 TEXTISH 保持一致：这类组件转文字，不截图。 */
const TEXTISH_TAGS = new Set(['text', 'title', 'list', 'list-item', 'table', 'blockquote', 'divider']);

/** 该节点是否要消费一张网页截图（视觉类组件，排除文字类与选择题）。 */
function isVisualNode(node: DilNode): boolean {
  if (node.type !== 'tag') return false;
  const tag = node.tag ?? '';
  if (TEXTISH_TAGS.has(tag)) return false;
  if (tag === 'box' && isChoiceBox(node)) return false;
  return tag !== 'radio-group' && tag !== 'radio' && tag !== 'button';
}

/** 表格完整性：每个表格块里，每一行的单元格数必须等于表头列数。 */
function brokenTableCount(md: string): number {
  const lines = md.split('\n');
  let broken = 0;
  let headerCells = 0;
  let inTable = false;
  let fence: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    const fm = /^(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) {
        fence = fm[1][0];
      } else if (fm[1][0] === fence && line === fm[1]) {
        fence = null;
      }
      inTable = false;
      headerCells = 0;
      continue;
    }
    if (fence) continue;
    if (!line.startsWith('|')) {
      inTable = false;
      headerCells = 0;
      continue;
    }
    const cells = splitTableCells(line).length;
    if (!inTable) {
      inTable = true;
      headerCells = cells;
      continue;
    }
    if (/^\|[-:\s|]+\|$/.test(line)) continue; // 分隔行
    if (cells !== headerCells) broken++;
  }
  return broken;
}

/**
 * 把一条回答转成卡片正面 Markdown：文字保留 Markdown，图示用网页真实截图。
 * 组件按载体分类：文字类转 Markdown / LaTeX，视觉类截图，行内组件拼回段落。
 * 采集不到的组件退化成文字内容（没有文字才写占位符），并计入 fallback。
 */
export function renderAnswerMarkdownWithImages(
  text: string,
  images: CapturedImage[],
  opts: RenderWithImagesOptions,
): { markdown: string; media: number; fallback: number; report: CardReport } {
  // Cite / FileCite 都是行内引用标记，复制成文字后保留一个灰色占位。
  const cleaned = text.replace(/<(?:File)?Cite\b[^>]*\/>/g, '〔引用〕');
  const { nodes, bodies } = parseDilWithBodies(cleaned);
  const bodyEnv = bodies.length ? extractBodyEnv(bodies) : {};

  // 按类型分组，组内保持 DOM 顺序；每个节点按类型取下一张。
  // 双段渲染时由调用方传入共享池，保证评价段与正文段按文档顺序消费截图。
  const byType = opts.imagePool ?? buildImagePool(images);

  let media = 0;
  let fallback = 0;
  let visualNodes = 0;
  let componentImages = 0;
  let placeholderCovers = 0;
  const expectedText: string[] = [];
  const blocks: string[] = [];

  const saveImage = (im: CapturedImage): string | null => {
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(im.dataUrl);
    if (!m) return null;
    const saved = opts.saveMedia(Buffer.from(m[2], 'base64'), m[1]);
    // media 数的是「卡片里用了多少张图」，不是「新建了多少个文件」：
    // 同一张截图重复导入时文件已存在（哈希去重），但卡片确实用上了它。
    media++;
    return saved.path;
  };

  const takeImage = (type: string): string | null => {
    const im = byType.get(type)?.shift();
    return im ? saveImage(im) : null;
  };

  // 行内组件（徽章、链接、引用）要拼回当前段落，否则会把表格行/句子切成碎片。
  // 只有块级组件才另起一块。
  let buf = '';
  const flush = () => {
    const t = buf.trim();
    if (t) blocks.push(t);
    buf = '';
  };
  const INLINE_TAGS = new Set(['badge', 'Link', 'Cite', 'FileCite']);

  for (const node of nodes) {
    if (node.type === 'text') {
      let t = node.text ?? '';
      // 公式是文本内容，不是图示：卡片本身用 KaTeX 渲染，转成 Markdown 的
      // $…$（行内）和 $$…$$（块）即可，不截图，也就不会因为采集失败而丢公式。
      t = t.replace(/\\\[([\s\S]*?)\\\]/g, (_w, body) => `$$\n${body.trim()}\n$$`);
      t = t.replace(/\\\(([\s\S]*?)\\\)/g, (_w, body) => `$${body.trim()}$`);
      // ```mermaid 代码块在网页里渲染成流程图（app widget），用截图替换；
      // 没采集到就保留源码，至少内容不丢。
      t = t.replace(/```mermaid\s*\n([\s\S]*?)```/g, (whole) => {
        const path = takeImage('mermaid');
        return path ? `![](${path})` : whole;
      });
      // 体检用：这段文字应该在卡片里能找到（公式部分除外，公式会被替换成图片/文本）。
      const plain = collapse(t.replace(/\\\[[\s\S]*?\\\]/g, '').replace(/\\\([\s\S]*?\\\)/g, ''));
      if (plain) expectedText.push(plain);
      buf += t;
      continue;
    }

    const tag = node.tag ?? '';
    if (tag === 'Cite' || tag === 'FileCite') continue;

    if (INLINE_TAGS.has(tag)) {
      if (tag === 'badge') {
        const path = takeImage('badge');
        buf += path ? `![](${path})` : textContent(node).trim();
      } else if (tag === 'Link') {
        const url = strAttr(node, 'url');
        const title = strAttr(node, 'title') || url;
        buf += url ? `[${title}](${url})` : title;
      }
      continue;
    }

    // 图标同样是行内元素（表格里的 ✓/✗ 最常见），转成字形拼回当前行。
    // 认不出名字的图标仍走组件沙箱；但表格行里不能放块级组件，退回圆点。
    if (tag === 'icon') {
      const md = iconMarkdown(node);
      if (md) {
        buf += md;
        continue;
      }
      if (inTableRow(buf)) {
        buf += '•';
        continue;
      }
    }

    // 表格单元格里的 <text color="...">...</text> 必须留在当前行，不能 flush 断行把表格拆烂。
    if (tag === 'text' && inTableRow(buf)) {
      buf += fallbackText(node).replace(/\s*\r?\n\s*/g, ' ').trim();
      continue;
    }

    // 表格行还没闭合时，视觉节点也只能留在行内：另起一块会在行中间插空行，把整张表拆散。
    // 只处理会被网页截图的节点，文字类组件（list/title 等）本来就不会出现在单元格里。
    if (inTableRow(buf) && isVisualNode(node)) {
      const path = takeImage('component');
      visualNodes++;
      if (path) {
        componentImages++;
        buf += `![](${path})`;
      } else {
        fallback++;
        buf += fallbackText(node).replace(/\s*\r?\n\s*/g, ' ').trim() || '〔图示〕';
      }
      continue;
    }

    flush();
    if (tag === 'divider') {
      blocks.push('---');
      continue;
    }
    if (tag === 'box' && isChoiceBox(node)) {
      const md = choiceMarkdown(node, bodyEnv);
      if (md) blocks.push(md);
      continue;
    }
    if (tag === 'radio-group' || tag === 'radio' || tag === 'button') {
      const md = choiceMarkdown(node, bodyEnv);
      if (md) blocks.push(md);
      continue;
    }
    if (tag === 'text') {
      const t = fallbackText(node);
      if (t) blocks.push(t);
      continue;
    }
    // 以下文字类组件与用户脚本里的 TEXTISH 保持一致（网页端不截图，服务端直接转成 Markdown）。
    if (tag === 'list') {
      const md = listMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    if (tag === 'list-item') {
      const md = listMarkdown({ type: 'tag', tag: 'list', children: [node] });
      if (md) blocks.push(md);
      continue;
    }
    if (tag === 'blockquote') {
      const md = blockquoteMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    if (tag === 'title' || tag === 'table') {
      const md = richTextMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    // 可离线的交互组件与静态图示组件：整块存成 .widget.json，
    // 封面优先用网页截图，没有就自动生成简洁的占位 SVG，不再退化成一团乱文字。
    if (opts.saveWidget && isWidgetNode(node)) {
      const tagSet = new Set<string>();
      collectTagNames(node, tagSet);
      const tags = [...tagSet].sort();
      const payload = buildWidgetPayload(node, tags, bodies, opts.messageId);
      const widget = opts.saveWidget(payload);
      // 先按文档顺序消耗一张截图，保证 visualNodes 与 componentImages 的计数和顺序不错位。
      let coverPath = takeImage('component');
      if (!coverPath) {
        const svg = opts.saveMedia(Buffer.from(buildWidgetCoverSvg(payload.title, payload.kind), 'utf8'), 'image/svg+xml');
        coverPath = svg.path;
        placeholderCovers++;
      }
      visualNodes++;
      componentImages++;
      blocks.push(`![${escapeAlt(payload.title)}](${formatWidgetSrc(coverPath, widget.hash)})`);
      continue;
    }
    // 块级视觉节点不看类型名，按文档顺序取下一张截图：
    // AsyncImage 在网页里渲染成 box、WritingBlock 渲染成编辑器 widget，
    // 名字对不上也不会错位。
    visualNodes++;
    const path = takeImage('component');
    if (path) {
      componentImages++;
      blocks.push(`![](${path})`);
      continue;
    }
    // 采集不到：先退化成文字内容；连文字都没有才写占位符。
    // 绝不画空 SVG —— 空条既没内容又误导。
    fallback++;
    const t = fallbackText(node);
    blocks.push(t || '〔图示未采集〕');
  }
  flush();
  const markdown = blocks.join('\n\n').trim();
  const noCode = stripCodeFences(markdown);
  const flat = collapse(markdown);
  const report: CardReport = {
    visualNodes,
    componentImages,
    placeholderCovers,
    fallback,
    leftoverTags: [...new Set(noCode.match(DIL_TAG_RE) ?? [])],
    leftoverLatex: (noCode.match(/\\\[|\\\(/g) ?? []).length,
    brokenTables: brokenTableCount(markdown),
    missingText: expectedText.filter((t) => !flat.includes(t)),
  };
  return { markdown, media, fallback, report };
}

/** 把一条回答转成卡片正面 Markdown：文字保留 Markdown，组件换成 SVG 图片（旧路线，作为兜底保留）。 */
export function renderAnswerMarkdown(text: string, opts: RenderOptions): { markdown: string; media: number } {
  // Cite / FileCite 都是行内引用标记，复制成文字后保留一个灰色占位。
  const cleaned = text.replace(/<(?:File)?Cite\b[^>]*\/>/g, '〔引用〕');
  const { nodes, bodies } = parseDilWithBodies(cleaned);
  const bodyEnv = bodies.length ? extractBodyEnv(bodies) : {};
  const blocks: string[] = [];
  let media = 0;
  for (const node of nodes) {
    if (node.type === 'text') {
      const t = (node.text ?? '').trim();
      if (t) blocks.push(t);
      continue;
    }
    if (node.tag === 'Cite' || node.tag === 'FileCite') continue;
    if (node.tag === 'divider') {
      blocks.push('---');
      continue;
    }
    if (node.tag === 'box' && isChoiceBox(node)) {
      const md = choiceMarkdown(node, bodyEnv);
      if (md) blocks.push(md);
      continue;
    }
    if (node.tag === 'radio-group' || node.tag === 'radio' || node.tag === 'button') {
      const md = choiceMarkdown(node, bodyEnv);
      if (md) blocks.push(md);
      continue;
    }
    if (node.tag === 'text') {
      const t = textContent(node).trim();
      if (t) blocks.push(t);
      continue;
    }
    if (node.tag === 'list') {
      const md = listMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    if (node.tag === 'list-item') {
      const md = listMarkdown({ type: 'tag', tag: 'list', children: [node] });
      if (md) blocks.push(md);
      continue;
    }
    if (node.tag === 'blockquote') {
      const md = blockquoteMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    if (node.tag === 'title' || node.tag === 'table') {
      const md = richTextMarkdown(node);
      if (md) blocks.push(md);
      continue;
    }
    const svg = componentSvg(node);
    const saved = opts.saveMedia(svg);
    if (saved.created) media++;
    blocks.push(`![](${saved.path})`);
  }
  return { markdown: blocks.join('\n\n').trim(), media };
}

/** 媒体文件名：内容哈希，重复导入不会重复写文件。 */
export function mediaFileName(svg: string): string {
  const hash = createHash('sha256').update(svg).digest('hex').slice(0, 16);
  return `${hash}.svg`;
}

/** 卡片正面内容哈希：重复导入时用来判断卡片是否被用户改过。 */
export function frontHash(markdown: string): string {
  return createHash('sha256').update(markdown).digest('hex').slice(0, 16);
}
