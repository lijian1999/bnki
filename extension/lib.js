/**
 * 侧边栏纯逻辑模块：会话解析、卡片集分组、目录统计、筛选与连选。
 * 不依赖 DOM 或 chrome.*，浏览器 <script type="module"> 与 Node 测试共同导入。
 */

const MAX_SNIPPET = 160;
const EVAL_SNIPPET_MAX = 80;
/** 任意形如 <tag ...> / </tag> 的标签，用于把 DIL 组件标签从预览里去掉。 */
const TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?>/g;
/** 非纯文本的 DIL 图示组件标签。 */
const WIDGET_TAG_RE = /<(box|card|svg|grid|row|column|chart|mermaid)\b/i;
const UNCLASSIFIED = '未分类';
/** 纯流程控制指令：整条消息只有这些词（可带末尾标点）。 */
const COMMAND_RE =
  /^(?:开始|继续|继续吧|好|好的|好呀|嗯|嗯嗯|明白|明白了|懂了|了解|知道了|收到|下一题|下一个|下一步|进入下一步|开始吧|行|可以|没问题|ok|okay|yes|go|start|next|continue)[。！!~～.,，\s]*$/i;
/** AI 消息末尾出现这些词，说明它在向用户提问。 */
const QUESTION_MARKERS = ['思考题', '基础诊断', '理解检查', '小练习', '下一道题', '再确认一下'];
/** 顶层 DIL 块标签（只认精确标签名，避免把 list-item 当成 list）。 */
const DIL_TAG_RE =
  /<\/?(box|card|svg|grid|row|column|table|list|blockquote|chart|mermaid)(?=[\s/>])[^>]*?(\/?)>/gi;

function toNumber(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 秒级时间戳格式化为 HH:MM（本地时区），无效时返回空字符串。 */
function formatTime(seconds) {
  if (seconds === null) return '';
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 去掉 DIL 标签并折叠多余空白，截断到 160 字。 */
function makeSnippet(text) {
  const cleaned = String(text).replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, MAX_SNIPPET);
}

/** 取消息正文：支持 content.parts 数组与直接字符串两种形态。 */
function messageText(message) {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return null;
  if (content.content_type && content.content_type !== 'text') return null;
  const parts = Array.isArray(content.parts) ? content.parts : [];
  return parts.filter((part) => typeof part === 'string').join('\n');
}

/** 从 mapping 里沿 parent 回溯出主线节点（正序）；无效 current_node 时按 create_time 排序。 */
function mappingMainline(mapping, currentNode) {
  if (!mapping || typeof mapping !== 'object') return [];
  const nodes = [];
  const seen = new Set();
  let cursor = currentNode && mapping[currentNode] ? mapping[currentNode] : null;
  if (!cursor) {
    const all = Object.values(mapping).filter((node) => node && node.message);
    all.sort((a, b) => (toNumber(a.message.create_time) ?? 0) - (toNumber(b.message.create_time) ?? 0));
    return all;
  }
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    nodes.push(cursor);
    const parentId = cursor.parent;
    cursor = parentId && mapping[parentId] ? mapping[parentId] : null;
  }
  nodes.reverse();
  return nodes;
}

/** 单条消息转成侧边栏条目；不符合条件时返回 null。 */
function toEntry(message) {
  if (!message || typeof message !== 'object') return null;
  const metadata = message.metadata && typeof message.metadata === 'object' ? message.metadata : {};
  if (metadata.is_visually_hidden_from_conversation === true) return null;
  const role = message.author?.role ?? message.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const text = messageText(message);
  if (typeof text !== 'string' || !text.trim()) return null;
  const createTime = toNumber(message.create_time);
  return {
    id: String(message.id ?? ''),
    index: 0,
    role,
    createTime,
    timeLabel: formatTime(createTime),
    text,
    snippet: makeSnippet(text),
    hasWidget: role === 'assistant' && WIDGET_TAG_RE.test(text),
    hasCode: text.includes('```'),
  };
}

/**
 * 提取 ChatGPT 会话主线消息。
 * 支持 conversation.mapping（current_node 回溯）与 conversation.messages。
 */
export function extractConversationMessages(conversation) {
  if (!conversation || typeof conversation !== 'object') return [];
  const nodes = mappingMainline(conversation.mapping, conversation.current_node);
  let raw = nodes.map((node) => node.message).filter(Boolean);
  if (raw.length === 0 && Array.isArray(conversation.messages)) raw = conversation.messages;
  const out = [];
  for (const message of raw) {
    const entry = toEntry(message);
    if (!entry) continue;
    entry.index = out.length + 1;
    out.push(entry);
  }
  return out;
}

/**
 * 按分类分组卡片集（无分类归入「未分类」），支持标题或分类名大小写不敏感模糊搜索。
 */
export function groupDecksByFolder(decks, folders, query) {
  const deckList = Array.isArray(decks) ? decks : [];
  const folderList = Array.isArray(folders) ? folders : [];
  const nameById = new Map();
  const nameOrder = new Map();
  folderList.forEach((folder, i) => {
    if (!folder) return;
    const name = folder.name ?? UNCLASSIFIED;
    nameById.set(folder.id, name);
    if (!nameOrder.has(name)) nameOrder.set(name, i);
  });
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const groups = new Map();
  for (const deck of deckList) {
    if (!deck) continue;
    const folderName = deck.folderId && nameById.has(deck.folderId) ? nameById.get(deck.folderId) : UNCLASSIFIED;
    if (q) {
      const title = String(deck.title ?? '').toLowerCase();
      if (!title.includes(q) && !folderName.toLowerCase().includes(q)) continue;
    }
    if (!groups.has(folderName)) groups.set(folderName, []);
    groups.get(folderName).push(deck);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    if (a === UNCLASSIFIED) return 1;
    if (b === UNCLASSIFIED) return -1;
    return (nameOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (nameOrder.get(b) ?? Number.MAX_SAFE_INTEGER);
  });
  return keys.map((folderName) => ({ folderName, decks: groups.get(folderName) }));
}

/**
 * 从扁平 items 里提取目录（kind === 'section'），并统计每个目录块内的卡片总数
 * （含子目录），遇到下一个 level <= 当前目录 level 的目录时结束。
 */
export function buildSectionList(items) {
  if (!Array.isArray(items)) return [];
  const sections = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.kind !== 'section') continue;
    const level = Number(item.level) || 1;
    let count = 0;
    for (let j = i + 1; j < items.length; j++) {
      const next = items[j];
      if (!next) continue;
      if (next.kind === 'section') {
        if ((Number(next.level) || 1) <= level) break;
        continue;
      }
      if (next.kind === 'card') count++;
    }
    sections.push({ id: item.id, level, title: item.title ?? '', count });
  }
  return sections;
}

/** 过滤消息列表：隐藏已保存 + 按正文/预览模糊搜索。 */
export function filterMessages(messages, { savedIds, query, hideSaved } = {}) {
  const saved = savedIds instanceof Set ? savedIds : new Set(savedIds || []);
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  return (Array.isArray(messages) ? messages : []).filter((m) => {
    if (!m) return false;
    if (hideSaved && saved.has(m.id)) return false;
    if (q && !String(m.text ?? '').toLowerCase().includes(q) && !String(m.snippet ?? '').toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
}

/** 把 idA 与 idB（含两端、顺序不限）之间的所有消息加入选中集合，返回新 Set。 */
export function selectRangeBetween(messages, idA, idB, currentSelectedIds) {
  const next = new Set(currentSelectedIds || []);
  const list = Array.isArray(messages) ? messages : [];
  const idxA = list.findIndex((m) => m && m.id === idA);
  const idxB = list.findIndex((m) => m && m.id === idB);
  if (idxA < 0 || idxB < 0) return next;
  const [start, end] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
  for (let i = start; i <= end; i++) {
    if (list[i]) next.add(list[i].id);
  }
  return next;
}

/** 从链接中提取 `bnki_msg` 跳转参数；不存在、空白或非法链接时返回 null。 */
export function extractJumpMessageId(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    return null;
  }
  const value = url.searchParams.get('bnki_msg');
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** 移除链接中的 `bnki_msg` 参数并保留其他参数与 hash；非法链接原样返回。 */
export function stripJumpMessageParam(rawUrl) {
  if (typeof rawUrl !== 'string') return rawUrl;
  let url;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    return rawUrl;
  }
  if (!url.searchParams.has('bnki_msg')) return rawUrl;
  url.searchParams.delete('bnki_msg');
  return url.toString();
}

/** 底部计数汇总。 */
export function computeSelectionSummary(messages, selectedIds, savedIds) {
  const list = Array.isArray(messages) ? messages : [];
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const saved = savedIds instanceof Set ? savedIds : new Set(savedIds || []);
  let selectedCount = 0;
  let aiCount = 0;
  let userCount = 0;
  let newCount = 0;
  let existingCount = 0;
  let unsavedTotal = 0;
  for (const m of list) {
    if (!m) continue;
    if (!saved.has(m.id)) unsavedTotal++;
    if (!selected.has(m.id)) continue;
    selectedCount++;
    if (m.role === 'assistant') aiCount++;
    else if (m.role === 'user') userCount++;
    if (saved.has(m.id)) existingCount++;
    else newCount++;
  }
  return { total: list.length, selectedCount, aiCount, userCount, newCount, existingCount, unsavedTotal };
}

/** 去空白后为空，或整条是流程词（大小写不敏感）。 */
export function isCommandMessage(text) {
  const value = String(text ?? '').trim();
  if (!value) return true;
  return COMMAND_RE.test(value);
}

/** 解析围栏代码块起始标记。 */
function fenceMarkOf(line) {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  return match ? { char: match[1][0], len: match[1].length } : null;
}

/** 按行扫描 DIL 标签，维护顶层未闭合标签栈。 */
function updateDilStack(line, stack) {
  for (const match of line.matchAll(DIL_TAG_RE)) {
    const tag = match[1].toLowerCase();
    if (match[0].startsWith('</')) {
      const index = stack.lastIndexOf(tag);
      if (index >= 0) stack.splice(index, 1);
    } else if (match[2] !== '/') {
      stack.push(tag);
    }
  }
}

/**
 * 找 AI 回答开头评价段之后的第一个标题行。
 * 返回评价段最后一行（0-based，含）；找不到可切分的标题返回 null。
 */
export function findRuleEvalEndLine(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const stack = [];
  let fence = null;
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
function makeEvalSnippet(text, evalEndLine) {
  if (evalEndLine == null || evalEndLine < 0) return undefined;
  const lines = String(text ?? '').split(/\r?\n/);
  const snippet = lines
    .slice(0, evalEndLine + 1)
    .join('\n')
    .replace(/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?\/?>/g, ' ')
    .replace(/[*`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EVAL_SNIPPET_MAX);
  return snippet || undefined;
}

/** AI 正文末尾 500 字是否带提问信号。 */
function hasTrailingQuestion(text) {
  const tail = String(text ?? '').replace(/\r\n?/g, '\n').slice(-500);
  return /[？?]/.test(tail) || QUESTION_MARKERS.some((marker) => tail.includes(marker));
}

/** 规则切分：首条用户消息成卡、流程词跳过、回答合入上一张卡、评价段剥离。 */
export function planMessagesByRules(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const items = [];
  let seenUser = false;
  let lastAssistant = null;
  let lastUserAction = null;
  for (const message of list) {
    if (!message) continue;
    if (message.role === 'user') {
      let item;
      if (!seenUser) {
        seenUser = true;
        item = { messageId: message.id, role: 'user', action: 'card', reason: 'opening' };
      } else if (isCommandMessage(message.text)) {
        item = { messageId: message.id, role: 'user', action: 'skip', reason: 'command' };
      } else if (
        !lastAssistant ||
        !hasTrailingQuestion(lastAssistant.text) ||
        (String(message.text ?? '').trim().length >= 120 && /[？?]/.test(String(message.text ?? '')))
      ) {
        item = { messageId: message.id, role: 'user', action: 'card', reason: 'question' };
      } else {
        item = {
          messageId: message.id,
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
    if (message.role === 'assistant') {
      const evalEndLine = lastUserAction === 'merge_to_prev' ? findRuleEvalEndLine(message.text) : null;
      const evalSnippet = makeEvalSnippet(message.text, evalEndLine);
      const item = {
        messageId: message.id,
        role: 'assistant',
        action: 'card',
        reason: 'assistant',
        evalEndLine,
      };
      if (evalSnippet) item.evalSnippet = evalSnippet;
      items.push(item);
      lastAssistant = message;
      lastUserAction = null;
    }
  }
  return items;
}

const PLAN_ACTIONS = new Set(['merge_to_prev', 'card', 'skip']);

/** 取用户覆盖项，兼容 Map 与普通对象。 */
function overrideOf(overrides, messageId) {
  if (!overrides) return undefined;
  if (overrides instanceof Map) return overrides.get(messageId);
  if (typeof overrides === 'object') return overrides[messageId];
  return undefined;
}

/** 找某条消息之前最近的 assistant 下标；没有则返回 -1。 */
function nearestPrevAssistantIndex(messages, index) {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === 'assistant') return i;
  }
  return -1;
}

/**
 * 把规则 / LLM 基准计划与用户手动覆盖合并成新的规范化计划。
 * 不修改任何入参。
 */
export function resolveMessagePlan(messages, basePlan, overrides) {
  const list = Array.isArray(messages) ? messages : [];
  const baseById = new Map();
  for (const item of Array.isArray(basePlan) ? basePlan : []) {
    if (item && item.messageId) baseById.set(item.messageId, item);
  }

  const userById = new Map();
  const userByIndex = new Map();
  for (let index = 0; index < list.length; index++) {
    const message = list[index];
    if (!message || message.role !== 'user') continue;
    const base = baseById.get(message.id);
    const override = overrideOf(overrides, message.id);
    let action = base && PLAN_ACTIONS.has(base.action) ? base.action : 'card';
    if (override && PLAN_ACTIONS.has(override.action)) action = override.action;
    let targetAssistantId = null;
    if (action === 'merge_to_prev') {
      if (override && override.action === 'merge_to_prev') {
        const prevIndex = nearestPrevAssistantIndex(list, index);
        targetAssistantId = prevIndex >= 0 ? list[prevIndex].id : null;
      } else if (base && base.action === 'merge_to_prev' && base.targetAssistantId) {
        targetAssistantId = base.targetAssistantId;
      } else {
        const prevIndex = nearestPrevAssistantIndex(list, index);
        targetAssistantId = prevIndex >= 0 ? list[prevIndex].id : null;
      }
      // 前面没有任何 AI 消息时无法合入，退回独立成卡。
      if (!targetAssistantId) action = 'card';
    }
    let reason;
    if (action === 'merge_to_prev') reason = 'answer';
    else if (action === 'skip') reason = 'command';
    else if (base && base.action === 'card' && (base.reason === 'opening' || base.reason === 'question')) reason = base.reason;
    else reason = 'question';
    const item = { messageId: message.id, role: 'user', action, reason };
    if (action === 'merge_to_prev') item.targetAssistantId = targetAssistantId;
    userById.set(message.id, item);
    userByIndex.set(index, item);
  }

  const result = [];
  for (let index = 0; index < list.length; index++) {
    const message = list[index];
    if (!message) continue;
    if (message.role === 'user') {
      result.push(userById.get(message.id));
      continue;
    }
    if (message.role === 'assistant') {
      const base = baseById.get(message.id);
      const override = overrideOf(overrides, message.id);
      const disabled = !!(override && override.disableEvalSplit === true);
      const prevIndex = nearestPrevAssistantIndex(list, index);
      let hasMergeUser = false;
      let hasManualMergeUser = false;
      if (prevIndex >= 0) {
        const prevAssistantId = list[prevIndex].id;
        for (let i = prevIndex + 1; i < index; i++) {
          const candidate = userByIndex.get(i);
          if (candidate && candidate.action === 'merge_to_prev' && candidate.targetAssistantId === prevAssistantId) {
            hasMergeUser = true;
            const candidateOverride = overrideOf(overrides, list[i].id);
            if (candidateOverride && candidateOverride.action === 'merge_to_prev') hasManualMergeUser = true;
          }
        }
      }
      let evalEndLine = null;
      let evalSnippet;
      if (hasMergeUser && !disabled) {
        const baseEval = base ? base.evalEndLine : null;
        if (typeof baseEval === 'number') evalEndLine = baseEval;
        else if (!base || hasManualMergeUser) evalEndLine = findRuleEvalEndLine(message.text);
        if (evalEndLine != null) {
          const snippet = (base && base.evalSnippet) || makeEvalSnippet(message.text, evalEndLine);
          if (snippet) evalSnippet = snippet;
        }
      }
      const item = {
        messageId: message.id,
        role: 'assistant',
        action: 'card',
        reason: 'assistant',
        evalEndLine,
      };
      if (disabled) item.evalSnippet = '';
      else if (evalSnippet) item.evalSnippet = evalSnippet;
      result.push(item);
      continue;
    }
    const base = baseById.get(message.id);
    result.push({
      messageId: message.id,
      role: message.role,
      action: base && PLAN_ACTIONS.has(base.action) ? base.action : 'card',
      reason: (base && base.reason) || 'assistant',
    });
  }
  return result;
}

/** 在基础计数上补充问答合卡相关统计。 */
export function computeQaMergeSummary(messages, selectedIds, savedIds, resolvedPlan, qaMerge) {
  const summary = computeSelectionSummary(messages, selectedIds, savedIds);
  const list = Array.isArray(messages) ? messages : [];
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const saved = savedIds instanceof Set ? savedIds : new Set(savedIds || []);
  const planById = new Map();
  for (const item of Array.isArray(resolvedPlan) ? resolvedPlan : []) {
    if (item && item.messageId) planById.set(item.messageId, item);
  }
  const messageIds = new Set(list.filter(Boolean).map((message) => message.id));
  const actionOf = (messageId) => {
    const item = planById.get(messageId);
    return item ? item.action : 'card';
  };

  let unsavedSelectableTotal = summary.unsavedTotal;
  let mergedUserSelectedCount = 0;
  let estimatedCards = summary.selectedCount;
  if (qaMerge) {
    unsavedSelectableTotal = 0;
    const mergeTargets = new Set();
    let cardSelectedCount = 0;
    for (const message of list) {
      if (!message) continue;
      const action = actionOf(message.id);
      if (!saved.has(message.id) && action !== 'skip') unsavedSelectableTotal++;
      if (!selected.has(message.id)) continue;
      if (action === 'card') cardSelectedCount++;
      if (message.role === 'user' && action === 'merge_to_prev') {
        mergedUserSelectedCount++;
        const target = planById.get(message.id)?.targetAssistantId;
        if (target && !selected.has(target) && messageIds.has(target)) mergeTargets.add(target);
      }
    }
    estimatedCards = cardSelectedCount + mergeTargets.size;
  }
  return { ...summary, unsavedSelectableTotal, mergedUserSelectedCount, estimatedCards };
}
