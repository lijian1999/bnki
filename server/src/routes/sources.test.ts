// 卡片来源与关联对话接口（contracts §8）：建表回填、导入绑定、来源列表与修改。
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { CardItem, DeckSource, DeckSummary, Item, Source } from '@bnki/shared';
import { buildApp, type Ctx } from '../app';
import { openDb } from '../db';
import { rowToSource } from '../mappers';

const T = 1750000000000;
let suite = 0;
const opened: { app: FastifyInstance; dir: string }[] = [];

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Res<T> = { status: number; body: T };

async function harness(): Promise<{ app: FastifyInstance; ctx: Ctx; setNow: (t: number) => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bnki-src-${suite++}-`));
  let t = T;
  const { app, ctx } = await buildApp({ dataDir: dir, memory: true, now: () => t });
  opened.push({ app, dir });
  return { app, ctx, setNow: (next: number) => { t = next; } };
}

type H = Awaited<ReturnType<typeof harness>>;

async function call<T = Json>(h: H, method: Method, url: string, payload?: unknown): Promise<Res<T>> {
  const res = await h.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }),
  });
  let body: Json | undefined;
  try { body = res.json() as Json; } catch { body = undefined; }
  return { status: res.statusCode, body: (body ?? {}) as T };
}

const get = <T = Json>(h: H, url: string) => call<T>(h, 'GET', url);
const post = <T = Json>(h: H, url: string, payload?: unknown) => call<T>(h, 'POST', url, payload ?? {});
const patch = <T = Json>(h: H, url: string, payload: unknown) => call<T>(h, 'PATCH', url, payload);

async function newDeck(h: H, title: string): Promise<DeckSummary> {
  const r = await post<DeckSummary>(h, '/api/decks', { title });
  expect(r.status).toBe(200);
  return r.body;
}

async function deckItems(h: H, deckId: string): Promise<Item[]> {
  const r = await get<Item[]>(h, `/api/decks/${deckId}/items`);
  expect(r.status).toBe(200);
  return r.body;
}

async function deckSources(h: H, deckId: string): Promise<DeckSource[]> {
  const r = await get<DeckSource[]>(h, `/api/decks/${deckId}/sources`);
  expect(r.status).toBe(200);
  return r.body;
}

async function addCard(h: H, deckId: string, extra: Json = {}): Promise<CardItem> {
  const r = await post<CardItem>(h, '/api/items', { deckId, kind: 'card', front: '正面', ...extra });
  expect(r.status).toBe(200);
  return r.body;
}

function conversation(answers: string[], conversationId = 'conv-x'): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  answers.forEach((answer, i) => {
    messages.push({
      id: `u${i}`,
      author: { role: 'user' },
      content: { content_type: 'text', parts: [`问题 ${i}`] },
    });
    messages.push({
      id: `a${i}`,
      author: { role: 'assistant' },
      content: { content_type: 'text', parts: [answer] },
    });
  });
  return { conversation_id: conversationId, messages };
}

async function importChatgpt(h: H, deckId: string, extra: Json = {}): Promise<Res<Json>> {
  const r = await post<Json>(h, '/api/import/chatgpt', {
    deckId,
    source: 'json',
    conversation: conversation(['回答一', '回答二']),
    images: [],
    ...extra,
  });
  expect(r.status).toBe(200);
  return r;
}

function sourceRows(ctx: Ctx): Source[] {
  return (ctx.db.prepare('SELECT * FROM sources ORDER BY external_id, id').all() as Record<string, unknown>[])
    .map(rowToSource);
}

afterEach(async () => {
  for (const o of opened.splice(0)) {
    await o.app.close();
    fs.rmSync(o.dir, { recursive: true });
  }
});

describe('存量旧库升级与回填', () => {
  it('自动补列、建 sources、回填 source_id/source_ref，重复打开幂等且不覆盖已有来源', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bnki-src-legacy-'));
    const file = path.join(dir, 'bnki.sqlite');
    const raw = new Database(file);
    raw.exec(`
      CREATE TABLE decks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        folder_id TEXT, cover TEXT, pinned_at INTEGER, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, opened_at INTEGER, studied_at INTEGER, deleted_at INTEGER,
        study_cfg TEXT NOT NULL DEFAULT '{}', display_cfg TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE items (
        id TEXT PRIMARY KEY, deck_id TEXT NOT NULL, kind TEXT NOT NULL, position REAL NOT NULL,
        level INTEGER, title TEXT, collapsed INTEGER DEFAULT 0, card_type TEXT, front TEXT, hint TEXT,
        back TEXT, color TEXT DEFAULT 'default', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        deleted_at INTEGER
      );
    `);
    raw.prepare('INSERT INTO decks (id, title, created_at, updated_at, display_cfg) VALUES (?,?,?,?,?)').run(
      'd1', '旧集', 100, 200, JSON.stringify({
        chatgptImports: {
          convA: { cards: { m1: { cardId: 'c1', frontHash: 'h1' }, m2: 'c2' }, lastSyncedAt: 300 },
        },
        chatgptImport: { conversationId: 'convB', cards: { m3: 'c3' } },
      }),
    );
    for (const [id, front] of [['c1', '一'], ['c2', '二'], ['c3', '三']] as const) {
      raw.prepare(
        `INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at)
         VALUES (?,?, 'card', ?, 'note', ?, '', '', ?, ?)`,
      ).run(id, 'd1', 1, front, 100, 100);
    }
    raw.close();

    const db = openDb(file);
    const cols = (db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('source_id');
    expect(cols).toContain('source_ref');

    const sources = db.prepare('SELECT * FROM sources ORDER BY external_id').all() as {
      id: string; kind: string; external_id: string; url: string; title: string; created_at: number; updated_at: number;
    }[];
    expect(sources.map((s) => s.external_id)).toEqual(['convA', 'convB']);
    expect(sources.every((s) => s.kind === 'chatgpt')).toBe(true);
    const convA = sources[0];
    const convB = sources[1];
    expect(convA.url).toBe('https://chatgpt.com/c/convA');
    expect(convA.title).toBe('ChatGPT 对话');
    expect(convA.created_at).toBe(300);
    expect(convA.updated_at).toBe(300);
    expect(convB.url).toBe('https://chatgpt.com/c/convB');
    expect(convB.updated_at).toBe(200); // 无 lastSyncedAt 时退回 deck.updated_at

    expect(db.prepare('SELECT id, source_id, source_ref FROM items ORDER BY id').all()).toEqual([
      { id: 'c1', source_id: convA.id, source_ref: 'm1' },
      { id: 'c2', source_id: convA.id, source_ref: 'm2' },
      { id: 'c3', source_id: convB.id, source_ref: 'm3' },
    ]);

    // 幂等：已有 source_id 不被覆盖；缺失的会补回；sources 不重复建
    db.prepare(
      "INSERT INTO sources (id, kind, external_id, url, title, created_at, updated_at) VALUES ('manual','url',NULL,'https://example.com','手填',1,1)",
    ).run();
    db.prepare('UPDATE items SET source_id = ?, source_ref = ? WHERE id = ?').run('manual', 'keep', 'c2');
    db.prepare('UPDATE items SET source_id = NULL, source_ref = NULL WHERE id = ?').run('c1');
    db.close();

    const db2 = openDb(file);
    expect(db2.prepare('SELECT COUNT(*) AS c FROM sources').get()).toEqual({ c: 3 });
    expect(db2.prepare('SELECT source_id, source_ref FROM items WHERE id = ?').get('c1'))
      .toEqual({ source_id: convA.id, source_ref: 'm1' });
    expect(db2.prepare('SELECT source_id, source_ref FROM items WHERE id = ?').get('c2'))
      .toEqual({ source_id: 'manual', source_ref: 'keep' });
    db2.close();
    fs.rmSync(dir, { recursive: true });
  });
});

describe('POST /api/import/chatgpt 来源绑定', () => {
  it('传入带 bnki_msg 的 url 与 title：存干净链接与真实标题，卡片带 source.ref，重复导入复用同一条来源', async () => {
    const h = await harness();
    const deck = await newDeck(h, '导入集');
    await importChatgpt(h, deck.id, {
      url: 'https://chatgpt.com/c/conv-x?bnki_msg=a0',
      title: '进程调度讨论',
    });

    const sources = sourceRows(h.ctx);
    expect(sources).toHaveLength(1);
    expect(sources[0].kind).toBe('chatgpt');
    expect(sources[0].externalId).toBe('conv-x');
    expect(sources[0].url).toBe('https://chatgpt.com/c/conv-x');
    expect(sources[0].title).toBe('进程调度讨论');

    const items = await deckItems(h, deck.id);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.kind).toBe('card');
      const card = item as CardItem;
      expect(card.source).toEqual({
        id: sources[0].id,
        kind: 'chatgpt',
        url: 'https://chatgpt.com/c/conv-x',
        title: '进程调度讨论',
        ref: expect.any(String),
      });
    }
    expect(items.map((i) => (i as CardItem).source?.ref)).toEqual(['a0', 'a1']);

    // 重复导入：复用同一条 sources，不重复建行；标题可更新
    await importChatgpt(h, deck.id, { url: 'https://chatgpt.com/c/conv-x', title: '新标题' });
    const again = sourceRows(h.ctx);
    expect(again).toHaveLength(1);
    expect(again[0].id).toBe(sources[0].id);
    expect(again[0].title).toBe('新标题');
    expect(again[0].updatedAt).toBe(T);

    const items2 = await deckItems(h, deck.id);
    expect(items2).toHaveLength(2);
    expect(items2.map((i) => (i as CardItem).source?.id)).toEqual([sources[0].id, sources[0].id]);
    expect(items2.map((i) => (i as CardItem).source?.ref)).toEqual(['a0', 'a1']);
  });

  it('未传 url/title 时用默认链接与对话标题', async () => {
    const h = await harness();
    const deck = await newDeck(h, '默认集');
    await importChatgpt(h, deck.id, {
      conversation: { conversation_id: 'conv-y', title: '对话标题', messages: conversation(['答']).messages },
    });
    const sources = sourceRows(h.ctx);
    expect(sources).toHaveLength(1);
    expect(sources[0].url).toBe('https://chatgpt.com/c/conv-y');
    expect(sources[0].title).toBe('对话标题');
    const items = await deckItems(h, deck.id);
    expect((items[0] as CardItem).source?.ref).toBe('a0');
  });
});

describe('GET /api/decks/:id/sources', () => {
  it('返回 cardCount 与 lastSyncedAt；删除/移动卡片实时变化，跨 Deck 移动不丢来源', async () => {
    const h = await harness();
    const deck1 = await newDeck(h, '来源集');
    const deck2 = await newDeck(h, '目标集');
    await importChatgpt(h, deck1.id);
    const sourceId = sourceRows(h.ctx)[0].id;

    const list1 = await deckSources(h, deck1.id);
    expect(list1).toHaveLength(1);
    expect(list1[0]).toMatchObject({ id: sourceId, cardCount: 2, lastSyncedAt: T });

    const items = await deckItems(h, deck1.id);
    const firstId = items[0].id;
    expect((await post(h, '/api/items/delete', { ids: [firstId] })).status).toBe(200);
    expect((await deckSources(h, deck1.id))[0].cardCount).toBe(1);

    const secondId = items[1].id;
    expect((await post(h, '/api/items/move', { ids: [secondId], afterId: null, deckId: deck2.id })).status).toBe(200);
    expect(await deckSources(h, deck1.id)).toEqual([]);

    const moved = await deckItems(h, deck2.id);
    expect(moved).toHaveLength(1);
    expect((moved[0] as CardItem).source?.id).toBe(sourceId);
    expect((moved[0] as CardItem).source?.ref).toBe('a1');

    const list2 = await deckSources(h, deck2.id);
    expect(list2).toHaveLength(1);
    expect(list2[0]).toMatchObject({ id: sourceId, cardCount: 1 });
  });

  it('卡片集不存在或已删除时 404', async () => {
    const h = await harness();
    expect((await get(h, '/api/decks/nope/sources')).status).toBe(404);
    const deck = await newDeck(h, '删掉的集');
    expect((await call(h, 'DELETE', `/api/decks/${deck.id}`)).status).toBe(200);
    expect((await get(h, `/api/decks/${deck.id}/sources`)).status).toBe(404);
  });

  it('普通 URL 来源与 ChatGPT 来源都统计，按 updatedAt DESC 排序', async () => {
    const h = await harness();
    const deck = await newDeck(h, '混合集');
    const plain = await addCard(h, deck.id, { sourceUrl: 'https://example.com/a' });
    await addCard(h, deck.id, { sourceUrl: 'https://chatgpt.com/c/conv-zeta', sourceTitle: '对话' });
    expect(plain.source?.kind).toBe('url');
    const list = await deckSources(h, deck.id);
    expect(list).toHaveLength(2);
    expect(list.map((s) => s.kind).sort()).toEqual(['chatgpt', 'url']);
    expect(list.every((s) => s.cardCount === 1)).toBe(true);
    expect(list.map((s) => s.lastSyncedAt)).toEqual([null, null]);
    for (let i = 1; i < list.length; i++) expect(list[i - 1].updatedAt).toBeGreaterThanOrEqual(list[i].updatedAt);
  });
});

describe('PATCH /api/sources/:id', () => {
  it('修改标题/链接后关联卡片重新读取立刻反映新值', async () => {
    const h = await harness();
    const deck = await newDeck(h, '改来源集');
    const card = await addCard(h, deck.id, {
      sourceUrl: 'https://chatgpt.com/c/conv-old',
      sourceTitle: '旧标题',
      sourceRef: 'm9',
    });
    const sourceId = card.source!.id;

    const r = await patch<Source>(h, `/api/sources/${sourceId}`, {
      title: '  新标题  ',
      url: 'https://chatgpt.com/c/conv-new?bnki_msg=m9',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: sourceId, kind: 'chatgpt', externalId: 'conv-new',
      url: 'https://chatgpt.com/c/conv-new', title: '新标题', updatedAt: T,
    });

    const items = await deckItems(h, deck.id);
    expect((items[0] as CardItem).source).toEqual({
      id: sourceId,
      kind: 'chatgpt',
      url: 'https://chatgpt.com/c/conv-new',
      title: '新标题',
      ref: 'm9',
    });
  });

  it('普通 URL 来源可改标题与链接；空链接 400；来源不存在 404', async () => {
    const h = await harness();
    const deck = await newDeck(h, '普通来源集');
    const card = await addCard(h, deck.id, { sourceUrl: 'https://example.com/old' });
    const sourceId = card.source!.id;

    const r = await patch<Source>(h, `/api/sources/${sourceId}`, { title: '示例', url: 'https://example.com/new' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ kind: 'url', externalId: null, url: 'https://example.com/new', title: '示例' });

    expect((await patch(h, `/api/sources/${sourceId}`, { url: '   ' })).status).toBe(400);
    expect((await patch(h, '/api/sources/nope', { title: 'x' })).status).toBe(404);
  });
});

describe('POST/PATCH/duplicate 卡片来源', () => {
  it('手动设置普通 URL 来源：清洗链接、复用同一条来源', async () => {
    const h = await harness();
    const deck = await newDeck(h, '手填集');
    const c1 = await addCard(h, deck.id, {
      sourceUrl: 'https://example.com/page?bnki_msg=x',
      sourceTitle: '示例页面',
      sourceRef: 'r1',
    });
    expect(c1.source).toEqual({
      id: expect.any(String), kind: 'url', url: 'https://example.com/page', title: '示例页面', ref: 'r1',
    });
    const c2 = await addCard(h, deck.id, { sourceUrl: 'https://example.com/page', sourceTitle: '示例页面' });
    expect(c2.source?.id).toBe(c1.source!.id);
    expect(sourceRows(h.ctx)).toHaveLength(1);
  });

  it('手动设置 ChatGPT 来源并可按 sourceId 复用；无效 sourceId 400', async () => {
    const h = await harness();
    const deck = await newDeck(h, '对话集');
    const c1 = await addCard(h, deck.id, {
      sourceUrl: 'https://chatgpt.com/c/conv-manual',
      sourceTitle: '手动对话',
      sourceRef: 'm1',
    });
    expect(c1.source).toMatchObject({
      kind: 'chatgpt', url: 'https://chatgpt.com/c/conv-manual', title: '手动对话', ref: 'm1',
    });
    const c2 = await addCard(h, deck.id, { sourceId: c1.source!.id, sourceRef: 'm2' });
    expect(c2.source?.id).toBe(c1.source!.id);
    expect(c2.source?.ref).toBe('m2');

    const bad = await post(h, '/api/items', { deckId: deck.id, kind: 'card', sourceId: 'nope' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('来源不存在');
  });

  it('PATCH 清空来源会同时清空 source_ref；换来源未传 sourceRef 时清空旧锚点', async () => {
    const h = await harness();
    const deck = await newDeck(h, '清空集');
    const card = await addCard(h, deck.id, {
      sourceUrl: 'https://chatgpt.com/c/conv-a',
      sourceRef: 'm1',
    });
    expect(card.source?.ref).toBe('m1');

    const cleared = await patch<CardItem>(h, `/api/items/${card.id}`, { sourceUrl: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.source).toBeNull();
    const row = h.ctx.db.prepare('SELECT source_id, source_ref FROM items WHERE id = ?').get(card.id) as
      { source_id: string | null; source_ref: string | null };
    expect(row).toEqual({ source_id: null, source_ref: null });

    const withSource = await patch<CardItem>(h, `/api/items/${card.id}`, {
      sourceUrl: 'https://chatgpt.com/c/conv-b',
      sourceRef: 'm2',
    });
    expect(withSource.body.source?.ref).toBe('m2');

    const switched = await patch<CardItem>(h, `/api/items/${card.id}`, {
      sourceUrl: 'https://chatgpt.com/c/conv-c',
    });
    expect(switched.body.source?.url).toBe('https://chatgpt.com/c/conv-c');
    expect(switched.body.source?.ref).toBeNull();

    const clearedById = await patch<CardItem>(h, `/api/items/${card.id}`, { sourceId: null });
    expect(clearedById.body.source).toBeNull();
  });

  it('复制卡片保留 source_id 与 source_ref', async () => {
    const h = await harness();
    const deck = await newDeck(h, '复制集');
    const card = await addCard(h, deck.id, {
      sourceUrl: 'https://chatgpt.com/c/conv-dup',
      sourceTitle: '复制对话',
      sourceRef: 'm7',
    });
    const dup = await post<CardItem>(h, `/api/items/${card.id}/duplicate`);
    expect(dup.status).toBe(200);
    expect(dup.body.id).not.toBe(card.id);
    expect(dup.body.source).toEqual(card.source);

    const sources = await deckSources(h, deck.id);
    expect(sources).toHaveLength(1);
    expect(sources[0].cardCount).toBe(2);
  });

  it('学习会话返回的卡片也带 source', async () => {
    const h = await harness();
    const deck = await newDeck(h, '学习集');
    await addCard(h, deck.id, {
      sourceUrl: 'https://chatgpt.com/c/conv-study',
      sourceTitle: '学习对话',
      sourceRef: 'm3',
    });
    const r = await post<{ cards: CardItem[] }>(h, `/api/study/${deck.id}/session`, { content: 'all' });
    expect(r.status).toBe(200);
    expect(r.body.cards).toHaveLength(1);
    expect(r.body.cards[0].source).toMatchObject({
      kind: 'chatgpt', url: 'https://chatgpt.com/c/conv-study', title: '学习对话', ref: 'm3',
    });
  });
});
