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
  selectAllConversationMessages,
  selectAssistantMessages,
  selectConversationMessages,
  widgetHash,
  type CardReport,
  type CapturedImage,
  type ChatgptMessage,
  type RenderWithImagesOptions,
} from '../import/chatgpt';
import {
  analyzeConversationByRules,
  analyzeConversationWithLlm,
  formatMergedBack,
  makeEvalSnippet,
  renderSplitAssistantMarkdown,
  sanitizeEvalEndLine,
} from '../import/chatgptPair';
import { getSettings } from '../settings';
import type { ChatgptPlanItem, DilWidgetPayload } from '@bnki/shared';
import { cleanSourceUrl } from '@bnki/shared';

interface ImportRow { section: string | null; front: string; back: string }
interface MdStep { type: 'section' | 'card'; level?: number; title?: string; front?: string }
type CardMeta = { cardId: string; frontHash: string; backHash?: string; mergedUserIds?: string[] };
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
      if (row) {
        savedMessageIds.push(messageId);
        // 合入背面的用户消息也算已保存，侧边栏据此显示“已保存”。
        if (typeof entry === 'object' && entry && Array.isArray(entry.mergedUserIds)) {
          for (const uid of entry.mergedUserIds) {
            if (typeof uid === 'string' && uid && !savedMessageIds.includes(uid)) savedMessageIds.push(uid);
          }
        }
      }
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

  // 分析对话：规则切分后按设置决定是否交给本地 LLM 校对。
  app.post('/api/import/chatgpt/analyze', async (req) => {
    const body = req.body as { conversation?: unknown };
    if (!body.conversation || typeof body.conversation !== 'object' || Array.isArray(body.conversation)) {
      throw badRequest('conversation 必填');
    }
    const messages = selectAllConversationMessages(body.conversation);
    const settings = getSettings(ctx.db, ctx.dataDir);
    return analyzeConversationWithLlm(messages, settings);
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
      qaMerge?: boolean;
      plan?: ChatgptPlanItem[];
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
    if (body.qaMerge === true) {
      return importQaMerge(ctx, {
        deckId,
        conv,
        conversationId,
        rawUrl,
        rawTitle,
        imagesByMessage,
        messageIds,
        sectionId,
        targetSectionId,
        plan: body.plan,
        displayCfgRaw: deck.display_cfg,
        now: ctx.now(),
      });
    }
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

interface ChatgptImportResponse {
  cards: number;
  created: number;
  updated: number;
  skipped: number;
  media: number;
  fallback: number;
  widgets: number;
  mismatch: number;
  issues: (CardReport & { messageId: string })[];
  reports: (CardReport & { messageId: string })[];
}

interface AliveCardRow {
  id: string;
  card_type: string;
  front: string;
  back: string;
  source_id: string | null;
  source_ref: string | null;
}

type QaOp =
  | { kind: 'new'; msg: ChatgptMessage; front: string; back: string; cardType: 'note' | 'qa'; mergedIds: string[] }
  | {
      kind: 'update';
      msg: ChatgptMessage;
      alive: AliveCardRow;
      front: string;
      back: string;
      cardType: 'note' | 'qa';
      mergedIds: string[];
    }
  | { kind: 'update-back'; msg: ChatgptMessage; alive: AliveCardRow; back: string; mergedIds: string[] }
  | { kind: 'skip' };

/**
 * 问答合卡导入（contracts.md §9.3.2）。
 * 先按规则/客户端计划确定每条消息的归属，再在同一事务里新建或升级卡片。
 */
async function importQaMerge(
  ctx: Ctx,
  p: {
    deckId: string;
    conv: Record<string, unknown>;
    conversationId: string;
    rawUrl: string;
    rawTitle: string;
    imagesByMessage: Map<string, CapturedImage[]>;
    messageIds?: string[];
    sectionId?: string | null;
    targetSectionId: string | null;
    plan?: unknown;
    displayCfgRaw: string;
    now: number;
  },
): Promise<ChatgptImportResponse> {
  const allMessages = selectAllConversationMessages(p.conv);
  const selectedSet = p.messageIds !== undefined
    ? new Set(p.messageIds)
    : new Set(allMessages.map((m) => m.id));

  const ruleItems = analyzeConversationByRules(allMessages);
  const rawPlanById = new Map<string, ChatgptPlanItem>();
  if (Array.isArray(p.plan)) {
    for (const item of p.plan) {
      if (!item || typeof item !== 'object') continue;
      const planItem = item as ChatgptPlanItem;
      if (typeof planItem.messageId === 'string') rawPlanById.set(planItem.messageId, planItem);
    }
  }
  const planItems = Array.isArray(p.plan)
    ? resolvePlanItems(allMessages, ruleItems, rawPlanById)
    : ruleItems;
  const planById = new Map(planItems.map((i) => [i.messageId, i]));
  const planFor = (m: ChatgptMessage): ChatgptPlanItem =>
    planById.get(m.id) ?? {
      messageId: m.id,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      action: 'card',
      reason: m.role === 'assistant' ? 'assistant' : 'question',
      evalEndLine: null,
    };

  const msgIndex = new Map<string, number>();
  allMessages.forEach((m, i) => msgIndex.set(m.id, i));

  const displayCfg = JSON.parse(p.displayCfgRaw || '{}') as Record<string, unknown>;
  const prevMeta = readConvMeta(displayCfg, p.conversationId);
  const existing: Record<string, string | CardMeta> = { ...(prevMeta?.cards ?? {}) };

  // 查清映射里所有在目标卡片集下仍存活的卡片。
  const aliveCards = new Map<string, AliveCardRow>();
  for (const [messageId, entry] of Object.entries(existing)) {
    const cardId = typeof entry === 'string' ? entry : entry?.cardId;
    if (!cardId) continue;
    const row = ctx.db.prepare(
      `SELECT id, card_type, front, back, source_id, source_ref FROM items
       WHERE id = ? AND deck_id = ? AND kind = 'card' AND deleted_at IS NULL`,
    ).get(cardId, p.deckId) as AliveCardRow | undefined;
    if (row) aliveCards.set(messageId, row);
  }

  const entryOf = (messageId: string): string | CardMeta | undefined => existing[messageId];
  const backProtected = (messageId: string, alive: AliveCardRow): boolean => {
    const entry = entryOf(messageId);
    const stored = entry && typeof entry === 'object' ? entry.backHash : undefined;
    return stored === undefined ? alive.back === '' : frontHash(alive.back) === stored;
  };
  const frontProtected = (messageId: string, alive: AliveCardRow): boolean => {
    const entry = entryOf(messageId);
    const stored = entry && typeof entry === 'object' ? entry.frontHash : null;
    return stored === null || frontHash(alive.front) === stored;
  };

  // 每条 AI 消息收集本次选中、或此前已合入该存活卡的用户回答（按当前 plan 仍指向它）。
  const mergedUsersByTarget = new Map<string, ChatgptMessage[]>();
  const hasNewMergedForTarget = new Set<string>();
  for (const m of allMessages) {
    if (m.role !== 'user') continue;
    const item = planFor(m);
    if (item.action !== 'merge_to_prev' || !item.targetAssistantId) continue;
    const targetId = item.targetAssistantId;
    const inSel = selectedSet.has(m.id);
    const prevEntry = existing[targetId];
    const alreadyMerged =
      aliveCards.has(targetId) &&
      prevEntry &&
      typeof prevEntry === 'object' &&
      Array.isArray(prevEntry.mergedUserIds) &&
      prevEntry.mergedUserIds.includes(m.id);
    if (!inSel && !alreadyMerged) continue;
    const list = mergedUsersByTarget.get(targetId) ?? [];
    list.push(m);
    mergedUsersByTarget.set(targetId, list);
    if (inSel) hasNewMergedForTarget.add(targetId);
  }

  const assistantFront = new Map<string, string>();
  const assistantStats = new Map<string, { media: number; fallback: number; report: CardReport }>();
  const widgetHashes = new Set<string>();
  const renderOpts = (messageId: string): RenderWithImagesOptions => ({
    saveMedia: (bytes, mime) => saveChatgptMediaBytes(ctx, bytes, mime),
    saveWidget: (payload) => {
      const saved = saveChatgptWidget(ctx, payload);
      widgetHashes.add(saved.hash);
      return saved;
    },
    messageId,
  });

  interface TargetState {
    back: string;
    mergedIds: string[];
    applied: boolean;
    preserveExistingBack?: boolean;
  }
  const targetStates = new Map<string, TargetState>();
  const degradedUserIds = new Set<string>();

  for (const target of allMessages) {
    if (target.role !== 'assistant') continue;
    const merged = mergedUsersByTarget.get(target.id) ?? [];
    if (merged.length === 0) continue;
    const alive = aliveCards.get(target.id);
    const inSelected = selectedSet.has(target.id);
    if (!inSelected && !alive) {
      // 目标 AI 既没被选中、卡片也已删除：用户回答安全降级为独立卡片。
      for (const u of merged) {
        if (selectedSet.has(u.id)) degradedUserIds.add(u.id);
      }
      continue;
    }

    // 紧随最后一条回答之后的 AI 消息，其开头评价段归入 target 的背面。
    const lastMergedIdx = msgIndex.get(merged[merged.length - 1].id) ?? -1;
    let nextA: ChatgptMessage | undefined;
    for (let j = lastMergedIdx + 1; j < allMessages.length; j++) {
      if (allMessages[j].role === 'assistant') {
        nextA = allMessages[j];
        break;
      }
    }
    const nextASelected = !!(nextA && selectedSet.has(nextA.id));
    const hasNewUser = hasNewMergedForTarget.has(target.id);

    // 既没有新选中的用户回答、也没有新选中的下一条 AI 评价：不要重算/清空已有老卡背面。
    if (!hasNewUser && !nextASelected) {
      if (inSelected && alive) {
        targetStates.set(target.id, {
          back: alive.back,
          mergedIds: merged.map((u) => u.id),
          applied: true,
          preserveExistingBack: true,
        });
      }
      continue;
    }

    let applied = true;
    if (alive) {
      applied = backProtected(target.id, alive) && (inSelected ? frontProtected(target.id, alive) : true);
    }
    if (!applied) {
      targetStates.set(target.id, { back: '', mergedIds: [], applied: false });
      continue;
    }

    let evalMarkdown = '';
    if (nextA && nextASelected) {
      const valid = sanitizeEvalEndLine(nextA.text, planFor(nextA).evalEndLine);
      if (valid !== null) {
        const split = renderSplitAssistantMarkdown(
          nextA.text,
          valid,
          p.imagesByMessage.get(nextA.id) ?? [],
          renderOpts(nextA.id),
        );
        evalMarkdown = split.evalMarkdown;
        assistantFront.set(nextA.id, split.mainMarkdown);
        assistantStats.set(nextA.id, { media: split.media, fallback: split.fallback, report: split.report });
      }
    }
    targetStates.set(target.id, {
      back: formatMergedBack(merged.map((u) => u.text), evalMarkdown),
      mergedIds: merged.map((u) => u.id),
      applied: true,
    });
  }

  // 其余被选中的 AI 消息整条渲染成正面。
  for (const m of allMessages) {
    if (m.role !== 'assistant' || !selectedSet.has(m.id) || assistantFront.has(m.id)) continue;
    const rendered = renderAnswerMarkdownWithImages(m.text, p.imagesByMessage.get(m.id) ?? [], renderOpts(m.id));
    assistantFront.set(m.id, rendered.markdown);
    assistantStats.set(m.id, { media: rendered.media, fallback: rendered.fallback, report: rendered.report });
  }

  const noteOp = (m: ChatgptMessage): QaOp => {
    const front = renderUserMessageMarkdown(m.text);
    const alive = aliveCards.get(m.id);
    if (alive) return { kind: 'update', msg: m, alive, front, back: '', cardType: 'note', mergedIds: [] };
    return { kind: 'new', msg: m, front, back: '', cardType: 'note', mergedIds: [] };
  };

  const ops: QaOp[] = [];
  let skipped = 0;
  for (const m of allMessages) {
    if (m.role === 'user') {
      if (!selectedSet.has(m.id)) continue;
      const item = planFor(m);
      if (item.action === 'skip') continue;
      // 指向有效目标的回答已并入背面，不再单独建卡。
      if (item.action === 'merge_to_prev' && !degradedUserIds.has(m.id)) continue;
      ops.push(noteOp(m));
      continue;
    }

    if (!selectedSet.has(m.id)) {
      const state = targetStates.get(m.id);
      if (!state) continue;
      if (state.applied) {
        const alive = aliveCards.get(m.id);
        if (alive) ops.push({ kind: 'update-back', msg: m, alive, back: state.back, mergedIds: state.mergedIds });
      } else {
        skipped++;
        ops.push({ kind: 'skip' });
      }
      continue;
    }

    const front = assistantFront.get(m.id);
    if (front === undefined) continue;
    const state = targetStates.get(m.id);
    const back = state?.applied ? state.back : '';
    const mergedIds = state?.applied ? state.mergedIds : [];
    const cardType: 'note' | 'qa' = back ? 'qa' : 'note';
    const alive = aliveCards.get(m.id);
    if (alive) {
      ops.push({ kind: 'update', msg: m, alive, front, back, cardType, mergedIds });
    } else {
      ops.push({ kind: 'new', msg: m, front, back, cardType, mergedIds });
    }
  }

  if (ops.length === 0) throw badRequest('没有可保存的卡片');
  const newCount = ops.filter((op) => op.kind === 'new').length;
  const positions = computeInsertPositions(ctx, p.deckId, p.targetSectionId, newCount);

  let created = 0;
  let updated = 0;
  let newIdx = 0;
  ctx.db.transaction(() => {
    // 来源 upsert：同一对话始终复用一条 sources 记录。
    let sourceId: string | null = null;
    if (p.conversationId) {
      const existingSource = ctx.db.prepare(
        "SELECT id, url, title FROM sources WHERE kind = 'chatgpt' AND external_id = ?",
      ).get(p.conversationId) as { id: string; url: string; title: string } | undefined;
      if (existingSource) {
        sourceId = existingSource.id;
        const sets: string[] = [];
        const vals: unknown[] = [];
        if (p.rawUrl && p.rawUrl !== existingSource.url) {
          sets.push('url = ?');
          vals.push(p.rawUrl);
        }
        if (p.rawTitle !== 'ChatGPT 对话' && p.rawTitle !== existingSource.title) {
          sets.push('title = ?');
          vals.push(p.rawTitle);
        }
        sets.push('updated_at = ?');
        vals.push(p.now);
        ctx.db.prepare(`UPDATE sources SET ${sets.join(', ')} WHERE id = ?`).run(...vals, sourceId);
      } else {
        sourceId = newId();
        ctx.db.prepare(
          `INSERT INTO sources (id, kind, external_id, url, title, created_at, updated_at)
           VALUES (?, 'chatgpt', ?, ?, ?, ?, ?)`,
        ).run(sourceId, p.conversationId, p.rawUrl || `https://chatgpt.com/c/${p.conversationId}`, p.rawTitle, p.now, p.now);
      }
    }

    for (const op of ops) {
      if (op.kind === 'skip') continue;

      if (op.kind === 'new') {
        const id = newId();
        const pos = positions[newIdx++];
        ctx.db.prepare(
          `INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at,
             source_id, source_ref)
           VALUES (?, ?, 'card', ?, ?, ?, '', ?, ?, ?, ?, ?)`,
        ).run(id, p.deckId, pos, op.cardType, op.front, op.back, p.now, p.now, sourceId, sourceId ? op.msg.id : null);
        ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(id, 'create', p.now);
        existing[op.msg.id] = {
          cardId: id,
          frontHash: frontHash(op.front),
          ...(op.back ? { backHash: frontHash(op.back) } : {}),
          ...(op.mergedIds.length ? { mergedUserIds: op.mergedIds } : {}),
        };
        created++;
        continue;
      }

      if (op.kind === 'update') {
        const entry = existing[op.msg.id];
        const storedFrontHash = entry && typeof entry === 'object' ? entry.frontHash : null;
        const storedBackHash = entry && typeof entry === 'object' ? entry.backHash : undefined;
        const frontOk = storedFrontHash === null || frontHash(op.alive.front) === storedFrontHash;
        const backOk = storedBackHash === undefined ? op.alive.back === '' : frontHash(op.alive.back) === storedBackHash;
        if (!frontOk || !backOk) {
          skipped++;
          continue;
        }
        const changed =
          op.alive.front !== op.front || op.alive.back !== op.back || op.alive.card_type !== op.cardType;
        if (changed) {
          ctx.db.prepare('UPDATE items SET front = ?, back = ?, card_type = ?, updated_at = ? WHERE id = ?')
            .run(op.front, op.back, op.cardType, p.now, op.alive.id);
          ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(op.alive.id, 'update', p.now);
          updated++;
        } else {
          skipped++;
        }
        const oldMerged =
          entry && typeof entry === 'object' && Array.isArray(entry.mergedUserIds) ? entry.mergedUserIds : [];
        const merged = [...new Set([...oldMerged, ...op.mergedIds])];
        existing[op.msg.id] = {
          cardId: op.alive.id,
          frontHash: frontHash(op.front),
          ...(op.back ? { backHash: frontHash(op.back) } : {}),
          ...(merged.length ? { mergedUserIds: merged } : {}),
        };
        if (sourceId && (op.alive.source_id !== sourceId || op.alive.source_ref !== op.msg.id)) {
          ctx.db.prepare('UPDATE items SET source_id = ?, source_ref = ? WHERE id = ?')
            .run(sourceId, op.msg.id, op.alive.id);
        }
        continue;
      }

      // update-back：只补老卡背面，不动正面。
      const entry = existing[op.msg.id];
      const storedBackHash = entry && typeof entry === 'object' ? entry.backHash : undefined;
      const backOk = storedBackHash === undefined ? op.alive.back === '' : frontHash(op.alive.back) === storedBackHash;
      if (!backOk) {
        skipped++;
        continue;
      }
      const changed = op.alive.back !== op.back || op.alive.card_type !== 'qa';
      if (changed) {
        ctx.db.prepare("UPDATE items SET back = ?, card_type = 'qa', updated_at = ? WHERE id = ?")
          .run(op.back, p.now, op.alive.id);
        ctx.db.prepare('INSERT INTO edit_logs (card_id, action, at) VALUES (?, ?, ?)').run(op.alive.id, 'update', p.now);
        updated++;
      } else {
        skipped++;
      }
      const oldMeta = entry && typeof entry === 'object'
        ? entry
        : { cardId: op.alive.id, frontHash: frontHash(op.alive.front) };
      const merged = [...new Set([...(oldMeta.mergedUserIds ?? []), ...op.mergedIds])];
      existing[op.msg.id] = {
        cardId: op.alive.id,
        frontHash: oldMeta.frontHash,
        backHash: frontHash(op.back),
        ...(merged.length ? { mergedUserIds: merged } : {}),
      };
      if (sourceId && (op.alive.source_id !== sourceId || op.alive.source_ref !== op.msg.id)) {
        ctx.db.prepare('UPDATE items SET source_id = ?, source_ref = ? WHERE id = ?')
          .run(sourceId, op.msg.id, op.alive.id);
      }
    }

    writeConvMeta(displayCfg, p.conversationId, {
      cards: existing,
      lastSectionId: p.sectionId !== undefined ? p.targetSectionId : prevMeta?.lastSectionId ?? null,
      lastSyncedAt: p.now,
    });
    ctx.db.prepare('UPDATE decks SET display_cfg = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(displayCfg), p.now, p.deckId);
  })();

  let media = 0;
  let fallback = 0;
  const reports: (CardReport & { messageId: string })[] = [];
  for (const [messageId, stat] of assistantStats) {
    media += stat.media;
    fallback += stat.fallback;
    reports.push({ messageId, ...stat.report });
  }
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
}

/**
 * 客户端传入的 plan：缺失项回退规则值；assistant 强制成卡；
 * merge_to_prev 自动绑定最近的前序 AI；evalEndLine 重新做安全校验。
 */
function resolvePlanItems(
  messages: ChatgptMessage[],
  ruleItems: ChatgptPlanItem[],
  rawById: Map<string, ChatgptPlanItem>,
): ChatgptPlanItem[] {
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

    if (raw.action === 'skip') {
      out.push({ messageId: msg.id, role: 'user', action: 'skip', reason: 'command' });
      continue;
    }
    if (raw.action === 'merge_to_prev') {
      let targetAssistantId: string | null = null;
      for (let j = out.length - 1; j >= 0; j--) {
        if (out[j].role === 'assistant') {
          targetAssistantId = out[j].messageId;
          break;
        }
      }
      if (!targetAssistantId) {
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
    if (raw.action === 'card') {
      const reason = raw.reason === 'opening' || raw.reason === 'question'
        ? raw.reason
        : rule.reason === 'opening' || rule.reason === 'question'
          ? rule.reason
          : 'question';
      out.push({ messageId: msg.id, role: 'user', action: 'card', reason });
      continue;
    }
    out.push(rule);
  }
  return out;
}
