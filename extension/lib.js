/**
 * 侧边栏纯逻辑模块：会话解析、卡片集分组、目录统计、筛选与连选。
 * 不依赖 DOM 或 chrome.*，浏览器 <script type="module"> 与 Node 测试共同导入。
 */

const MAX_SNIPPET = 160;
/** 任意形如 <tag ...> / </tag> 的标签，用于把 DIL 组件标签从预览里去掉。 */
const TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?>/g;
/** 非纯文本的 DIL 图示组件标签。 */
const WIDGET_TAG_RE = /<(box|card|svg|grid|row|column|chart|mermaid)\b/i;
const UNCLASSIFIED = '未分类';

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
