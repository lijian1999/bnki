/**
 * DIL 模板编译器：将 ChatGPT DIL 模板源码编译为可在沙箱中执行的 JavaScript 代码字符串。
 *
 * 运行时需注入全局对象：
 * - DIL: render、useState、useEffect、useMemo、useRef、useCallback、useConstants、useAppData、useNow、useId
 * - __dil: h、Fragment、safe、each、mdInline、mdBlock
 */

// ─── AST ─────────────────────────────────────────────────────────

type AstNode = TextNode | ExprNode | TagNode | EachNode | IfNode;

interface TextNode { type: 'text'; content: string; raw?: boolean; fence?: boolean }
interface ExprNode { type: 'expr'; expr: string }
interface TagNode { type: 'tag'; name: string; attrs: AttrEntry[]; children: AstNode[] }
interface EachNode { type: 'each'; listExpr: string; item: string; index: string; children: AstNode[] }
interface IfNode { type: 'if'; branches: IfBranch[] }
interface IfBranch { cond: string | null; children: AstNode[] }

type AttrKind = 'bool' | 'str' | 'expr';
interface AttrEntry { name: string; kind: AttrKind; val?: string }

// ─── 解析上下文 ──────────────────────────────────────────────────

interface Ctx { src: string; pos: number }

/** 解析器停止时携带的指令（null = 遇到 </tag> 停止） */
interface StopDir { type: '/if' | '/each' | 'else if' | 'else' }

// ─── 字符工具 ────────────────────────────────────────────────────

function skipWs(ctx: Ctx): void {
  while (ctx.pos < ctx.src.length && /\s/.test(ctx.src[ctx.pos])) ctx.pos++;
}

/**
 * 在 src[i] 处（`i` 指向开始定界符 `open`），找到对应闭合定界符的下标。
 * 跳过引号字符串和模板字符串内的同类型字符。
 */
function findClose(
  src: string, i: number,
  open: string, close: string,
): number {
  let depth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      i = skipStr(src, i); continue;
    }
    if (ch === '`') {
      i = skipTemplate(src, i); continue;
    }
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function skipStr(src: string, i: number): number {
  const q = src[i]; i++;
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue; }
    if (src[i] === q) { i++; break; }
    i++;
  }
  return i;
}

/** 跳过模板字符串（包括 ${…} 插值部分） */
function skipTemplate(src: string, i: number): number {
  i++; // 跳过开引号 `
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue; }
    if (src[i] === '`') { i++; break; }
    if (src[i] === '$' && src[i + 1] === '{') {
      i += 2;
      let d = 1;
      while (i < src.length && d > 0) {
        if (src[i] === '"' || src[i] === "'") { i = skipStr(src, i); continue; }
        if (src[i] === '`') { i = skipTemplate(src, i); continue; }
        if (src[i] === '{') d++;
        else if (src[i] === '}') d--;
        i++;
      }
      continue;
    }
    i++;
  }
  return i;
}

/**
 * 扫描从 `start` 起的标签，返回 `>` 的位置。
 * 跳过属性里的 `{...}` 表达式、字符串，避免把 `=>` 或三元 `>` 误判为标签结束。
 */
function findTagEnd(src: string, start: number): number {
  let depth = 0;
  let i = start + 1; // 跳过 '<'
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") { i = skipStr(src, i); continue; }
    if (depth === 0 && ch === '>') return i;
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return -1;
}

/** 在 {#each …} 的内容中找最外层的 ` as `（depth=0、不在字符串/模板串内） */
function findLastOuterAs(s: string): number {
  let depth = 0, i = 0, last = -1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") { i = skipStr(s, i); continue; }
    if (ch === '`') { i = skipTemplate(s, i); continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; i++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; i++; continue; }
    if (depth === 0 && i + 2 < s.length &&
      s[i] === ' ' && s[i + 1] === 'a' && s[i + 2] === 's' &&
      (s[i + 3] === ' ' || s[i + 3] === ',')) {
      last = i;
    }
    i++;
  }
  return last;
}

/** "item, i" → [item, i]; 无逗号 → [item, 'index'] */
function splitIndex(s: string): [string, string] {
  const ci = s.lastIndexOf(',');
  if (ci < 0) return [s.trim(), 'index'];
  return [s.slice(0, ci).trim(), s.slice(ci + 1).trim()];
}

// ─── 标签属性解析 ────────────────────────────────────────────────

function parseAttrs(ctx: Ctx): AttrEntry[] {
  const src = ctx.src;
  const result: AttrEntry[] = [];
  while (ctx.pos < src.length) {
    skipWs(ctx);
    if (ctx.pos >= src.length) break;
    const ch = src[ctx.pos];
    if (ch === '>' || ch === '/') break;
    // 属性名
    const ns = ctx.pos;
    while (ctx.pos < src.length && !/[=>/\s{]/.test(src[ctx.pos])) ctx.pos++;
    const name = src.slice(ns, ctx.pos);
    if (!name) break;

    skipWs(ctx);
    // 表达式属性 name={expr}
    if (ctx.pos < src.length && src[ctx.pos] === '{') {
      const ce = findClose(src, ctx.pos, '{', '}');
      if (ce < 0) break;
      result.push({ name, kind: 'expr', val: src.slice(ctx.pos + 1, ce) });
      ctx.pos = ce + 1;
      continue;
    }
    // name="str" 或 name={expr}（等号形式）
    if (ctx.pos < src.length && src[ctx.pos] === '=') {
      ctx.pos++;
      skipWs(ctx);
      if (ctx.pos >= src.length) break;
      const vc = src[ctx.pos];
      if (vc === '"' || vc === "'") {
        const end = skipStr(src, ctx.pos);
        result.push({ name, kind: 'str', val: src.slice(ctx.pos + 1, Math.max(ctx.pos + 1, end - 1)) });
        ctx.pos = end;
      } else if (vc === '{') {
        const ce = findClose(src, ctx.pos, '{', '}');
        if (ce < 0) break;
        result.push({ name, kind: 'expr', val: src.slice(ctx.pos + 1, ce) });
        ctx.pos = ce + 1;
      }
      continue;
    }
    // 布尔简写
    result.push({ name, kind: 'bool' });
  }
  return result;
}

// ─── 标签解析 ────────────────────────────────────────────────────

interface RawTag { name: string; attrs: AttrEntry[]; selfClose: boolean }

function parseTag(ctx: Ctx): RawTag {
  const src = ctx.src;
  ctx.pos++; // 跳过 '<'
  const ns = ctx.pos;
  while (ctx.pos < src.length && /[a-zA-Z0-9\-_]/.test(src[ctx.pos])) ctx.pos++;
  const name = src.slice(ns, ctx.pos);

  const attrs = parseAttrs(ctx);
  skipWs(ctx);

  let selfClose = false;
  if (ctx.pos < src.length && src[ctx.pos] === '/') {
    selfClose = true; ctx.pos++;
  }
  if (ctx.pos < src.length && src[ctx.pos] === '>') {
    ctx.pos++;
  } else {
    const te = findTagEnd(src, ctx.pos);
    if (te >= 0) ctx.pos = te + 1;
  }
  return { name, attrs, selfClose };
}

// ─── 指令解析 ────────────────────────────────────────────────────

/** 解析 {#if …} … {/if} 块，ctx.pos 在 `{` 处，结束后 pos 在 {/if} 之后 */
function parseIf(ctx: Ctx): IfNode {
  const src = ctx.src;
  const ce = findClose(src, ctx.pos, '{', '}');
  const cond = src.slice(ctx.pos + 5, ce).trim();
  ctx.pos = ce + 1;

  const branches: IfBranch[] = [];
  let r = parseInner(ctx, true);
  branches.push({ cond, children: r.nodes });

  while (r.stop) {
    if (r.stop.type === '/if') break;
    if (r.stop.type === 'else if') {
      const r2 = parseInner(ctx, true);
      branches.push({ cond: (r.stop as { expr?: string }).expr ?? 'true', children: r2.nodes });
      r = r2;
    } else { // else
      const r2 = parseInner(ctx, false);
      branches.push({ cond: null, children: r2.nodes });
      break;
    }
  }
  return { type: 'if', branches };
}

/** 解析 {#each …} … {/each} 块，ctx.pos 在 `{` 处 */
function parseEach(ctx: Ctx, content: string, exprEnd: number): EachNode {
  const listPart = content.slice(5); // skip "each "
  const asPos = findLastOuterAs(listPart);
  let listExpr: string, item: string, index: string;
  if (asPos >= 0) {
    listExpr = listPart.slice(0, asPos).trim();
    [item, index] = splitIndex(listPart.slice(asPos + 3));
  } else {
    listExpr = listPart.trim(); item = 'item'; index = 'index';
  }
  ctx.pos = exprEnd + 1;
  const r = parseInner(ctx, false);
  return { type: 'each', listExpr, item, index, children: r.nodes };
}

/** 位置 i 是否是代码围栏的开头（行首，允许缩进）。 */
function fenceStartAt(src: string, i: number): boolean {
  if (i !== 0 && src[i - 1] !== '\n') return false;
  return /^[ \t]*(?:```|~~~)/.test(src.slice(i));
}

/** 从围栏开头找到闭合围栏行末尾（不含换行）；找不到时返回源码末尾。 */
function findFenceEnd(src: string, start: number): number {
  const headEnd = src.indexOf('\n', start);
  const head = src.slice(start, headEnd < 0 ? src.length : headEnd);
  const m = /^[ \t]*(`{3,}|~{3,})/.exec(head);
  if (!m) return start;
  const marker = m[1];
  const char = marker[0];
  const len = marker.length;
  let pos = headEnd < 0 ? src.length : headEnd + 1;
  while (pos < src.length) {
    const e = src.indexOf('\n', pos);
    const line = src.slice(pos, e < 0 ? src.length : e);
    const t = line.trim();
    if (t.length >= len && t.split('').every((c) => c === char)) {
      return e < 0 ? src.length : e;
    }
    if (e < 0) return src.length;
    pos = e + 1;
  }
  return src.length;
}

// ─── 主解析器 ────────────────────────────────────────────────────

interface InnerResult { nodes: AstNode[]; stop: StopDir | null }

/**
 * 解析内部内容，直到遇到：
 * - `</tag>`：返回 stop=null
 * - `{/if}` / `{/each}`：返回对应 stop
 * - `{:else if}` / `{:else}`（仅 when inIf=true）：返回对应 stop
 */
function parseInner(ctx: Ctx, inIf: boolean): InnerResult {
  const src = ctx.src;
  const nodes: AstNode[] = [];

  while (ctx.pos < src.length) {
    const ch = src[ctx.pos];

    // ── 标签 ──
    if (ch === '<') {
      if (src[ctx.pos + 1] === '/') {
        // 闭合标签：停止，pos 跳过它
        ctx.pos++;
        while (ctx.pos < src.length && src[ctx.pos] !== '>') ctx.pos++;
        if (ctx.pos < src.length) ctx.pos++;
        return { nodes, stop: null };
      }
      const tag = parseTag(ctx);
      // `<escape>` 是原样文本容器：内部内容不参与标签/表达式解析，直接作为文本节点
      if (tag.name === 'escape') {
        if (tag.selfClose) continue; // `<escape/>` 为空
        const closeIdx = src.indexOf('</escape>', ctx.pos);
        if (closeIdx < 0) {
          // 找不到闭合标签：剩余内容全部当文本
          nodes.push({ type: 'text', content: src.slice(ctx.pos), raw: true });
          ctx.pos = src.length;
        } else {
          nodes.push({ type: 'text', content: src.slice(ctx.pos, closeIdx), raw: true });
          ctx.pos = closeIdx + '</escape>'.length;
        }
        continue;
      }
      const children = tag.selfClose ? [] : parseInner(ctx, false).nodes;
      nodes.push({ type: 'tag', name: tag.name, attrs: tag.attrs, children });
      continue;
    }

    // ── 花括号 ──
    if (ch === '{') {
      const ac = src[ctx.pos + 1];

      if (ac === '#') {
        const ce = findClose(src, ctx.pos, '{', '}');
        if (ce < 0) { ctx.pos++; continue; }
        const content = src.slice(ctx.pos + 2, ce);

        if (content.startsWith('each ')) {
          nodes.push(parseEach(ctx, content, ce));
          continue;
        }
        if (content.startsWith('if ')) {
          nodes.push(parseIf(ctx));
          continue;
        }
        // {@body …} 等未知 # 指令：跳过
        ctx.pos = ce + 1;
        continue;
      }

      if (ac === '/') {
        const ce = findClose(src, ctx.pos, '{', '}');
        if (ce < 0) { ctx.pos++; continue; }
        const tag2 = src.slice(ctx.pos + 2, ce).trim();
        ctx.pos = ce + 1;
        return { nodes, stop: { type: ('/' + tag2) as StopDir['type'] } };
      }

      if (ac === ':' && inIf) {
        const ce = findClose(src, ctx.pos, '{', '}');
        if (ce < 0) { ctx.pos++; continue; }
        const content = src.slice(ctx.pos + 2, ce).trim();
        ctx.pos = ce + 1;
        if (content.startsWith('else if ')) {
          return { nodes, stop: { type: 'else if', expr: content.slice(8) } as StopDir };
        }
        if (content === 'else') {
          return { nodes, stop: { type: 'else' } };
        }
        continue;
      }

      // 纯表达式 {expr} 或 {@body …}
      const ce2 = findClose(src, ctx.pos, '{', '}');
      if (ce2 < 0) { ctx.pos++; continue; }
      const expr = src.slice(ctx.pos + 1, ce2).trim();
      ctx.pos = ce2 + 1;
      if (expr.startsWith('@')) continue;
      if (expr) nodes.push({ type: 'expr', expr });
      continue;
    }

    // ── 文本 ──
    // 围栏内部按原样文本处理：花括号、尖括号都不参与表达式/标签解析。
    let te = ctx.pos;
    let fenceAt = -1;
    while (te < src.length && src[te] !== '<' && src[te] !== '{') {
      if (fenceStartAt(src, te)) { fenceAt = te; break; }
      // 行内代码里的花括号/尖括号按原样文本处理，不参与表达式解析。
      if (src[te] === '`') {
        const close = src.indexOf('`', te + 1);
        if (close > te) { te = close + 1; continue; }
      }
      te++;
    }
    if (fenceAt >= 0) {
      if (fenceAt > ctx.pos) nodes.push({ type: 'text', content: src.slice(ctx.pos, fenceAt) });
      const end = findFenceEnd(src, fenceAt);
      nodes.push({ type: 'text', content: src.slice(fenceAt, end), fence: true });
      ctx.pos = end;
      continue;
    }
    nodes.push({ type: 'text', content: src.slice(ctx.pos, te) });
    ctx.pos = te;
  }
  return { nodes, stop: null };
}

// ─── 代码生成 ────────────────────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

/** 解码文本节点里的 HTML 实体，避免 mdInline 再次转义成 `&amp;lt;` */
function decodeEntities(s: string): string {
  const named: Record<string, string> = {
    lt: '<', gt: '>', amp: '&', quot: '"', apos: "'",
  };
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      return String.fromCodePoint(code);
    }
    return named[body] ?? m;
  });
}

/** Markdown 表格分隔行：`|---|:---:|---:|`（首尾竖线可省略）。 */
function isTableDelimiter(line: string): boolean {
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line);
}

/** 文本里是否含 Markdown 表格：表头行 + 分隔行，交给块级渲染。 */
function hasMarkdownTable(s: string): boolean {
  const lines = s.split('\n');
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].trim().startsWith('|') && isTableDelimiter(lines[i + 1].trim())) return true;
  }
  return false;
}

/** 文本里是否含代码围栏（``` 或 ~~~，行首），交给块级渲染。 */
function hasFencedCode(s: string): boolean {
  return /(^|\n)[ \t]*(?:```|~~~)/.test(s);
}

/** 文本里所有 `**` 的起始下标。 */
function starPairIndexes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < s.length; i++) {
    if (s[i] === '*' && s[i + 1] === '*') { out.push(i); i++; }
  }
  return out;
}

/**
 * 跨表达式粗体的开头：文本里最后一个未配对的 `**`。
 * 返回 [plain 前缀, bold 前缀]；没有未配对标记时返回 null。
 */
function splitBoldOpen(s: string): [string, string] | null {
  const idxs = starPairIndexes(s);
  if (idxs.length % 2 === 0) return null;
  const at = idxs[idxs.length - 1];
  return [s.slice(0, at), s.slice(at + 2)];
}

/**
 * 跨表达式粗体的结尾：文本里第一个未配对的 `**`。
 * 返回 [bold 后缀, plain 后缀]；没有未配对标记时返回 null。
 */
function splitBoldClose(s: string): [string, string] | null {
  const idxs = starPairIndexes(s);
  if (idxs.length % 2 === 0) return null;
  const at = idxs[0];
  return [s.slice(0, at), s.slice(at + 2)];
}

/** 子节点按原样文本处理的组件：内部内容不做 Markdown 解析。 */
const RAW_TEXT_TAGS: ReadonlySet<string> = new Set(['code', 'math', 'markdown', 'pre']);

function genChildren(nodes: AstNode[], inSvg: boolean, rawText = false): string {
  const parts: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    // 跨表达式粗体：`**{expr}**` / `**前缀 {expr} 后缀**` / `**{a} / {b}**` 会被切成多个
    // 文本/表达式节点，mdInline 无法跨节点配对，这里把整段合成 bold 组件。
    if (!inSvg && !rawText) {
      const head = nodes[i];
      if (head.type === 'text') {
        const open = splitBoldOpen(head.content);
        if (open) {
          let j = i + 1;
          let close: [string, string] | null = null;
          while (j < nodes.length) {
            const n = nodes[j];
            if (n.type === 'text') {
              close = splitBoldClose(n.content);
              if (close) break;
            } else if (n.type === 'tag' || n.type === 'each' || n.type === 'if') {
              close = null; // 粗体跨标签时放弃，避免误合并
              break;
            }
            j++;
          }
          if (close && j > i) {
            if (!/^\s*$/.test(open[0])) parts.push(genText({ type: 'text', content: open[0] }, inSvg, rawText));
            const kids: string[] = [];
            if (open[1]) {
              const s = genText({ type: 'text', content: open[1] }, inSvg, rawText);
              if (s && s !== '""') kids.push(s);
            }
            for (let k = i + 1; k < j; k++) kids.push(genNode(nodes[k], inSvg, rawText));
            if (close[0]) {
              const s = genText({ type: 'text', content: close[0] }, inSvg, rawText);
              if (s && s !== '""') kids.push(s);
            }
            parts.push(`__dil.h("bold", null, ${kids.join(', ')})`);
            if (!/^\s*$/.test(close[1])) parts.push(genText({ type: 'text', content: close[1] }, inSvg, rawText));
            i = j + 1;
            continue;
          }
        }
      }
    }
    const s = genNode(nodes[i], inSvg, rawText);
    if (s && s !== '""') parts.push(s);
    i++;
  }
  return parts.join(', ');
}

function genNode(node: AstNode, inSvg: boolean, rawText = false): string {
  if (node.type === 'text') return genText(node, inSvg, rawText);
  if (node.type === 'expr') return `__dil.safe(() => (${node.expr}), "")`;
  if (node.type === 'tag') return genTag(node, inSvg, rawText);
  if (node.type === 'each') return genEach(node, inSvg, rawText);
  if (node.type === 'if') return genIf(node, inSvg, rawText);
  return 'null';
}

function genText(node: TextNode, inSvg: boolean, rawText: boolean): string {
  const c = decodeEntities(node.content);
  if (/^\s*$/.test(c)) {
    if (c.includes('\n')) return '';
    return `"${esc(c)}"`;
  }
  if (inSvg || rawText || node.raw) return `"${esc(c)}"`;
  if (node.fence || hasMarkdownTable(c) || hasFencedCode(c)) return `__dil.mdBlock("${esc(c)}")`;
  if (c.includes('**') || c.includes('`')) return `__dil.mdInline("${esc(c)}")`;
  return `"${esc(c)}"`;
}

function genTag(node: TagNode, inSvg: boolean, rawText: boolean): string {
  const props = genProps(node.attrs);
  const childInSvg = inSvg || node.name === 'svg';
  const childRaw = rawText || RAW_TEXT_TAGS.has(node.name);
  const cs = genChildren(node.children, childInSvg, childRaw);
  return cs ? `__dil.h("${node.name}", ${props}, ${cs})` : `__dil.h("${node.name}", ${props})`;
}

function genProps(attrs: AttrEntry[]): string {
  if (!attrs.length) return 'null';
  const entries = attrs.map((a) => {
    if (a.kind === 'bool') return `"${a.name}": true`;
    if (a.kind === 'str') return `"${a.name}": "${esc(a.val ?? '')}"`;
    return `"${a.name}": __dil.safe(() => (${a.val}), undefined)`;
  });
  return `{${entries.join(', ')}}`;
}

function genEach(node: EachNode, inSvg: boolean, rawText: boolean): string {
  const cs = genChildren(node.children, inSvg, rawText);
  const body = cs ? `[${cs}]` : '[]';
  return `__dil.each(() => (${node.listExpr}), (${node.item}, ${node.index}) => ${body})`;
}

function genIf(node: IfNode, inSvg: boolean, rawText: boolean): string {
  if (!node.branches.length) return 'null';

  function chain(i: number): string {
    const branch = node.branches[i];
    const last = i === node.branches.length - 1;
    const cs = genChildren(branch.children, inSvg, rawText);
    const val = cs ? `[${cs}]` : '[]';
    if (branch.cond === null) return val;
    const next = last ? 'null' : chain(i + 1);
    return `(__dil.safe(() => Boolean(${branch.cond}), false) ? ${val} : ${next})`;
  }
  return chain(0);
}

// ─── 公开接口 ────────────────────────────────────────────────────

/**
 * 编译 DIL 模板为沙箱可执行的 JS 代码字符串。
 *
 * @param bodies `{@body …}` 语句列表（内容部分，不含 `{@body` 和 `}`）
 * @param source DIL 模板原始源码
 */
export function compileDilTemplate(bodies: string[], source: string): string {
  const ctx: Ctx = { src: source, pos: 0 };
  const { nodes: rawNodes } = parseInner(ctx, false);
  const nodes = rawNodes.filter((n) => !(n.type === 'text' && /^\s*$/.test(n.content)));
  const rootCode = nodes.length === 0
    ? 'null'
    : nodes.length === 1
      ? genNode(nodes[0], false, false)
      : `__dil.h(__dil.Fragment, null, ${genChildren(nodes, false, false)})`;
  const bodyCode = bodies.join('\n');
  return `DIL.render(function __dilRoot() {\n${bodyCode}\nreturn ${rootCode};\n});`;
}
