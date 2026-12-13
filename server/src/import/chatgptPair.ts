// ChatGPT 问答合卡：规则切分、本地 LLM 校对、评价段剥离与双段无损渲染。
import type {
  ChatgptAnalyzeResult,
  ChatgptMessageAction,
  ChatgptMessageReason,
  ChatgptPlanItem,
} from '@bnki/shared';
import {
  buildImagePool,
  renderAnswerMarkdownWithImages,
  renderUserMessageMarkdown,
  type CapturedImage,
  type CardReport,
  type ChatgptMessage,
  type RenderWithImagesOptions,
} from './chatgpt';

/** 纯流程控制指令：整条消息只有这些词（可带末尾标点）。 */
const COMMAND_RE =
  /^(?:开始|继续|继续吧|好|好的|好呀|嗯|嗯嗯|明白|明白了|懂了|了解|知道了|收到|下一题|下一个|下一步|进入下一步|开始吧|行|可以|没问题|ok|okay|yes|go|start|next|continue)[。！!~～.,，\s]*$/i;

/** AI 消息末尾出现这些词，说明它在向用户提问。 */
const QUESTION_MARKERS = ['思考题', '基础诊断', '理解检查', '小练习', '下一道题', '再确认一下'];

/** 顶层 DIL 块标签（只认精确标签名，避免把 list-item 当成 list）。 */
const DIL_TAG_RE =
  /<\/?(box|card|svg|grid|row|column|table|list|blockquote|chart|mermaid)(?=[\s/>])[^>]*?(\/?)>/gi;

const LLM_TIMEOUT_MS = 30_000;

interface FenceMark {
  char: string;
  len: number;
}

function fenceMarkOf(line: string): FenceMark | null {
  const m = /^\s*(`{3,}|~{3,})/.exec(line);
  return m ? { char: m[1][0], len: m[1].length } : null;
}

/** 按行扫描 DIL 标签，维护顶层未闭合标签栈。 */
function updateDilStack(line: string, stack: string[]): void {
  for (const m of line.matchAll(DIL_TAG_RE)) {
    const tag = m[1].toLowerCase();
    if (m[0].startsWith('</')) {
      const idx = stack.lastIndexOf(tag);
      if (idx >= 0) stack.splice(idx, 1);
    } else if (m[2] !== '/') {
      stack.push(tag);
    }
  }
}

/** 去空白后为空，或整条是流程词（大小写不敏感）。 */
export function isCommandUserMessage(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return COMMAND_RE.test(t);
}

/** 取正文末尾判断是否带提问信号。 */
export function hasTrailingQuestion(text: string): boolean {
  const tail = text.replace(/\r\n?/g, '\n').slice(-500);
  return /[？?]/.test(tail) || QUESTION_MARKERS.some((k) => tail.includes(k));
}

/**
 * 找 AI 回答开头评价段之后的第一个标题行。
 * 返回评价段最后一行（0-based，含）；找不到可切分的标题返回 null。
 */
export function findRuleEvalEndLine(text: string): number | null {
  const lines = text.split(/\r?\n/);
  const stack: string[] = [];
  let fence: FenceMark | null = null;
  let headingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mark = fenceMarkOf(line);
    if (fence) {
      // 只有同字符、长度不短于开围栏且后面没有信息的行才算闭合。
      if (mark && mark.char === fence.char && mark.len >= fence.len && line.trim().slice(mark.len) === '') {
        fence = null;
      }
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (stack.length === 0 && /^#{1,3}\s+\S/.test(line)) {
      headingIdx = i;
      break;
    }
    updateDilStack(line, stack);
  }
  if (headingIdx <= 0) return null;
  if (!lines.slice(0, headingIdx).join('\n').trim()) return null;
  if (!lines.slice(headingIdx).join('\n').trim()) return null;
  return headingIdx - 1;
}

/** 评价段前 80 字预览：去掉 DIL 标签与常见 Markdown 符号，折叠空白。 */
export function makeEvalSnippet(text: string, evalEndLine: number | null | undefined): string | undefined {
  if (evalEndLine == null || evalEndLine < 0) return undefined;
  const lines = text.split(/\r?\n/);
  const snippet = lines
    .slice(0, evalEndLine + 1)
    .join('\n')
    .replace(/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?\/?>/g, ' ')
    .replace(/[*`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return snippet || undefined;
}

/** 规则切分：首条用户消息成卡、流程词跳过、回答合入上一张卡、评价段剥离。 */
export function analyzeConversationByRules(messages: ChatgptMessage[]): ChatgptPlanItem[] {
  const items: ChatgptPlanItem[] = [];
  let seenUser = false;
  let lastAssistant: ChatgptMessage | null = null;
  let lastUserAction: ChatgptMessageAction | null = null;

  for (const msg of messages) {
    if (msg.role === 'user') {
      let item: ChatgptPlanItem;
      if (!seenUser) {
        seenUser = true;
        item = { messageId: msg.id, role: 'user', action: 'card', reason: 'opening' };
      } else if (isCommandUserMessage(msg.text)) {
        item = { messageId: msg.id, role: 'user', action: 'skip', reason: 'command' };
      } else if (
        !lastAssistant ||
        !hasTrailingQuestion(lastAssistant.text) ||
        (msg.text.trim().length >= 120 && /[？?]/.test(msg.text))
      ) {
        item = { messageId: msg.id, role: 'user', action: 'card', reason: 'question' };
      } else {
        item = {
          messageId: msg.id,
          role: 'user',
          action: 'merge_to_prev',
          reason: 'answer',
          targetAssistantId: lastAssistant.id,
        };
      }
      items.push(item);
      lastUserAction = item.action;
      continue;
    }

    if (msg.role === 'assistant') {
      const evalEndLine = lastUserAction === 'merge_to_prev' ? findRuleEvalEndLine(msg.text) : null;
      const evalSnippet = makeEvalSnippet(msg.text, evalEndLine);
      items.push({
        messageId: msg.id,
        role: 'assistant',
        action: 'card',
        reason: 'assistant',
        evalEndLine,
        ...(evalSnippet ? { evalSnippet } : {}),
      });
      lastAssistant = msg;
      lastUserAction = null;
    }
  }
  return items;
}

/** 校验外部传入的切分行号是否安全；不合法返回 null。 */
export function sanitizeEvalEndLine(text: string, candidate: number | null | undefined): number | null {
  if (candidate == null || !Number.isInteger(candidate)) return null;
  const lines = text.split(/\r?\n/);
  if (candidate < 0 || candidate >= lines.length - 1) return null;
  if (!lines.slice(0, candidate + 1).join('\n').trim()) return null;
  if (!lines.slice(candidate + 1).join('\n').trim()) return null;

  const stack: string[] = [];
  let fence: FenceMark | null = null;
  for (let i = 0; i <= candidate; i++) {
    const line = lines[i];
    const mark = fenceMarkOf(line);
    if (fence) {
      if (mark && mark.char === fence.char && mark.len >= fence.len && line.trim().slice(mark.len) === '') {
        fence = null;
      }
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    updateDilStack(line, stack);
  }
  if (fence !== null || stack.length > 0) return null;
  return candidate;
}

/** 把正文按行摘要后发给 LLM：折叠多行 DIL 图示块并省略超长正文中部，严格保留原文 0-based 行号。 */
function buildLlmPrompt(messages: ChatgptMessage[]): string {
  const parts: string[] = [
    '以下是 ChatGPT 学习模式对话的全部主线消息（时间正序）。',
    '每条消息的正文按原文件行号标注：L0 是第 0 行；返回 evalEndLine 时必须使用这些行号。',
    '',
  ];
  messages.forEach((msg, idx) => {
    parts.push(`[${idx}] role=${msg.role} messageId=${msg.id}`);
    const lines = msg.text.split(/\r?\n/);
    if (msg.role === 'user') {
      const head = lines.slice(0, 6);
      head.forEach((line, li) => {
        const clipped = line.length > 160 ? `${line.slice(0, 160)}…` : line;
        parts.push(`L${li}: ${clipped}`);
      });
      if (lines.length > 6) {
        parts.push(`...(共 ${lines.length} 行 / ${msg.text.trim().length} 字)...`);
        const lastIdx = lines.length - 1;
        parts.push(`L${lastIdx}: ${lines[lastIdx].slice(0, 160)}`);
      }
      parts.push('');
      return;
    }

    // assistant：先折叠多行 DIL 块，再保留开头 26 条与末尾 6 条非空摘要行（评价总在开头，提问总在末尾）。
    const entries: string[] = [];
    const stack: string[] = [];
    let fence: FenceMark | null = null;
    let dilStart = -1;
    let dilRootTag = '';
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const mark = fenceMarkOf(line);
      if (fence) {
        if (mark && mark.char === fence.char && mark.len >= fence.len && line.trim().slice(mark.len) === '') {
          fence = null;
        }
        const clipped = line.length > 120 ? `${line.slice(0, 120)}…` : line;
        entries.push(`L${li}: ${clipped}`);
        continue;
      }
      if (stack.length === 0 && mark) {
        fence = mark;
        entries.push(`L${li}: ${line.slice(0, 120)}`);
        continue;
      }
      const prevDepth = stack.length;
      updateDilStack(line, stack);
      if (prevDepth === 0 && stack.length > 0) {
        dilStart = li;
        dilRootTag = stack[0];
        continue;
      }
      if (prevDepth > 0 && stack.length === 0) {
        entries.push(`L${dilStart}-L${li}: <${dilRootTag}> [图示块已省略]`);
        dilStart = -1;
        dilRootTag = '';
        continue;
      }
      if (stack.length > 0) continue;
      const clipped = line.length > 160 ? `${line.slice(0, 160)}…` : line;
      entries.push(`L${li}: ${clipped}`);
    }
    if (dilStart >= 0) {
      entries.push(`L${dilStart}-L${lines.length - 1}: <${dilRootTag}> [图示块已省略]`);
    }

    if (entries.length <= 34) {
      parts.push(...entries);
    } else {
      parts.push(...entries.slice(0, 26));
      parts.push(`...(中间省略 ${entries.length - 32} 行)...`);
      parts.push(...entries.slice(-6));
    }
    parts.push('');
  });
  return parts.join('\n');
}

const LLM_SYSTEM_PROMPT = [
  '你是 bnki 学习卡片的切分助手。只输出一个 JSON 对象，不要输出解释、代码块或改写原文。',
  '逐条判断每条消息的归属，规则：',
  '1. 首条用户消息：reason=opening，action=card。',
  '2. 纯流程控制指令（如“开始”“继续”“懂了”“OK”）：reason=command，action=skip。',
  '3. 用户没有回答上一轮 AI 提问，而是提出新话题或贴新材料追问：reason=question，action=card；紧跟其后的 AI 消息 evalEndLine 必须为 null。',
  '4. 用户在回答上一轮 AI 的思考题/诊断题（包括答“不清楚”或答错）：reason=answer，action=merge_to_prev。',
  '5. 紧跟 answer 的 AI 回复，若开头是对用户回答的评价/纠偏/答案解析，之后转入新知识点或下一题，evalEndLine 填评价解析结束的 0-based 行号（含该行）；若没有评价或整条不可分，填 null。',
  '6. 其他 AI 消息：reason=assistant，action=card，evalEndLine=null。',
  '输出格式：{"items":[{"messageId":"...","action":"card|merge_to_prev|skip","reason":"opening|answer|question|command|assistant","evalEndLine":number|null}]}',
  '每条消息都必须有一项，顺序与输入一致；不要遗漏、不要新增。',
].join('\n');

/** 兼容模型用 ```json ... ``` 包裹、或前后带解释文字的情况。 */
function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1] : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('不是合法 JSON');
  }
}

/** 把 LLM 返回条目与规则条目合并，并做严格校验。 */
function mergeLlmItems(
  messages: ChatgptMessage[],
  ruleItems: ChatgptPlanItem[],
  rawItems: unknown,
): ChatgptPlanItem[] {
  const rawById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(rawItems)) {
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.messageId === 'string') rawById.set(r.messageId, r);
    }
  }

  const out: ChatgptPlanItem[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const rule = ruleItems[i];
    const raw = rawById.get(msg.id);
    if (!raw) {
      out.push(rule);
      continue;
    }

    if (msg.role === 'assistant') {
      const prev = out[i - 1];
      const prevIsAnswer = prev?.role === 'user' && prev.action === 'merge_to_prev';
      let evalEndLine: number | null = null;
      if (prevIsAnswer) {
        if (raw.evalEndLine === null) {
          evalEndLine = null;
        } else if (typeof raw.evalEndLine === 'number') {
          evalEndLine =
            sanitizeEvalEndLine(msg.text, raw.evalEndLine) ?? sanitizeEvalEndLine(msg.text, rule.evalEndLine ?? null);
        } else {
          // 字段缺失或类型不合法：回退到规则值。
          evalEndLine = sanitizeEvalEndLine(msg.text, rule.evalEndLine ?? null);
        }
      }
      const evalSnippet = makeEvalSnippet(msg.text, evalEndLine);
      out.push({
        messageId: msg.id,
        role: 'assistant',
        action: 'card',
        reason: 'assistant',
        evalEndLine,
        ...(evalSnippet ? { evalSnippet } : {}),
      });
      continue;
    }

    const action = raw.action;
    if (action !== 'card' && action !== 'merge_to_prev' && action !== 'skip') {
      out.push(rule);
      continue;
    }

    if (action === 'skip') {
      out.push({ messageId: msg.id, role: 'user', action: 'skip', reason: 'command' });
      continue;
    }

    if (action === 'merge_to_prev') {
      let targetAssistantId: string | null = null;
      for (let j = out.length - 1; j >= 0; j--) {
        if (out[j].role === 'assistant') {
          targetAssistantId = out[j].messageId;
          break;
        }
      }
      if (!targetAssistantId) {
        // 前面没有 AI 可归属：降级成独立卡片。
        out.push({ messageId: msg.id, role: 'user', action: 'card', reason: 'question' });
        continue;
      }
      out.push({
        messageId: msg.id,
        role: 'user',
        action: 'merge_to_prev',
        reason: 'answer',
        targetAssistantId,
      });
      continue;
    }

    const rawReason = raw.reason;
    const reason: ChatgptMessageReason =
      rawReason === 'opening' || rawReason === 'question'
        ? rawReason
        : rule.reason === 'opening' || rule.reason === 'question'
          ? rule.reason
          : 'question';
    out.push({ messageId: msg.id, role: 'user', action: 'card', reason });
  }
  return out;
}

/** 规则切分后，可选调用本地 OpenAI 兼容接口做结构化校对；任何异常都静默降级。 */
export async function analyzeConversationWithLlm(
  messages: ChatgptMessage[],
  cfg: { llmEnabled: boolean; llmBaseUrl: string; llmModel: string; llmApiKey: string },
): Promise<ChatgptAnalyzeResult> {
  const ruleItems = analyzeConversationByRules(messages);
  if (
    messages.length === 0 ||
    !cfg.llmEnabled ||
    !cfg.llmBaseUrl.trim() ||
    !cfg.llmModel.trim()
  ) {
    return { source: 'rule', items: ruleItems };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.llmApiKey.trim()) headers.Authorization = `Bearer ${cfg.llmApiKey.trim()}`;
    const res = await fetch(`${cfg.llmBaseUrl.trim().replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.llmModel.trim(),
        messages: [
          { role: 'system', content: LLM_SYSTEM_PROMPT },
          { role: 'user', content: buildLlmPrompt(messages) },
        ],
        max_tokens: 4096,
        temperature: 0,
        reasoning_effort: 'off',
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`接口返回 HTTP ${res.status}`);

    let data: { choices?: { message?: { content?: unknown } }[] };
    try {
      data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    } catch {
      throw new Error('接口返回的不是合法 JSON');
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('接口返回内容为空');
    const parsed = parseJsonContent(content) as { items?: unknown };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
      throw new Error('返回结构缺少 items 数组');
    }
    return { source: 'llm', items: mergeLlmItems(messages, ruleItems, parsed.items) };
  } catch (err) {
    let warning: string;
    if (controller.signal.aborted) warning = 'LLM 请求超时';
    else if (err instanceof Error && err.message) warning = `LLM 校对失败：${err.message}`;
    else warning = 'LLM 校对失败';
    return { source: 'rule', warning, items: ruleItems };
  } finally {
    clearTimeout(timer);
  }
}

/** 用户回答块：每条回答转成引用块，首行标注“我的回答”。 */
export function formatUserAnswerQuote(texts: string[]): string {
  const blocks: string[] = [];
  for (const text of texts) {
    const md = renderUserMessageMarkdown(text);
    if (!md) continue;
    const lines = md.split('\n');
    const quoted = [
      `> **我的回答**：${lines[0]}`,
      ...lines.slice(1).map((line) => (line ? `> ${line}` : '>')),
    ];
    blocks.push(quoted.join('\n'));
  }
  return blocks.join('\n\n');
}

/** 背面 = 用户回答引用块 + 评价段（都为空时返回空串）。 */
export function formatMergedBack(userTexts: string[], evalMarkdown?: string): string {
  const quote = formatUserAnswerQuote(userTexts).trim();
  const evalText = (evalMarkdown ?? '').trim();
  if (quote && evalText) return `${quote}\n\n${evalText}`;
  return quote || evalText;
}

/** 按校验后的切分行把 AI 正文拆成评价段与剩余正文。 */
export function splitAssistantText(
  text: string,
  evalEndLine: number | null | undefined,
): { evalText: string; mainText: string } {
  const valid = sanitizeEvalEndLine(text, evalEndLine);
  if (valid === null) return { evalText: '', mainText: text };
  const lines = text.split(/\r?\n/);
  return {
    evalText: lines.slice(0, valid + 1).join('\n'),
    mainText: lines.slice(valid + 1).join('\n'),
  };
}

function mergeReports(a: CardReport, b: CardReport): CardReport {
  return {
    visualNodes: a.visualNodes + b.visualNodes,
    componentImages: a.componentImages + b.componentImages,
    placeholderCovers: a.placeholderCovers + b.placeholderCovers,
    fallback: a.fallback + b.fallback,
    leftoverTags: [...new Set([...a.leftoverTags, ...b.leftoverTags])],
    leftoverLatex: a.leftoverLatex + b.leftoverLatex,
    brokenTables: a.brokenTables + b.brokenTables,
    missingText: [...new Set([...a.missingText, ...b.missingText])],
  };
}

/** 在同一个共享截图池下依次渲染评价段与正文段，合并统计。 */
export function renderSplitAssistantMarkdown(
  text: string,
  evalEndLine: number | null | undefined,
  images: CapturedImage[],
  opts: RenderWithImagesOptions,
): {
  evalMarkdown: string;
  mainMarkdown: string;
  media: number;
  fallback: number;
  report: CardReport;
} {
  const pool = buildImagePool(images);
  const { evalText, mainText } = splitAssistantText(text, evalEndLine);
  if (!evalText) {
    const rendered = renderAnswerMarkdownWithImages(text, [], { ...opts, imagePool: pool });
    return {
      evalMarkdown: '',
      mainMarkdown: rendered.markdown,
      media: rendered.media,
      fallback: rendered.fallback,
      report: rendered.report,
    };
  }

  const evalRendered = renderAnswerMarkdownWithImages(evalText, [], { ...opts, imagePool: pool });
  const mainRendered = renderAnswerMarkdownWithImages(mainText, [], { ...opts, imagePool: pool });
  return {
    evalMarkdown: evalRendered.markdown,
    mainMarkdown: mainRendered.markdown,
    media: evalRendered.media + mainRendered.media,
    fallback: evalRendered.fallback + mainRendered.fallback,
    report: mergeReports(evalRendered.report, mainRendered.report),
  };
}
