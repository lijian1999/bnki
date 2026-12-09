// SQLite 打开与建表（design.md §4）。所有表结构只在这里定义。
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { plainText } from '@bnki/shared/markdown';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL DEFAULT 'url',
  external_id TEXT,
  url         TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS sources_kind_ext ON sources(kind, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS folders (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  position    REAL NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS decks (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  folder_id     TEXT REFERENCES folders(id) ON DELETE SET NULL,
  cover         TEXT,
  pinned_at     INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  opened_at     INTEGER,
  studied_at    INTEGER,
  deleted_at    INTEGER,
  study_cfg     TEXT NOT NULL DEFAULT '{}',
  display_cfg   TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS items (
  id          TEXT PRIMARY KEY,
  deck_id     TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('section','card')),
  position    REAL NOT NULL,
  level       INTEGER,
  title       TEXT,
  collapsed   INTEGER DEFAULT 0,
  card_type   TEXT,
  front       TEXT,
  hint        TEXT,
  back        TEXT,
  color       TEXT DEFAULT 'default',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER,
  source_id   TEXT REFERENCES sources(id) ON DELETE SET NULL,
  source_ref  TEXT
);
CREATE INDEX IF NOT EXISTS items_deck_pos ON items(deck_id, position);

CREATE TABLE IF NOT EXISTS card_states (
  card_id        TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  state          INTEGER NOT NULL,
  due            INTEGER,
  stability      REAL,
  difficulty     REAL,
  elapsed_days   REAL,
  scheduled_days REAL,
  learning_steps INTEGER DEFAULT 0,
  reps           INTEGER DEFAULT 0,
  lapses         INTEGER DEFAULT 0,
  last_review    INTEGER,
  mastered       INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS card_states_due ON card_states(due);

CREATE TABLE IF NOT EXISTS review_logs (
  id          INTEGER PRIMARY KEY,
  card_id     TEXT NOT NULL,
  deck_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  rating      INTEGER,
  state       INTEGER,
  due         INTEGER,
  stability   REAL,
  difficulty  REAL,
  elapsed_days REAL,
  scheduled_days REAL,
  reviewed_at INTEGER NOT NULL,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS review_logs_time ON review_logs(reviewed_at);

CREATE TABLE IF NOT EXISTS edit_logs (
  id        INTEGER PRIMARY KEY,
  card_id   TEXT NOT NULL,
  action    TEXT NOT NULL,
  at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS edit_logs_time ON edit_logs(at);

CREATE TABLE IF NOT EXISTS media (
  hash       TEXT PRIMARY KEY,
  path       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- 全文搜索：text 是卡片正面、提示、背面去掉 Markdown 标记后的文本，key 是 text 去掉全部空白（搜索匹配 key，
-- 这样挖空、换行两侧补的空格不影响中文连续匹配）；rowid 对应 items.rowid
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, key, tokenize = 'trigram');
CREATE TRIGGER IF NOT EXISTS items_fts_ins AFTER INSERT ON items WHEN new.kind = 'card' BEGIN
  INSERT INTO items_fts (rowid, text, key) SELECT new.rowid, t, md_key(t) FROM (SELECT md_plain(new.front, new.hint, new.back) AS t);
END;
CREATE TRIGGER IF NOT EXISTS items_fts_upd AFTER UPDATE OF front, hint, back ON items WHEN new.kind = 'card' BEGIN
  DELETE FROM items_fts WHERE rowid = old.rowid;
  INSERT INTO items_fts (rowid, text, key) SELECT new.rowid, t, md_key(t) FROM (SELECT md_plain(new.front, new.hint, new.back) AS t);
END;
CREATE TRIGGER IF NOT EXISTS items_fts_del AFTER DELETE ON items BEGIN
  DELETE FROM items_fts WHERE rowid = old.rowid;
END;
`;

/** 打开（不存在就创建）数据库。file 为 ':memory:' 时用于测试。 */
export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // 触发器里用到，每个连接都要注册
  db.function('md_plain', { deterministic: true, varargs: true }, (...parts: unknown[]) =>
    parts.map((p) => plainText(typeof p === 'string' ? p : '')).filter(Boolean).join('\n'),
  );
  db.function('md_key', { deterministic: true }, (t: unknown) => String(t ?? '').replace(/\s+/g, ''));
  db.exec(SCHEMA);
  ensureSourceColumns(db);
  db.exec('CREATE INDEX IF NOT EXISTS items_source ON items(source_id) WHERE source_id IS NOT NULL;');
  backfillChatgptSources(db);
  // 旧库或索引不全时整体重建
  const n = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  if (n("SELECT COUNT(*) AS c FROM items WHERE kind = 'card'") !== n('SELECT COUNT(*) AS c FROM items_fts')) {
    db.transaction(() => {
      db.exec('DELETE FROM items_fts');
      db.exec(`INSERT INTO items_fts (rowid, text, key)
        SELECT r, t, md_key(t) FROM (SELECT rowid AS r, md_plain(front, hint, back) AS t FROM items WHERE kind = 'card')`);
    })();
  }
  return db;
}

/** 旧库补上 items.source_id / items.source_ref 两列。 */
function ensureSourceColumns(db: DB): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!cols.has('source_id')) {
    db.exec('ALTER TABLE items ADD COLUMN source_id TEXT REFERENCES sources(id) ON DELETE SET NULL');
  }
  if (!cols.has('source_ref')) db.exec('ALTER TABLE items ADD COLUMN source_ref TEXT');
}

type LegacyConvMeta = { cards?: Record<string, unknown>; lastSyncedAt?: number | null };

/** 存量数据幂等回填：把 decks.display_cfg 里的 ChatGPT 导入映射转成 sources 与 items.source_id/source_ref。 */
function backfillChatgptSources(db: DB): void {
  const decks = db.prepare('SELECT id, display_cfg, updated_at FROM decks').all() as {
    id: string; display_cfg: string; updated_at: number;
  }[];
  if (decks.length === 0) return;
  const findSource = db.prepare("SELECT id FROM sources WHERE kind = 'chatgpt' AND external_id = ?");
  const insertSource = db.prepare(
    `INSERT INTO sources (id, kind, external_id, url, title, created_at, updated_at)
     VALUES (?, 'chatgpt', ?, ?, 'ChatGPT 对话', ?, ?)`,
  );
  const backfillCard = db.prepare(
    "UPDATE items SET source_id = ?, source_ref = ? WHERE id = ? AND kind = 'card' AND source_id IS NULL",
  );
  db.transaction(() => {
    for (const deck of decks) {
      let cfg: Record<string, unknown>;
      try {
        cfg = typeof deck.display_cfg === 'string' && deck.display_cfg ? JSON.parse(deck.display_cfg) : {};
      } catch {
        continue;
      }
      if (!cfg || typeof cfg !== 'object') continue;
      const imports = cfg.chatgptImports && typeof cfg.chatgptImports === 'object'
        ? (cfg.chatgptImports as Record<string, LegacyConvMeta>)
        : {};
      const legacy = cfg.chatgptImport && typeof cfg.chatgptImport === 'object'
        ? (cfg.chatgptImport as { conversationId?: unknown; cards?: Record<string, unknown> })
        : undefined;
      const convs: { conversationId: string; meta: LegacyConvMeta }[] = [];
      for (const [conversationId, meta] of Object.entries(imports)) {
        if (typeof conversationId === 'string' && conversationId) convs.push({ conversationId, meta: meta ?? {} });
      }
      if (
        legacy &&
        typeof legacy.conversationId === 'string' &&
        legacy.conversationId &&
        !Object.prototype.hasOwnProperty.call(imports, legacy.conversationId)
      ) {
        convs.push({ conversationId: legacy.conversationId, meta: { cards: legacy.cards ?? {} } });
      }
      for (const { conversationId, meta } of convs) {
        let sourceId = (findSource.get(conversationId) as { id: string } | undefined)?.id;
        if (!sourceId) {
          sourceId = randomUUID();
          const at = meta?.lastSyncedAt || deck.updated_at || Date.now();
          insertSource.run(sourceId, conversationId, `https://chatgpt.com/c/${conversationId}`, at, at);
        }
        const cards = meta?.cards && typeof meta.cards === 'object' ? meta.cards : {};
        for (const [messageId, entry] of Object.entries(cards)) {
          const cardId = typeof entry === 'string' ? entry : (entry as { cardId?: unknown } | null)?.cardId;
          if (typeof cardId !== 'string' || !cardId) continue;
          backfillCard.run(sourceId, messageId, cardId);
        }
      }
    }
  })();
}
