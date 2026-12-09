// 导入接口：文本 / Markdown 导入卡片。
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Ctx } from '../app';
import { newId, notFound, badRequest } from '../util';
import { parseImportText } from '@bnki/shared/importText';
import {
  frontHash,
  renderAnswerMarkdownWithImages,
  renderUserMessageMarkdown,
  selectAssistantMessages,
  selectConversationMessages,
  widgetHash,
  type CardReport,
  type CapturedImage,
} from '../import/chatgpt';
import type { DilWidgetPayload } from '@bnki/shared';
import { cleanSourceUrl } from '@bnki/shared';

interface ImportRow { section: string | null; front: string; back: string }
interface MdStep { type: 'section' | 'card'; level?: number; title?: string; front?: string }
type CardMeta = { cardId: string; frontHash: string };
interface ChatgptConvMeta {
  cards: Record<string, string | CardMeta>;
  lastSectionId?: string | null;
  lastSyncedAt?: number | null;
}

export default async function register(app: FastifyInstance, ctx: Ctx): Promise<void> {

  app.post('/api/import/text', async (req) => {
    const body = req.body as { deckId?: string; text?: string; format?: string; firstColumnIsSection?: boolean };
    const { deckId, text = '', format = 'tsv', firstColumnIsSection = false } = body;
    if (!deckId) throw badRequest('deckId 必填');
    assertDeckExists(ctx, deckId);
    if (format !== 'tsv' && format !== 'csv') throw badRequest('format 必须是 tsv 或 csv');
    const rows = parseImportText(text, format, firstColumnIsSection);
    if (rows.length === 0) throw badRequest('没有解析出卡片');

    const now = ctx.now();
    let pos = getMaxPosition(ctx, deckId);
    let sectionsCount = 0;
    let lastSection: string | null | undefined = undefined;

    ctx.db.transaction(() => {
    for (const row of rows) {
      if (row.section !== null && row.section !== undefined) {
        if (row.section !== lastSection) {
          pos++;
          const sid = newId();
          ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, level, title, created_at, updated_at)
            VALUES (?, ?, 'section', ?, 1, ?, ?, ?)`).run(sid, deckId, pos, row.section, now, now);
          sectionsCount++;
        }
        lastSection = row.section;
      }
      pos++;
      const cardId = newId();
      const cardType = row.back ? 'qa' : 'note';
      ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at)
        VALUES (?, ?, 'card', ?, ?, ?, '', ?, ?, ?)`).run(cardId, deckId, pos, cardType, row.front, row.back, now, now);
      ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(cardId, 'create', now);
    }
    ctx.db.prepare('UPDATE decks SET updated_at = ? WHERE id = ?').run(now, deckId);
    })();
    return { cards: rows.length, sections: sectionsCount };
  });

  app.get('/api/import/chatgpt/status', async (req) => {
    const q = req.query as { deckId?: string; conversationId?: string };
    const deckId = typeof q.deckId === 'string' ? q.deckId : '';
    const conversationId = typeof q.conversationId === 'string' ? q.conversationId : '';
    if (!deckId || !conversationId) throw badRequest('deckId 和 conversationId 必填');
    const deck = ctx.db.prepare('SELECT id, display_cfg FROM decks WHERE id = ? AND deleted_at IS NULL').get(deckId) as
      | { id: string; display_cfg: string }
      | undefined;
    if (!deck) throw notFound('卡片集不存在');

    const displayCfg = JSON.parse(deck.display_cfg || '{}') as Record<string, unknown>;
    const meta = readConvMeta(displayCfg, conversationId);
    const cards = meta?.cards ?? {};
    const savedMessageIds: string[] = [];
    for (const [messageId, entry] of Object.entries(cards)) {
      const cardId = typeof entry === 'string' ? entry : entry?.cardId;
      if (!cardId) continue;
      const row = ctx.db.prepare(
        `SELECT id FROM items WHERE id = ? AND deck_id = ? AND kind = 'card' AND deleted_at IS NULL`,
      ).get(cardId, deckId);
      if (row) savedMessageIds.push(messageId);
    }

    let lastSectionId = meta?.lastSectionId ?? null;
    if (lastSectionId) {
      const section = ctx.db.prepare(
        `SELECT id FROM items WHERE id = ? AND deck_id = ? AND kind = 'section' AND deleted_at IS NULL`,
      ).get(lastSectionId, deckId);
      if (!section) lastSectionId = null;
    }
    return { deckId, conversationId, savedMessageIds, lastSectionId, lastSyncedAt: meta?.lastSyncedAt ?? null };
  });

  app.post('/api/import/chatgpt', async (req) => {
    const body = req.body as {
      deckId?: string;
      source?: string;
      conversation?: unknown;
      images?: CapturedImage[];
      messageIds?: string[];
      sectionId?: string | null;
      url?: string;
      title?: string;
    };
    const { deckId, source = 'json', conversation, images = [], messageIds, sectionId } = body;
    if (!deckId) throw badRequest('deckId 必填');
    const deck = ctx.db.prepare('SELECT id, display_cfg FROM decks WHERE id = ? AND deleted_at IS NULL').get(deckId) as
      | { id: string; display_cfg: string }
      | undefined;
    if (!deck) throw notFound('卡片集不存在');
    if (source !== 'json') throw badRequest('source 必须是 json');
    if (!conversation || typeof conversation !== 'object') throw badRequest('conversation 必填');
    if (!Array.isArray(images)) throw badRequest('images 必须是数组');

    if (messageIds !== undefined) {
      if (!Array.isArray(messageIds) || messageIds.some((id) => typeof id !== 'string' || id.length === 0)) {
        throw badRequest('messageIds 必须是字符串数组');
      }
      if (messageIds.length === 0) throw badRequest('请选择至少一条消息');
    }

    const targetSectionId = typeof sectionId === 'string' && sectionId !== '' ? sectionId : null;
    if (targetSectionId !== null) {
      const section = ctx.db.prepare(
        `SELECT id FROM items WHERE id = ? AND deck_id = ? AND kind = 'section' AND deleted_at IS NULL`,
      ).get(targetSectionId, deckId);
      if (!section) throw badRequest('目录不存在');
    }

    // 网页截图按消息分组：每条回答只用自己的图。
    const imagesByMessage = new Map<string, CapturedImage[]>();
    for (const im of images) {
      if (!im || typeof im !== 'object') continue;
      const mid = String((im as CapturedImage).messageId ?? '');
      if (!mid) continue;
      const list = imagesByMessage.get(mid) ?? [];
      list.push(im as CapturedImage);
      imagesByMessage.set(mid, list);
    }

    const conv = conversation as Record<string, unknown>;
    const conversationId = String(conv.conversation_id ?? conv.id ?? '');
    // 来源链接与标题：优先请求体，其次对话标题，最后默认值。
    const rawUrl = typeof body.url === 'string' && body.url.trim() ? cleanSourceUrl(body.url) : '';
    const rawTitle = typeof body.title === 'string' && body.title.trim()
      ? body.title.trim()
      : (typeof conv.title === 'string' && conv.title.trim() ? conv.title.trim() : 'ChatGPT 对话');
    const messages = messageIds === undefined
      ? selectAssistantMessages(conv)
      : selectConversationMessages(conv, messageIds);
    if (messages.length === 0) {
      throw badRequest(messageIds === undefined ? '没有找到 AI 回答' : '没有找到匹配的消息');
    }

    const now = ctx.now();
    const displayCfg = JSON.parse(deck.display_cfg || '{}') as Record<string, unknown>;
    const prevMeta = readConvMeta(displayCfg, conversationId);
    const existing: Record<string, string | CardMeta> = { ...(prevMeta?.cards ?? {}) };

    // 预判哪些消息已有存活卡片，其余算新建，用来计算插入位置。
    const aliveCards = new Map<
      string,
      { cardId: string; front: string; sourceId: string | null; sourceRef: string | null }
    >();
    for (const msg of messages) {
      const entry = existing[msg.id];
      const cardId = typeof entry === 'string' ? entry : entry?.cardId;
      if (!cardId) continue;
      const row = ctx.db.prepare(
        `SELECT id, front, source_id, source_ref FROM items
         WHERE id = ? AND deck_id = ? AND kind = 'card' AND deleted_at IS NULL`,
      ).get(cardId, deckId) as
        { id: string; front: string; source_id: string | null; source_ref: string | null } | undefined;
      if (row) {
        aliveCards.set(msg.id, {
          cardId: row.id, front: row.front, sourceId: row.source_id, sourceRef: row.source_ref,
        });
      }
    }
    const newCount = messages.filter((m) => !aliveCards.has(m.id)).length;
    const positions = computeInsertPositions(ctx, deckId, targetSectionId, newCount);

    let created = 0;
    let updated = 0;
    let skipped = 0;
    let media = 0;
    let fallback = 0;
    let newIdx = 0;
    const widgetHashes = new Set<string>();
    const reports: (CardReport & { messageId: string })[] = [];

    ctx.db.transaction(() => {
      // 来源 upsert：同一对话始终复用一条 sources 记录。
      let sourceId: string | null = null;
      if (conversationId) {
        const existingSource = ctx.db.prepare(
          "SELECT id, url, title FROM sources WHERE kind = 'chatgpt' AND external_id = ?",
        ).get(conversationId) as { id: string; url: string; title: string } | undefined;
        if (existingSource) {
          sourceId = existingSource.id;
          const sets: string[] = [];
          const vals: unknown[] = [];
          if (rawUrl && rawUrl !== existingSource.url) {
            sets.push('url = ?');
            vals.push(rawUrl);
          }
          if (rawTitle !== 'ChatGPT 对话' && rawTitle !== existingSource.title) {
            sets.push('title = ?');
            vals.push(rawTitle);
          }
          sets.push('updated_at = ?');
          vals.push(now);
          ctx.db.prepare(`UPDATE sources SET ${sets.join(', ')} WHERE id = ?`).run(...vals, sourceId);
        } else {
          sourceId = newId();
          ctx.db.prepare(
            `INSERT INTO sources (id, kind, external_id, url, title, created_at, updated_at)
             VALUES (?, 'chatgpt', ?, ?, ?, ?, ?)`,
          ).run(sourceId, conversationId, rawUrl || `https://chatgpt.com/c/${conversationId}`, rawTitle, now, now);
        }
      }
      for (const msg of messages) {
        const isUser = msg.role === 'user';
        let markdown: string;
        if (isUser) {
          markdown = renderUserMessageMarkdown(msg.text);
        } else {
          const rendered = renderAnswerMarkdownWithImages(msg.text, imagesByMessage.get(msg.id) ?? [], {
            saveMedia: (bytes, mime) => saveChatgptMediaBytes(ctx, bytes, mime),
            saveWidget: (payload) => {
              const saved = saveChatgptWidget(ctx, payload);
              widgetHashes.add(saved.hash);
              return saved;
            },
            messageId: msg.id,
          });
          markdown = rendered.markdown;
          media += rendered.media;
          fallback += rendered.fallback;
          reports.push({ messageId: msg.id, ...rendered.report });
        }
        const hash = frontHash(markdown);
        const alive = aliveCards.get(msg.id);
        if (alive) {
          const entry = existing[msg.id];
          const storedHash = typeof entry === 'object' ? entry.frontHash : null;
          // 内容没变就不写库；用户改过的卡片也不覆盖，避免重复导入冲掉编辑。
          if (alive.front !== markdown && (storedHash === null || frontHash(alive.front) === storedHash)) {
            ctx.db.prepare('UPDATE items SET front = ?, updated_at = ? WHERE id = ?').run(markdown, now, alive.cardId);
            ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(alive.cardId, 'update', now);
            existing[msg.id] = { cardId: alive.cardId, frontHash: hash };
            updated++;
          } else {
            // 保留原有 frontHash，避免跳过时冲掉人工编辑的保护基准。
            existing[msg.id] = { cardId: alive.cardId, frontHash: storedHash ?? hash };
            skipped++;
          }
          // 已存活的卡片同样关联来源，不碰 front，不影响编辑保护。
          if (sourceId && (alive.sourceId !== sourceId || alive.sourceRef !== msg.id)) {
            ctx.db.prepare('UPDATE items SET source_id = ?, source_ref = ? WHERE id = ?')
              .run(sourceId, msg.id, alive.cardId);
          }
          continue;
        }
        const id = newId();
        const pos = positions[newIdx++];
        ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at,
            source_id, source_ref)
          VALUES (?, ?, 'card', ?, 'note', ?, '', '', ?, ?, ?, ?)`)
          .run(id, deckId, pos, markdown, now, now, sourceId, sourceId ? msg.id : null);
        ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(id, 'create', now);
        existing[msg.id] = { cardId: id, frontHash: hash };
        created++;
      }
      writeConvMeta(displayCfg, conversationId, {
        cards: existing,
        lastSectionId: sectionId !== undefined ? targetSectionId : prevMeta?.lastSectionId ?? null,
        lastSyncedAt: now,
      });
      ctx.db.prepare('UPDATE decks SET display_cfg = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(displayCfg), now, deckId);
    })();

    // 体检：结构性质检查，任何一条不成立都说明卡片和对话不一致。
    const issues = reports.filter(
      (r) =>
        r.visualNodes !== r.componentImages ||
        r.placeholderCovers > 0 ||
        r.leftoverTags.length > 0 ||
        r.leftoverLatex > 0 ||
        r.brokenTables > 0 ||
        r.missingText.length > 0,
    );
    const mismatch = reports.reduce((n, r) => n + Math.abs(r.visualNodes - r.componentImages), 0);
    return {
      cards: created + updated + skipped,
      created,
      updated,
      skipped,
      media,
      fallback,
      widgets: widgetHashes.size,
      mismatch,
      issues,
      reports,
    };
  });

  app.post('/api/import/markdown', async (req) => {
    const body = req.body as { deckId?: string; text?: string; split?: string };
    const { deckId, text = '', split = 'paragraph' } = body;
    if (!deckId) throw badRequest('deckId 必填');
    assertDeckExists(ctx, deckId);
    if (split !== 'item' && split !== 'paragraph' && split !== 'hr') throw badRequest('split 必须是 item、paragraph 或 hr');
    const steps = parseMarkdown(text, split);
    const cardCount = steps.filter(s => s.type === 'card').length;
    if (cardCount === 0) throw badRequest('没有解析出卡片');

    const now = ctx.now();
    let pos = getMaxPosition(ctx, deckId);
    let sectionsCount = 0;

    ctx.db.transaction(() => {
    for (const step of steps) {
      pos++;
      if (step.type === 'section') {
        const sid = newId();
        ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, level, title, created_at, updated_at)
          VALUES (?, ?, 'section', ?, ?, ?, ?, ?)`).run(sid, deckId, pos, step.level, step.title, now, now);
        sectionsCount++;
      } else {
        const cardId = newId();
        ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at)
          VALUES (?, ?, 'card', ?, 'note', ?, '', '', ?, ?)`).run(cardId, deckId, pos, step.front, now, now);
        ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(cardId, 'create', now);
      }
    }
    ctx.db.prepare('UPDATE decks SET updated_at = ? WHERE id = ?').run(now, deckId);
    })();
    return { cards: cardCount, sections: sectionsCount };
  });
}

function assertDeckExists(ctx: Ctx, deckId: string): void {
  const deck = ctx.db.prepare('SELECT id FROM decks WHERE id = ? AND deleted_at IS NULL').get(deckId);
  if (!deck) throw notFound('卡片集不存在');
}

/** 读取某段会话的导入映射：优先 `chatgptImports`，回退兼容旧的 `chatgptImport`。 */
function readConvMeta(displayCfg: Record<string, unknown>, conversationId: string): ChatgptConvMeta | undefined {
  const imports = displayCfg.chatgptImports as Record<string, ChatgptConvMeta> | undefined;
  const direct = imports && typeof imports === 'object' ? imports[conversationId] : undefined;
  if (direct) return direct;
  const legacy = displayCfg.chatgptImport as
    | { conversationId?: string; cards?: Record<string, string | CardMeta> }
    | undefined;
  if (legacy && legacy.conversationId === conversationId) return { cards: legacy.cards ?? {} };
  return undefined;
}

/** 写入某段会话的导入映射，同时保留旧字段与其它会话的记录。 */
function writeConvMeta(displayCfg: Record<string, unknown>, conversationId: string, convMeta: ChatgptConvMeta): void {
  const imports = (
    displayCfg.chatgptImports && typeof displayCfg.chatgptImports === 'object'
      ? displayCfg.chatgptImports
      : {}
  ) as Record<string, ChatgptConvMeta>;
  // 把旧字段迁入多会话映射，确保同一卡片集里不同会话的记录互不覆盖。
  const legacy = displayCfg.chatgptImport as
    | { conversationId?: string; cards?: Record<string, string | CardMeta> }
    | undefined;
  if (
    legacy &&
    typeof legacy.conversationId === 'string' &&
    legacy.conversationId &&
    !imports[legacy.conversationId]
  ) {
    imports[legacy.conversationId] = { cards: legacy.cards ?? {} };
  }
  imports[conversationId] = convMeta;
  displayCfg.chatgptImports = imports;
  displayCfg.chatgptImport = { conversationId, cards: convMeta.cards };
}

/**
 * 计算新建卡片的插入位置：未指定目录时追加到末尾；指定目录时插在该目录块末尾。
 */
function computeInsertPositions(ctx: Ctx, deckId: string, sectionId: string | null, newCount: number): number[] {
  if (newCount === 0) return [];
  if (!sectionId) {
    const maxPos = getMaxPosition(ctx, deckId);
    return Array.from({ length: newCount }, (_, i) => maxPos + 1 + i);
  }
  const items = ctx.db.prepare(
    'SELECT id, kind, position, level FROM items WHERE deck_id = ? AND deleted_at IS NULL ORDER BY position, id',
  ).all(deckId) as { id: string; kind: string; position: number; level: number | null }[];
  const targetIdx = items.findIndex((it) => it.id === sectionId);
  if (targetIdx < 0) return Array.from({ length: newCount }, (_, i) => getMaxPosition(ctx, deckId) + 1 + i);
  const targetLevel = items[targetIdx].level ?? 1;
  let boundaryIdx = items.length;
  for (let i = targetIdx + 1; i < items.length; i++) {
    if (items[i].kind === 'section' && (items[i].level ?? 1) <= targetLevel) {
      boundaryIdx = i;
      break;
    }
  }
  const anchorIdx = boundaryIdx < items.length ? boundaryIdx - 1 : items.length - 1;
  const nextIdx = boundaryIdx < items.length ? boundaryIdx : -1;
  let anchorPos = items[anchorIdx].position;
  let nextPos = nextIdx >= 0 ? items[nextIdx].position : null;
  if (nextPos !== null && nextPos - anchorPos <= 1e-6) {
    // 区间太小，先把整个卡片集按现有顺序重编号为 1, 2, 3, ... 再切分。
    ctx.db.transaction(() => {
      items.forEach((it, i) => ctx.db.prepare('UPDATE items SET position = ? WHERE id = ?').run(i + 1, it.id));
    })();
    anchorPos = anchorIdx + 1;
    nextPos = nextIdx + 1;
  }
  if (nextPos !== null) {
    const span = nextPos - anchorPos;
    return Array.from({ length: newCount }, (_, i) => anchorPos + (span * (i + 1)) / (newCount + 1));
  }
  return Array.from({ length: newCount }, (_, i) => anchorPos + 1 + i);
}

/** 保存可离线组件档案：同一个 payload 的哈希固定，已存在就不重复写。 */
function saveChatgptWidget(ctx: Ctx, payload: DilWidgetPayload): { hash: string; path: string; created: boolean } {
  const hash = widgetHash(payload);
  const filename = `${hash}.widget.json`;
  const relativePath = `media/${filename}`;
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const exists = ctx.db.prepare('SELECT hash FROM media WHERE hash = ?').get(hash);
  if (exists && fs.existsSync(path.join(ctx.mediaDir, filename))) return { hash, path: relativePath, created: false };
  fs.writeFileSync(path.join(ctx.mediaDir, filename), bytes);
  // media 表主键是 hash（内容哈希），组件档案与图片的哈希不会碰撞。
  ctx.db.prepare('INSERT OR IGNORE INTO media (hash, path, mime, size, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash, relativePath, 'application/json', bytes.length, ctx.now());
  return { hash, path: relativePath, created: !exists };
}

/** 保存网页采集到的图片字节（PNG/JPEG）：按内容哈希去重。 */
function saveChatgptMediaBytes(ctx: Ctx, bytes: Buffer, mime: string): { path: string; created: boolean } {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const ext =
    mime === 'image/jpeg' ? 'jpg'
    : mime === 'image/webp' ? 'webp'
    : mime === 'image/gif' ? 'gif'
    : mime === 'image/svg+xml' ? 'svg'
    : 'png';
  const filename = `${hash}.${ext}`;
  const relativePath = `media/${filename}`;
  const exists = ctx.db.prepare('SELECT hash FROM media WHERE hash = ?').get(hash);
  if (exists) return { path: relativePath, created: false };
  fs.writeFileSync(path.join(ctx.mediaDir, filename), bytes);
  ctx.db.prepare('INSERT INTO media (hash, path, mime, size, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash, relativePath, mime, bytes.length, ctx.now());
  return { path: relativePath, created: true };
}

function getMaxPosition(ctx: Ctx, deckId: string): number {
  const r = ctx.db.prepare('SELECT MAX(position) AS mp FROM items WHERE deck_id = ? AND deleted_at IS NULL').get(deckId) as { mp: number | null };
  return r?.mp ?? 0;
}

/**
 * 解析 Markdown 为有序的 step 序列（section 和 card 交错）。
 */
function parseMarkdown(text: string, split: 'item' | 'paragraph' | 'hr'): MdStep[] {
  const lines = text.split(/\r?\n/);
  const steps: MdStep[] = [];
  let i = 0;
  let inCodeBlock = false;
  let contentLines: string[] = [];

  function flushContent() {
    if (contentLines.length === 0) return;
    const joined = contentLines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
    if (joined.trim()) {
      const cards = extractCards(joined, split);
      for (const c of cards) steps.push({ type: 'card', front: c });
    }
    contentLines = [];
  }

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      contentLines.push(line);
      inCodeBlock = !inCodeBlock;
      i++;
      continue;
    }
    if (inCodeBlock) {
      contentLines.push(line);
      i++;
      continue;
    }
    const headingMatch = line.match(/^(#{1,5}) (.*)$/);
    if (headingMatch) {
      flushContent();
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      steps.push({ type: 'section', level, title });
      i++;
      continue;
    }
    contentLines.push(line);
    i++;
  }
  flushContent();
  return steps;
}

function extractCards(content: string, split: 'item' | 'paragraph' | 'hr'): string[] {
  if (split === 'hr') {
    const parts = content.split(/^-{3,}$/m);
    return parts.map(p => p.replace(/^\n+/, '').replace(/\n+$/, '')).filter(s => s.trim());
  }
  if (split === 'item') {
    return splitItems(content);
  }
  // paragraph
  return splitParagraphs(content);
}

function splitItems(content: string): string[] {
  const lines = content.split('\n');
  const cards: string[] = [];
  let current: string[] = [];
  let inCode = false;
  let indent = 0; // 当前列表项内容的缩进（标记宽度），续行去掉这么多空格

  const dedent = (l: string) => l.replace(new RegExp(`^ {0,${indent}}`), '');
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCode = !inCode;
      current.push(dedent(line));
      continue;
    }
    if (inCode) {
      current.push(dedent(line));
      continue;
    }
    const marker = /^([-*+]|\d+\.)\s+/.exec(line);
    if (marker) {
      // 顶层列表项
      if (current.length > 0) cards.push(current.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''));
      indent = marker[0].length;
      current = [line.slice(indent)];
    } else if (current.length > 0 && /^\s+\S/.test(line)) {
      // 缩进行：属于当前卡片
      current.push(dedent(line));
    } else {
      // 非列表内容
      indent = 0;
      if (current.length > 0) {
        cards.push(current.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''));
        current = [];
      }
      if (line.trim() !== '') {
        current.push(line);
      }
    }
  }
  if (current.length > 0) {
    const text = current.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
    if (text.trim()) cards.push(text);
  }
  return cards;
}

function splitParagraphs(content: string): string[] {
  const lines = content.split('\n');
  const parts: string[][] = [];
  let current: string[] = [];
  let inCode = false;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCode = !inCode;
      current.push(line);
      continue;
    }
    if (inCode) {
      current.push(line);
      continue;
    }
    if (line.trim() === '') {
      if (current.length > 0) {
        parts.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.map(p => p.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')).filter(s => s.trim());
}
