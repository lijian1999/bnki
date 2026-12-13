import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { buildApp } from '../app';
import { renderMarkdown } from '@bnki/shared/markdown';
import type { Ctx } from '../app';
import type { ChatgptAnalyzeResult } from '@bnki/shared';

let tmpDir: string;
let app: any;
let ctx: Ctx;

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bnki-chatgpt-'));
  ({ app, ctx } = await buildApp({ dataDir: tmpDir, memory: true, now: () => 1_700_000_000_000 }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
  fs.rmSync(tmpDir, { recursive: true });
});

function insertDeck(title = 'Docker'): string {
  const id = 'deck1';
  ctx.db.prepare(`INSERT INTO decks (id, title, description, created_at, updated_at) VALUES (?, ?, '', ?, ?)`)
    .run(id, title, 1_700_000_000_000, 1_700_000_000_000);
  return id;
}

function conversation(answers: string[]): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  let i = 0;
  for (const answer of answers) {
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
    i++;
  }
  return { conversation_id: 'conv-test', messages };
}

const DIAGRAM = `<box border radius="lg" padding={3} gap={2}>
  <text color="secondary" weight="medium" size="xs">运行关系示意</text>
  <box background="surface-secondary" radius="md" padding={3} gap={2} align="center">
    <box background="surface" border radius="md" padding={3} width="85%" align="center" gap={1}>
      **宿主机终端**

      <text size="xs" color="secondary">输入 docker run -it ubuntu bash</text>
    </box>
    <icon name="arrow-down-up" color="secondary" size="lg"/>
    <box border={{size:2,color:"info"}} radius="md" padding={3} width="100%" align="center" gap={2}>
      <text weight="medium">Docker 容器</text>
      <box background="surface-secondary" radius="md" padding={3} width="85%" align="center" gap={1}>
        **Bash 进程**

        <badge color="info">容器主进程 PID 1</badge>
      </box>
    </box>
  </box>
  <caption>当前终端连接到容器内的 Bash，不代表容器本身就是一个终端。</caption>
</box>`;

const CHOICE = `<box gap={2}>
  <radio-group direction="col" value={answer} onChange={setAnswer}>
    <radio value="a">A. 只关闭 Bash，容器仍然运行。</radio>
    <radio value="b">B. Bash 退出，同时容器停止运行。</radio>
  </radio-group>
  <row justify="end">
    <button onClick={()=>GenUI.issueNewTurn("x")}>提交答案</button>
  </row>
</box>`;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;
const PNG_HASH = createHash('sha256').update(PNG).digest('hex').slice(0, 16);

/** 卡片 Markdown 里的组件引用：封面路径 + 组件哈希。 */
function widgetRefs(front: string): { cover: string; hash: string }[] {
  return [...front.matchAll(/!\[[^\]]*\]\((media\/[^)\s]+)#widget=([0-9a-f]{16})\)/g)].map((m) => ({
    cover: m[1],
    hash: m[2],
  }));
}

/** 读取落盘的组件档案。 */
function readWidget(hash: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(tmpDir, 'media', `${hash}.widget.json`), 'utf8')) as Record<string, unknown>;
}

/** media 目录里的文件名列表。 */
function mediaFiles(): string[] {
  return fs.readdirSync(path.join(tmpDir, 'media'));
}

const MARKDOWN = `## 一、标题

**加粗** 和 \`行内代码\`。

- 列表项 1
- 列表项 2

| 命令 | 效果 |
|---|---|
| \`docker ps\` | 查看容器 |

\`\`\`bash
docker ps
\`\`\`

${DIAGRAM}

${CHOICE}`;

describe('POST /api/import/chatgpt', () => {
  it('带网页截图导入：图示用截图当组件封面，不再重画', async () => {
    const deckId = insertDeck();
    const conv = conversation([DIAGRAM]);
    const messageId = 'a0';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conv,
        images: [{ messageId, domIndex: 0, type: 'component', dataUrl: PNG_DATA_URL }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 1, fallback: 0, widgets: 1, mismatch: 0 });

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const ref = widgetRefs(front)[0];
    expect(ref).toBeTruthy();
    // 截图直接当封面，后面挂上组件哈希
    expect(ref.cover).toBe(`media/${PNG_HASH}.png`);
    expect(front).not.toMatch(/!\[\]\(media\/[0-9a-f]{16}\.svg\)/); // 不会再画一份 SVG 兜底

    // 组件档案跟着媒体一起落到 media/，media 表里图片和档案各记一行
    expect(fs.existsSync(path.join(tmpDir, 'media', `${ref.hash}.widget.json`))).toBe(true);
    const media = ctx.db.prepare('SELECT * FROM media ORDER BY mime').all() as any[];
    expect(media.length).toBe(2);
    const pngRow = media.find((m) => m.mime === 'image/png');
    const jsonRow = media.find((m) => m.mime === 'application/json');
    expect(pngRow.path).toBe(`media/${PNG_HASH}.png`);
    expect(jsonRow.path).toBe(`media/${ref.hash}.widget.json`);
    expect(fs.existsSync(path.join(tmpDir, pngRow.path))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, jsonRow.path))).toBe(true);

    const payload = readWidget(ref.hash);
    expect(payload.version).toBe(1);
    expect(payload.kind).toBe('static'); // 纯图示，没有 useState 也没有事件
    expect((payload.source as string).startsWith('<box')).toBe(true);
    expect(payload.tags).toContain('box');
  });

  it('块公式转成 $$…$$，不截图', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation(['公式如下：\n\n\\[\nP=(2,0,0)\n\\]\n\n结束。']),
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('$$');
    expect(front).toContain('P=(2,0,0)');
    expect(front).not.toContain('\\[');
    expect(front).not.toMatch(/media\//);
    expect(front).toContain('结束。');
  });

  it('行内公式转成 $…$，保持行内', async () => {
    const deckId = insertDeck();
    const text = '先看块公式：\n\n\\[\nT_{map}(t)\n\\]\n\n这里的 \\(T\\) 是变换矩阵，\\(t\\) 是时刻。';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('$$\nT_{map}(t)\n$$');
    expect(front).toContain('这里的 $T$ 是变换矩阵，$t$ 是时刻。');
    expect(front).not.toContain('\\(');
    expect(front).not.toMatch(/media\//);
  });

  it('Link 组件变成 Markdown 链接', async () => {
    const deckId = insertDeck();
    const text = '打开 <Link url="https://wiki.ros.org/tf/Tutorials" title="ROS 1 官方 tf 教程"/>。';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('[ROS 1 官方 tf 教程](https://wiki.ros.org/tf/Tutorials)');
    expect(front).not.toContain('<Link');
  });

  it('WritingBlock 采集不到时保留正文', async () => {
    const deckId = insertDeck();
    const text = '<WritingBlock id="58321" variant="standard"># 学习主题\n\n我的背景：计算机专业硕士。</WritingBlock>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 1 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('学习主题');
    expect(front).toContain('计算机专业硕士');
    expect(front).not.toMatch(/media\//);
  });

  it('FileCite 引用标记不当作图示', async () => {
    const deckId = insertDeck();
    const text = '教程还说明，Scout Mini 提供里程计。<FileCite ref="turn0file0" line_range_start={97} line_range_end={108}/>\n\n但资料没有明确给出 LiDAR 坐标系。';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('〔引用〕');
    expect(front).not.toContain('FileCite');
    expect(front).not.toMatch(/media\//);
  });

  it('表格单元格里的徽章保持行内，不破坏表格', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const text = '| 你的理解 | 判断 |\n|---|---|\n| 外参固定 | <badge color="success">基本正确</badge> |';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'badge', dataUrl }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 1, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    // 表格行必须完整：徽章图片嵌在单元格里，而不是被切成独立块
    expect(front).toContain('| 外参固定 | ![](media/');
    expect(front).toContain('|');
    expect(front.split('\n').filter((l: string) => l.includes('media/')).length).toBe(1);
  });

  it('徽章采集不到时退化成文字，仍在行内', async () => {
    const deckId = insertDeck();
    const text = '| 判断 |\n|---|\n| <badge color="warning">需要修正</badge> |';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('| 需要修正 |');
    expect(front).not.toMatch(/media\//);
  });

  it('mermaid 代码块用截图替换', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const text = '管理模型：\n\n```mermaid\nflowchart TD\n    A --> B\n```\n\n注意：退出 Bash 是进程层面的操作。';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'mermaid', dataUrl }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 1, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toMatch(/!\[\]\(media\/[0-9a-f]{16}\.png\)/);
    expect(front).not.toContain('flowchart TD');
    expect(front).toContain('注意：退出 Bash 是进程层面的操作。');
  });

  it('mermaid 采集不到时保留源码', async () => {
    const deckId = insertDeck();
    const text = '```mermaid\nflowchart TD\n    A --> B\n```';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('flowchart TD');
  });

  it('每条 AI 回答一张笔记卡，Markdown 保留，可离线图示存成组件并自动生成封面', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([MARKDOWN]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 0, widgets: 1, mismatch: 0 });

    const items = ctx.db.prepare(`SELECT * FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(items.length).toBe(1);
    expect(items[0].card_type).toBe('note');
    const front: string = items[0].front;

    // 文字格式保留
    expect(front).toContain('## 一、标题');
    expect(front).toContain('**加粗**');
    expect(front).toContain('`行内代码`');
    expect(front).toContain('- 列表项 1');
    expect(front).toContain('| 命令 | 效果 |');
    expect(front).toContain('```bash\ndocker ps\n```');

    // 采集不到：不再退化成一团乱文字，整块存成组件，服务端自动生成静态 SVG 封面
    const refs = widgetRefs(front);
    expect(refs.length).toBe(1);
    expect(refs[0].cover).toMatch(/^media\/[0-9a-f]{16}\.svg$/);
    const payload = readWidget(refs[0].hash);
    expect(payload.kind).toBe('static');
    expect((payload.source as string).startsWith('<box')).toBe(true);
    // 原来靠退化文字保留的内容全在组件源码里，一个子都没丢
    const source = payload.source as string;
    expect(source).toContain('运行关系示意');
    expect(source).toContain('宿主机终端');
    expect(source).toContain('Docker 容器');
    expect(source).toContain('Bash 进程');
    expect(source).toContain('容器主进程 PID 1');
    expect(source).toContain('当前终端连接到容器内的 Bash');
    expect(payload.tags).toContain('box');
    expect(payload.tags).toContain('caption');

    // 选择题保留静态文字
    expect(front).toContain('A. 只关闭 Bash，容器仍然运行。');
    expect(front).toContain('B. Bash 退出，同时容器停止运行。');
    expect(front).toContain('提交答案');
    expect(front).not.toContain('<box');
    expect(front).not.toContain('<radio');
    expect(front).not.toContain('<button');
    expect(front).not.toContain('{@body');

    // 只多了一个组件档案和一个自动生成的封面图
    expect(mediaFiles().filter((f) => f.endsWith('.widget.json')).length).toBe(1);
    expect(mediaFiles().filter((f) => f.endsWith('.svg')).length).toBe(1);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as any).toEqual({ n: 2 });
  });

  it('截图数和视觉节点数不一致时报告 mismatch', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    // 两个视觉节点：可离线的 box（自己会保证有封面）+ 必须靠截图的三档 chart，只给一张截图
    const text = '<box gap={1}>甲</box>\n\n<chart type="bar">乙</chart>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'component', dataUrl }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mismatch).toBe(1);
    expect(body.issues.length).toBe(1);
    expect(body.issues[0].visualNodes).toBe(2);
    expect(body.issues[0].componentImages).toBe(1);
    // 可离线的 box 用上了那张截图，三档的 chart 退化成本身文字，内容不丢
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(widgetRefs(front).length).toBe(1);
    expect(front).toContain('乙');
  });

  it('视觉节点按文档顺序消费截图，不看类型名', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    // AsyncImage 在网页里渲染成 box：类型名对不上，但顺序对得上
    const text = '<box gap={1}>甲</box>\n\n<AsyncImage query="robot" aspectRatio="16:9"/>\n\n<box gap={1}>乙</box>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [
          { messageId: 'a0', domIndex: 0, type: 'component', dataUrl },
          { messageId: 'a0', domIndex: 1, type: 'component', dataUrl },
          { messageId: 'a0', domIndex: 2, type: 'component', dataUrl },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mismatch).toBe(0);
    expect(body.fallback).toBe(0);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front.match(/!\[[^\]]*\]\(media\//g)?.length).toBe(3);
    expect(front).not.toContain('〔图示未采集〕');
  });

  it('多条回答按顺序建卡', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation(['第一段', '第二段']) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().cards).toBe(2);
    const items = ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(items.map((i) => i.front)).toEqual(['第一段', '第二段']);
  });

  it('重复导入不重复建卡，内容没变就不写库', async () => {
    const deckId = insertDeck();
    const conv = conversation([MARKDOWN]);
    const first = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(first.statusCode).toBe(200);
    const before = ctx.db.prepare(`SELECT id, front, updated_at FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any;
    const second = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ cards: 1, media: 0, fallback: 0, widgets: 1 });

    const items = ctx.db.prepare(`SELECT id, front, updated_at FROM items WHERE deck_id = ? AND kind = 'card'`).all(deckId) as any[];
    expect(items.length).toBe(1);
    expect(items[0].id).toBe(before.id);
    expect(items[0].front).toBe(before.front);
    expect(items[0].updated_at).toBe(before.updated_at);
    // 组件档案 + 自动封面，第二次导入不会多出新文件
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as any).toEqual({ n: 2 });
    expect(mediaFiles().filter((f) => f.endsWith('.widget.json')).length).toBe(1);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM edit_logs WHERE action = ?').get('update') as any).toEqual({ n: 0 });
  });

  it('重复导入不覆盖用户改过的卡片', async () => {
    const deckId = insertDeck();
    const conv = conversation([MARKDOWN]);
    const first = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(first.statusCode).toBe(200);
    const card = ctx.db.prepare(`SELECT id FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any;
    ctx.db.prepare('UPDATE items SET front = ? WHERE id = ?').run('用户改过的内容', card.id);

    const second = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    const after = ctx.db.prepare(`SELECT front FROM items WHERE id = ?`).get(card.id) as any;
    expect(after.front).toBe('用户改过的内容');
  });

  it('相同提问不查重，每条回答各建一张卡', async () => {
    const deckId = insertDeck();
    const conv = {
      conversation_id: 'conv-dup',
      messages: [
        { id: 'u1', author: { role: 'user' }, content: { content_type: 'text', parts: ['同一个问题'] } },
        { id: 'a1', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['第一个回答'] } },
        { id: 'u2', author: { role: 'user' }, content: { content_type: 'text', parts: ['同一个问题？'] } },
        { id: 'a2', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['第二个回答'] } },
      ],
    };
    const res = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(res.statusCode).toBe(200);
    expect(res.json().cards).toBe(2);
    const items = ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(items.map((i) => i.front)).toEqual(['第一个回答', '第二个回答']);
  });

  it('{@body 初始化代码之前的正文不会被丢掉', async () => {
    const deckId = insertDeck();
    const content = `## 一、标题

正文第一段。

{@body const [answer,setAnswer] = DIL.useState("b")}
<box gap={2}>
  <radio-group direction="col">
    <radio value="a">A. 选项一</radio>
    <radio value="b">B. 选项二</radio>
  </radio-group>
  <button>提交答案</button>
</box>

结尾。`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([content]) },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('## 一、标题');
    expect(front).toContain('正文第一段。');
    expect(front).toContain('A. 选项一');
    expect(front).toContain('B. 选项二');
    expect(front).toContain('提交答案');
    expect(front).toContain('结尾。');
    expect(front).not.toContain('{@body');
  });

  it('Cite 保留成灰色占位文字', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation(['参考 <Cite refs={["1"]}/> 的说法。']) },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('〔引用〕');
    expect(front).not.toContain('<Cite');
  });

  it('代码块和行内代码里的尖括号占位符不会被误判成 DIL 标签', async () => {
    const deckId = insertDeck();
    const text = `### 命令格式

\`\`\`bash
rosbag info [选项] <bag文件路径>
docker cp [选项] <容器名>:<容器内文件路径> <Mac本地路径>
\`\`\`

| 部分 | 含义 |
|---|---|
| \`rosbag info\` | 查看数据包信息 |
| \`<bag文件路径>\` | 要查看的 \`.bag\` 文件 |
| \`<Mac本地路径>\` | 文件要保存到的位置 |
| \`<box>\` | 示例标签字面量 |`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 0, fallback: 0, mismatch: 0 });
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('rosbag info [选项] <bag文件路径>');
    expect(front).toContain('<Mac本地路径>');
    expect(front).toContain('| `<bag文件路径>` | 要查看的 `.bag` 文件 |');
    expect(front).toContain('| `<Mac本地路径>` | 文件要保存到的位置 |');
    expect(front).toContain('| `<box>` | 示例标签字面量 |');
  });

  it('代码块占位符与正文未闭合尖括号不会吞掉后面的正文和图示', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const text = `### 2. info：查看

\`\`\`bash
rosbag info [选项] <bag文件路径>
\`\`\`

另外在 C++ 里写成 vector<int> 或输入 <bag_file>、比较 a < b > c 也不能吃掉后文。

### 3. play：回放

回放正文还在。

<box border radius="lg" padding={3}>推荐下一主题</box>`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'component', dataUrl }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 1, fallback: 0, mismatch: 0 });
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('rosbag info [选项] <bag文件路径>');
    expect(front).toContain('vector<int>');
    expect(front).toContain('<bag_file>');
    expect(front).toContain('a < b > c');
    expect(front).toContain('### 3. play：回放');
    expect(front).toContain('回放正文还在。');
    expect(front).toMatch(/!\[[^\]]*\]\(media\/[0-9a-f]{16}\.png#widget=[0-9a-f]{16}\)/);
  });

  it('多行 {@body} 与 {#each}/{#if} 驱动的选择题正确展开，不泄露模板代码', async () => {
    const deckId = insertDeck();
    const text = `## 最终验收：3 道题

{@body const [ans, setAns] = DIL.useState([null, null, null])
const questions = [
  {q:"你想录制 \`/scan\` 话题，应该执行哪条命令？",opts:["rosbag record -O lidar.bag /scan","rosbag info lidar.bag"],correct:0},
  {q:"录制一小时大约需要多少空间？",opts:["360 MB","3.6 GB"],correct:1}
]}
<box gap={2}>
  {#each questions as question,i}
    <box gap={1}>
      <row gap={2}>
        **第 {i+1} 题**
        <badge>{i===0?"录制":"数据量估算"}</badge>
      </row>
      <text>{question.q}</text>
      <radio-group>
        {#each question.opts as opt,j}
          <radio value={j}>{String.fromCharCode(65+j)}. {opt}</radio>
        {/each}
      </radio-group>
    </box>
    {#if i!==questions.length-1}
      <divider/>
    {/if}
  {/each}
  <button>提交三题答案</button>
</box>`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 0, fallback: 0, mismatch: 0 });
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('**第 1 题**');
    expect(front).toContain('录制');
    expect(front).toContain('你想录制 `/scan` 话题，应该执行哪条命令？');
    expect(front).toContain('A. rosbag record -O lidar.bag /scan');
    expect(front).toContain('B. rosbag info lidar.bag');
    expect(front).toContain('**第 2 题**');
    expect(front).toContain('数据量估算');
    expect(front).toContain('A. 360 MB');
    expect(front).toContain('B. 3.6 GB');
    expect(front).toContain('提交三题答案');
    expect(front).not.toContain('{@body');
    expect(front).not.toContain('{#each');
    expect(front).not.toContain('{#if');
    expect(front).not.toContain('correct:0');
  });

  it('未展开的模板指令泄露到正文时体检会报错', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation(['正文 {#each items as x} 泄露 {/each}']) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.issues.length).toBe(1);
    expect(body.issues[0].leftoverTags).toContain('{#each');
  });

  it('顶层 list / title / blockquote 等文字类组件直接转 Markdown，不当成未采集图示', async () => {
    const deckId = insertDeck();
    const text = `## 3. 实际操作流程

<list marker="number" connector="solid" gap={2}>
  <list-item>
    **进入 ROS 环境**

    确认驱动节点已经启动，并参考 <Link url="https://wiki.ros.org" title="官方文档"/>。
  </list-item>
  <list-item>
    **发现话题**

    执行 \`rostopic list\`，频率公式 \\(f = 1/T\\)。
  </list-item>
</list>

<title size="lg">补充提示</title>

<blockquote>
  硬件存在不代表话题已经注册。
</blockquote>`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 0, fallback: 0, mismatch: 0 });
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('1. **进入 ROS 环境**\n\n   确认驱动节点已经启动，并参考 [官方文档](https://wiki.ros.org)。');
    expect(front).toContain('2. **发现话题**\n\n   执行 `rostopic list`，频率公式 $f = 1/T$。');
    expect(front).not.toContain('\n    确认驱动节点'); // 不能残留 4 空格缩进变成代码块
    expect(front).toContain('补充提示');
    expect(front).toContain('> 硬件存在不代表话题已经注册。');
  });

  it('表格单元格里的转义竖线 \\| 与代码块里的竖线不误报 brokenTables', async () => {
    const deckId = insertDeck();
    const text = `| 符号 | 后一条命令的执行条件 |
|---|---|
| \`&&\` | 前一条命令成功（退出码为 0） |
| \`\\|\\|\` | 前一条命令失败（退出码非 0） |
| \`ps aux \\| grep lidar\` | 管道过滤 |

\`\`\`text
| a | b |
| c |
\`\`\``;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.issues).toEqual([]);
    expect(body.reports[0].brokenTables).toBe(0);
  });

  it('真正列数不一致的表格（含 \\\\| 后多出一列）仍会报 brokenTables', async () => {
    const deckId = insertDeck();
    const text = `| A | B |
|---|---|
| 1 \\\\| 2 | 3 |`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.issues.length).toBe(1);
    expect(body.issues[0].brokenTables).toBe(1);
  });

  it('卡片集不存在 → 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId: 'noexist', source: 'json', conversation: conversation(['x']) },
    });
    expect(res.statusCode).toBe(404);
  });

  it('没有 conversation → 400', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('没有 AI 回答 → 400', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: { conversation_id: 'x', messages: [] } },
    });
    expect(res.statusCode).toBe(400);
  });

  it('带网页截图的交互块：截图当封面 + .widget.json 组件档案', async () => {
    const deckId = insertDeck();
    const text = `先看这个交互块：

{@body const [committed,setCommitted]=DIL.useState(false)}
<card>
  <svg width="160" height="80" viewBox="0 0 160 80"><rect x="1" y="1" width="158" height="78" rx="8" fill="none" stroke="rgb(2,133,255)"/></svg>
  <button onClick={() => setCommitted(true)}>git commit</button>
</card>

结束。`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'component', dataUrl: PNG_DATA_URL }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.cards).toBe(1);
    expect(body.widgets).toBeGreaterThanOrEqual(1);
    expect(body.fallback).toBe(0);
    expect(body.mismatch).toBe(0);
    expect(body.issues).toEqual([]);

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const refs = widgetRefs(front);
    expect(refs.length).toBe(1);
    // 封面就是那张网页截图，后面挂着组件哈希
    expect(refs[0].cover).toBe(`media/${PNG_HASH}.png`);

    const widgetFile = path.join(tmpDir, 'media', `${refs[0].hash}.widget.json`);
    expect(fs.existsSync(widgetFile)).toBe(true);
    const payload = readWidget(refs[0].hash);
    expect(payload.version).toBe(1);
    expect(payload.kind).toBe('interactive');
    expect((payload.bodies as string[]).some((b) => b.includes('useState'))).toBe(true);
    expect((payload.source as string).startsWith('<card')).toBe(true);
    expect(payload.tags).toEqual(expect.arrayContaining(['card', 'button', 'svg']));
    expect(payload.messageId).toBe('a0');
    // 内容不再退化成文字
    expect((payload.source as string)).toContain('git commit');

    const get = await app.inject({ method: 'GET', url: `/media/${refs[0].hash}.widget.json` });
    expect(get.statusCode).toBe(200);
    expect(JSON.parse(get.body)).toEqual(payload);
  });

  it('纯 JSON 无截图：交互块与静态图示块都生成组件档案与 SVG 占位封面', async () => {
    const deckId = insertDeck();
    const text = `先看交互块：

<box gap={2}>
  <switch checked={on} onChange={setOn}/>
  <text>显示全部隐藏命令</text>
</box>

再看静态图示：

<box>
  <svg width="80" height="40" viewBox="0 0 80 40"><circle cx="40" cy="20" r="14" fill="rgba(2,133,255,0.15)" stroke="rgb(2,133,255)"/></svg>
</box>

结束。`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 0, fallback: 0, widgets: 2, mismatch: 0 });
    // 两个组件都没有网页截图、用的是占位封面，体检必须报出来
    expect(body.issues.length).toBe(1);
    expect(body.issues[0].placeholderCovers).toBe(2);

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const refs = widgetRefs(front);
    expect(refs.length).toBe(2);
    for (const ref of refs) expect(ref.cover).toMatch(/^media\/[0-9a-f]{16}\.svg$/);
    // Markdown 里只剩图片引用，没有残留的 DIL 标签
    expect(front).not.toMatch(/<(box|svg|button|circle|switch|text)\b/);
    expect(front).not.toContain('{@body');
    expect(front).toContain('先看交互块：');
    expect(front).toContain('结束。');

    expect(mediaFiles().filter((f) => f.endsWith('.widget.json')).length).toBe(2);
    expect(mediaFiles().filter((f) => f.endsWith('.svg')).length).toBe(2);
    const kinds = refs.map((r) => readWidget(r.hash).kind).sort();
    expect(kinds).toEqual(['interactive', 'static']);
    const interactive = readWidget(refs.find((r) => readWidget(r.hash).kind === 'interactive')!.hash);
    expect((interactive.source as string)).toContain('onChange');
    expect(interactive.tags).toEqual(expect.arrayContaining(['box', 'switch']));
    expect((interactive.bodies as string[])).toEqual([]); // 没带 {@body}，事件属性与 switch 已足够判定为交互
    const staticPayload = readWidget(refs.find((r) => readWidget(r.hash).kind === 'static')!.hash);
    expect(staticPayload.bodies).toEqual([]);
    expect(staticPayload.tags).toEqual(expect.arrayContaining(['box', 'svg']));
  });

  it('组件标题里的模板表达式被清洗掉，alt 也不再是原始模板', async () => {
    const deckId = insertDeck();
    const text = '<box><title>{item.cn} {item.en}</title><text>甲</text></box>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const refs = widgetRefs(front);
    expect(refs.length).toBe(1);
    const payload = readWidget(refs[0].hash);
    expect(payload.title as string).not.toContain('{');
    expect(payload.title).toBe('甲');
    // 卡片 alt 跟着标题走，同样不能残留 `{`
    const alt = front.match(/!\[([^\]]*)\]\(media\/[^)]*#widget=/)?.[1];
    expect(alt).toBeTruthy();
    expect(alt).not.toContain('{');
  });

  it('标题里的成对方括号原样保留在 alt 里，图片仍能正确解析', async () => {
    const deckId = insertDeck();
    const text = '<box><title>[A] 版本</title><text>甲</text></box>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    // 成对方括号不转义，alt 与 storedTitle 一致
    expect(front).toContain('![[A] 版本](media/');
    const hash = front.match(/#widget=([0-9a-f]{16})/)?.[1];
    expect(hash).toBeTruthy();
    expect(readWidget(hash!).title).toBe('[A] 版本');
    // 渲染成图片，alt 还原为 [A] 版本，而不是被解析成链接
    const html = renderMarkdown(front);
    expect(html).toContain('<img');
    expect(html).toContain('alt="[A] 版本"');
    expect(html).not.toContain('<a href="media/');
  });

  it('标题里的未闭合方括号在 alt 中去掉，避免图片被解析成链接', async () => {
    const deckId = insertDeck();
    const text = '<box><title>版本 [通道</title><text>甲</text></box>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('![版本 通道](media/');
    const html = renderMarkdown(front);
    expect(html).toContain('<img');
    expect(html).not.toContain('<a href="media/');
  });

  it('占位封面计入体检 issues，front 封面是 SVG', async () => {
    const deckId = insertDeck();
    const text = '<box gap={1}>甲</box>';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // mismatch 语义不变：组件确实用上了封面（占位 SVG），视觉节点数与封面数一致
    expect(body.mismatch).toBe(0);
    expect(body.issues.length).toBe(1);
    expect(body.issues[0].placeholderCovers).toBe(1);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const refs = widgetRefs(front);
    expect(refs.length).toBe(1);
    expect(refs[0].cover).toMatch(/^media\/[0-9a-f]{16}\.svg$/);
  });

  it('三档不可离线组件（chart）不转组件，继续走截图/退化逻辑', async () => {
    const deckId = insertDeck();
    const text = `下面的图需要联网：

<box gap={2}>
  <chart type="bar" series={["甲","乙"]}/>
  <text>数据来自设备</text>
</box>

结束。`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([text]), images: [] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.widgets).toBe(0);
    expect(body.fallback).toBe(1);
    expect(body.mismatch).toBe(1);
    expect(mediaFiles().filter((f) => f.endsWith('.widget.json'))).toEqual([]);

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).not.toContain('#widget=');
    expect(front).not.toMatch(/media\//);
    expect(front).toContain('数据来自设备');
    expect(front).toContain('下面的图需要联网：');
  });

  it('同一对话连续导入两次：卡片不翻倍，组件哈希一致井复用', async () => {
    const deckId = insertDeck();
    const text = `结构图示：

<box radius="lg" border padding={3}>
  <svg width="80" height="40" viewBox="0 0 80 40"><rect x="2" y="2" width="76" height="36" rx="6" fill="none" stroke="rgba(0,0,0,0.2)"/></svg>
</box>

结束。`;
    const conv = conversation([text]);
    const first = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ cards: 1, widgets: 1, fallback: 0 });
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const firstRefs = widgetRefs(front);
    expect(firstRefs.length).toBe(1);

    const second = await app.inject({ method: 'POST', url: '/api/import/chatgpt', payload: { deckId, source: 'json', conversation: conv } });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ cards: 1, widgets: 1, fallback: 0 });

    const items = ctx.db.prepare(`SELECT id, front FROM items WHERE deck_id = ? AND kind = 'card'`).all(deckId) as any[];
    expect(items.length).toBe(1);
    expect(items[0].front).toBe(front);
    const again = widgetRefs(items[0].front);
    expect(again[0].hash).toBe(firstRefs[0].hash);
    expect(again[0].cover).toBe(firstRefs[0].cover);
    // 组件档案与封面都只有一份
    expect(mediaFiles().filter((f) => f.endsWith('.widget.json')).length).toBe(1);
    expect(mediaFiles().filter((f) => f.endsWith('.svg')).length).toBe(1);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as any).toEqual({ n: 2 });
  });

  it('mapping + current_node：沿主线正序导入，跳过被编辑/重生成的历史分支', async () => {
    const deckId = insertDeck();
    const mapping: Record<string, unknown> = {
      root: { id: 'root', parent: null, message: null },
      // 故意把后面的节点放在前面，验证不是按 Object.values 顺序
      a2: {
        id: 'a2',
        parent: 'u2',
        message: { id: 'a2', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['第二条回答'] } },
      },
      u1: {
        id: 'u1',
        parent: 'root',
        message: { id: 'u1', author: { role: 'user' }, content: { content_type: 'text', parts: ['问题一'] } },
      },
      a1_old: {
        id: 'a1_old',
        parent: 'u1',
        message: { id: 'a1_old', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['被弃用的旧分支'] } },
      },
      a1: {
        id: 'a1',
        parent: 'u1',
        message: { id: 'a1', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['第一条回答'] } },
      },
      u2: {
        id: 'u2',
        parent: 'a1',
        message: { id: 'u2', author: { role: 'user' }, content: { content_type: 'text', parts: ['问题二'] } },
      },
    };
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: { conversation_id: 'branch-conv', current_node: 'a2', mapping },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().cards).toBe(2);
    const items = ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as { front: string }[];
    expect(items.map((x) => x.front)).toEqual(['第一条回答', '第二条回答']);
  });

  it('表格单元格里的行内 <text> 标签保留在同行，不破坏表格结构', async () => {
    const deckId = insertDeck();
    const md = [
      '| 文件 | 工作区 | 暂存区 |',
      '|---|---|---|',
      '| Login.java | <text color="warning">新</text> | 旧 |',
      '| Order.java | <text color="success">新</text> | <text color="success">新</text> |',
    ].join('\n');
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([md]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('| Login.java | 新 | 旧 |');
    expect(front).toContain('| Order.java | 新 | 新 |');
  });

  it('表格单元格里的 <icon> 转成行内字形，不破坏表格结构', async () => {
    const deckId = insertDeck();
    const md = [
      '| 范围 | 当前目标自己使用 | 传递给依赖它的目标 |',
      '|---|:---:|:---:|',
      '| `PRIVATE` | <icon name="check" color="success"/> | <icon name="x" color="secondary"/> |',
      '| `PUBLIC` | <icon name="check" color="success"/> | <icon name="check" color="success"/> |',
      '| `INTERFACE` | <icon name="x" color="secondary"/> | <icon name="check" color="success"/> |',
    ].join('\n');
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([md]) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ cards: 1, media: 0, fallback: 0 });
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    // 每行都必须是完整的表格行，图标以字形留在单元格里
    expect(front).toContain('| `PRIVATE` | <span data-tc="green">✓</span> | <span data-tc="grey">✗</span> |');
    expect(front).toContain('| `INTERFACE` | <span data-tc="grey">✗</span> | <span data-tc="green">✓</span> |');
    expect(front).not.toMatch(/media\//);
    expect(front.split('\n').filter((l: string) => l.startsWith('|')).length).toBe(5);
  });

  it('表格单元格里的视觉组件用截图内联，不把表格拆散', async () => {
    const deckId = insertDeck();
    const text = '| 图 | 说明 |\n|---|---|\n| <AsyncImage query="图" aspectRatio="16:9"/> | 示意图 |';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'component', dataUrl: PNG_DATA_URL }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.issues).toEqual([]);
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toContain('| ![](media/');
    expect(front.split('\n').filter((l: string) => l.includes('media/')).length).toBe(1);
  });

  it('含 <button> 的 <box> 交互式组件不会被误判为选择题，正常存为 widget 且截图不错位', async () => {
    const deckId = insertDeck();
    const text = `## 5. reset：移动分支指针

<box border radius="lg" padding={3} gap={3}>
  {@body const [done,setDone]=DIL.useState(false)}
  <svg viewBox="0 0 340 180" width="100%">
    <circle cx="50" cy="139" r="20" stroke="#64748b" fill="none"/>
    <text x="50" y="144">A</text>
  </svg>
  <caption textAlign="center">{done?"main 已经指向 B":"当前 main 指向 C"}</caption>
  <button block onClick={()=>setDone(!done)}>{done?"重置演示":"执行 git reset --soft HEAD~1"}</button>
</box>

但是，移动分支指针之后还有问题。`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conversation([text]),
        images: [{ messageId: 'a0', domIndex: 0, type: 'component', dataUrl: PNG_DATA_URL }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 1, fallback: 0, widgets: 1, mismatch: 0, issues: [] });

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    const refs = widgetRefs(front);
    expect(refs.length).toBe(1);
    expect(refs[0].cover).toBe(`media/${PNG_HASH}.png`);
    expect(front).not.toContain('当前 main 指向 C');
    expect(front).toContain('但是，移动分支指针之后还有问题。');

    const payload = readWidget(refs[0].hash);
    expect(payload.kind).toBe('interactive');
    expect((payload.bodies as string[]).some((b) => b.includes('useState(false)'))).toBe(true);
    expect((payload.source as string)).toContain('<button');
    expect(payload.tags).toEqual(expect.arrayContaining(['box', 'svg', 'caption', 'button']));
  });
});

const NOW = 1_700_000_000_000;

/** 手工插入一条目录或卡片，方便构造已有卡片集结构。 */
function insertItem(
  deckId: string,
  id: string,
  kind: 'section' | 'card',
  position: number,
  opts: { level?: number; title?: string; front?: string } = {},
): void {
  if (kind === 'section') {
    ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, level, title, created_at, updated_at)
      VALUES (?, ?, 'section', ?, ?, ?, ?, ?)`).run(id, deckId, position, opts.level ?? 1, opts.title ?? '', NOW, NOW);
  } else {
    ctx.db.prepare(`INSERT INTO items (id, deck_id, kind, position, card_type, front, hint, back, created_at, updated_at)
      VALUES (?, ?, 'card', ?, 'note', ?, '', '', ?, ?)`).run(id, deckId, position, opts.front ?? '', NOW, NOW);
  }
}

/** 按 position, id 排序后的条目摘要（目录取标题，卡片取正面）。 */
function itemOrder(deckId: string): string[] {
  return (ctx.db.prepare(`SELECT kind, title, front FROM items WHERE deck_id = ? AND deleted_at IS NULL ORDER BY position, id`)
    .all(deckId) as any[]).map((r) => (r.kind === 'section' ? r.title : r.front));
}

/** 自定义对话：给定消息 id / role / 正文。 */
function customConversation(conversationId: string, items: { id: string; role: 'user' | 'assistant'; text: string }[]): Record<string, unknown> {
  return {
    conversation_id: conversationId,
    messages: items.map((m) => ({
      id: m.id,
      author: { role: m.role },
      content: { content_type: 'text', parts: [m.text] },
    })),
  };
}

describe('GET /api/import/chatgpt/status', () => {
  it('未导入过时返回空状态', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-test`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      deckId,
      conversationId: 'conv-test',
      savedMessageIds: [],
      lastSectionId: null,
      lastSyncedAt: null,
    });
  });

  it('导入后返回已保存的消息、目录与同步时间', async () => {
    const deckId = insertDeck();
    insertItem(deckId, 'sec1', 'section', 1, { title: '第一章' });
    const conv = conversation(['回答一']);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a0'], sectionId: 'sec1' },
    });
    expect(res.statusCode).toBe(200);

    const status = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-test`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      deckId,
      conversationId: 'conv-test',
      savedMessageIds: ['u0', 'a0'],
      lastSectionId: 'sec1',
      lastSyncedAt: NOW,
    });
  });

  it('软删除卡片与目标目录后自动剔除', async () => {
    const deckId = insertDeck();
    insertItem(deckId, 'sec1', 'section', 1, { title: '第一章' });
    const conv = conversation(['回答一']);
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a0'], sectionId: 'sec1' },
    });
    const cards = ctx.db.prepare(`SELECT id, front FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(cards.length).toBe(2);
    ctx.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(NOW, cards[0].id);
    ctx.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(NOW, 'sec1');

    const status = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-test`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ savedMessageIds: ['a0'], lastSectionId: null });
  });

  it('兼容只有旧字段 chatgptImport 的卡片集', async () => {
    const deckId = insertDeck();
    insertItem(deckId, 'card-old', 'card', 1, { front: '旧卡' });
    ctx.db.prepare('UPDATE decks SET display_cfg = ? WHERE id = ?').run(
      JSON.stringify({ chatgptImport: { conversationId: 'conv-test', cards: { a0: { cardId: 'card-old', frontHash: 'abc' } } } }),
      deckId,
    );
    const res = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-test`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ savedMessageIds: ['a0'], lastSectionId: null, lastSyncedAt: null });
  });

  it('缺少参数返回 400，卡片集不存在返回 404', async () => {
    const deckId = insertDeck();
    expect((await app.inject({ method: 'GET', url: `/api/import/chatgpt/status?conversationId=c` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/import/chatgpt/status?deckId=${deckId}` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/import/chatgpt/status?deckId=noexist&conversationId=c' })).statusCode).toBe(404);
  });
});

describe('POST /api/import/chatgpt 按 messageIds 增量导入', () => {
  it('只导入指定的用户消息与 AI 回答，顺序与对话一致', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-inc', [
      { id: 'u0', role: 'user', text: '用户问题原文\n\n第二行' },
      { id: 'a0', role: 'assistant', text: DIAGRAM },
      { id: 'u1', role: 'user', text: '第二个问题' },
      { id: 'a1', role: 'assistant', text: '第二个回答' },
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a0'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 2, created: 2, updated: 0, skipped: 0 });

    const items = ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(items.length).toBe(2);
    // 用户消息原文完整保留（规范化换行、去掉首尾空白）
    expect(items[0].front).toBe('用户问题原文\n\n第二行');
    // AI 回答正常提取组件档案
    expect(widgetRefs(items[1].front).length).toBe(1);
    expect(mediaFiles().filter((f) => f.endsWith('.widget.json')).length).toBe(1);
  });

  it('空数组 messageIds 返回 400', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation(['回答']), messageIds: [] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('请选择至少一条消息');
  });

  it('后续只传新增消息增量导入，已有卡片不受影响且状态累计', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-inc', [
      { id: 'u0', role: 'user', text: '问题一' },
      { id: 'a0', role: 'assistant', text: '回答一' },
      { id: 'u1', role: 'user', text: '问题二' },
      { id: 'a1', role: 'assistant', text: '回答二' },
    ]);
    const first = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a0'] },
    });
    expect(first.statusCode).toBe(200);
    const before = ctx.db.prepare(`SELECT id, front, position FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];

    const second = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u1', 'a1'] },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ cards: 2, created: 2, updated: 0, skipped: 0 });

    const after = ctx.db.prepare(`SELECT id, front, position FROM items WHERE deck_id = ? AND kind = 'card' ORDER BY position`).all(deckId) as any[];
    expect(after.slice(0, 2)).toEqual(before);

    const status = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-inc`,
    });
    expect(status.json().savedMessageIds.sort()).toEqual(['a0', 'a1', 'u0', 'u1']);
  });
});

describe('POST /api/import/chatgpt 指定 sectionId 插入目录块末尾', () => {
  function buildDeck(): string {
    const deckId = insertDeck();
    insertItem(deckId, 'sec1', 'section', 1, { level: 1, title: 'H1 第一章' });
    insertItem(deckId, 'cardA', 'card', 2, { front: '旧卡 A' });
    insertItem(deckId, 'sec2', 'section', 3, { level: 2, title: 'H2 1.1 子节' });
    insertItem(deckId, 'cardB', 'card', 4, { front: '旧卡 B' });
    insertItem(deckId, 'sec3', 'section', 5, { level: 1, title: 'H1 第二章' });
    insertItem(deckId, 'cardC', 'card', 6, { front: '旧卡 C' });
    return deckId;
  }

  it('插在一级目录块末尾，位于嵌套子目录卡片之后、下一个一级目录之前', async () => {
    const deckId = buildDeck();
    const conv = conversation(['新回答一', '新回答二']);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0', 'a1'], sectionId: 'sec1' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 2, created: 2 });
    expect(itemOrder(deckId)).toEqual([
      'H1 第一章',
      '旧卡 A',
      'H2 1.1 子节',
      '旧卡 B',
      '新回答一',
      '新回答二',
      'H1 第二章',
      '旧卡 C',
    ]);
  });

  it('插在嵌套子目录块末尾', async () => {
    const deckId = buildDeck();
    const conv = conversation(['新回答一', '新回答二', '新回答三']);
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0', 'a1'], sectionId: 'sec1' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a2'], sectionId: 'sec2' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, created: 1 });
    expect(itemOrder(deckId)).toEqual([
      'H1 第一章',
      '旧卡 A',
      'H2 1.1 子节',
      '旧卡 B',
      '新回答一',
      '新回答二',
      '新回答三',
      'H1 第二章',
      '旧卡 C',
    ]);
  });

  it('不存在或已删除的 sectionId 返回 400', async () => {
    const deckId = buildDeck();
    const conv = conversation(['回答']);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0'], sectionId: 'nosuch' },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().message).toBe('目录不存在');

    ctx.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(NOW, 'sec1');
    const deleted = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0'], sectionId: 'sec1' },
    });
    expect(deleted.statusCode).toBe(400);
    expect(deleted.json().message).toBe('目录不存在');
  });
});

describe('POST /api/import/chatgpt 重复勾选与编辑保护', () => {
  it('重复导入未改动的消息：全部跳过', async () => {
    const deckId = insertDeck();
    const conv = conversation(['回答一']);
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0'] },
    });
    const again = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a0'] },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ cards: 1, created: 0, updated: 0, skipped: 1 });
  });

  it('内容变化且未被用户编辑过：原地更新且位置不变', async () => {
    const deckId = insertDeck();
    const convOld = customConversation('conv-edit', [{ id: 'a0', role: 'assistant', text: '原始回答' }]);
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convOld, messageIds: ['a0'] },
    });
    const before = ctx.db.prepare(`SELECT id, position FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any;

    const convNew = customConversation('conv-edit', [{ id: 'a0', role: 'assistant', text: '更新后的回答' }]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convNew, messageIds: ['a0'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, created: 0, updated: 1, skipped: 0 });

    const after = ctx.db.prepare(`SELECT id, front, position FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any;
    expect(after.id).toBe(before.id);
    expect(after.position).toBe(before.position);
    expect(after.front).toBe('更新后的回答');
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM edit_logs WHERE action = ?').get('update') as any).toEqual({ n: 1 });
  });

  it('用户手动修改过的卡片不被覆盖', async () => {
    const deckId = insertDeck();
    const convOld = customConversation('conv-edit', [{ id: 'a0', role: 'assistant', text: '原始回答' }]);
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convOld, messageIds: ['a0'] },
    });
    const card = ctx.db.prepare(`SELECT id FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any;
    ctx.db.prepare('UPDATE items SET front = ? WHERE id = ?').run('用户改过的内容', card.id);

    const convNew = customConversation('conv-edit', [{ id: 'a0', role: 'assistant', text: '更新后的回答' }]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convNew, messageIds: ['a0'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, created: 0, updated: 0, skipped: 1 });
    expect((ctx.db.prepare(`SELECT front FROM items WHERE id = ?`).get(card.id) as any).front).toBe('用户改过的内容');
  });
});

describe('POST /api/import/chatgpt 同一卡片集多段会话', () => {
  it('不同会话的映射互不覆盖', async () => {
    const deckId = insertDeck();
    const convA = customConversation('conv-A', [{ id: 'a-a0', role: 'assistant', text: '会话 A 的回答' }]);
    const convB = customConversation('conv-B', [{ id: 'a-b0', role: 'assistant', text: '会话 B 的回答' }]);
    expect((await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convA, messageIds: ['a-a0'] },
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: convB, messageIds: ['a-b0'] },
    })).statusCode).toBe(200);

    const statusA = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-A`,
    });
    const statusB = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-B`,
    });
    expect(statusA.json().savedMessageIds).toEqual(['a-a0']);
    expect(statusB.json().savedMessageIds).toEqual(['a-b0']);
    expect(itemOrder(deckId)).toEqual(['会话 A 的回答', '会话 B 的回答']);
  });
});

describe('ChatGPT 问答合卡（qaMerge）与分析接口', () => {
  const LONG_QUESTION = `${'我想换个方向追问一下，'.repeat(12)}那镜像和容器到底有什么区别？`;
  const QA_MESSAGES: { id: string; role: 'user' | 'assistant'; text: string }[] = [
    { id: 'u0', role: 'user', text: '开始' },
    { id: 'a1', role: 'assistant', text: '第一轮讲解。\n\n思考题：什么是容器？' },
    { id: 'u2', role: 'user', text: '容器是隔离的运行环境。' },
    { id: 'a3', role: 'assistant', text: '回答得很好，基本正确。\n\n## 二、镜像\n\n镜像是只读模板。' },
    { id: 'u4', role: 'user', text: '继续' },
    { id: 'a5', role: 'assistant', text: '我们继续。\n\n思考题：镜像和容器是什么关系？' },
    { id: 'u6', role: 'user', text: LONG_QUESTION },
    { id: 'a7', role: 'assistant', text: '这是新问题的回答。\n\n## 回答\n\n区别如下。' },
  ];

  function cardRows(deckId: string): any[] {
    return ctx.db.prepare(
      `SELECT id, card_type, front, back, source_ref FROM items
       WHERE deck_id = ? AND kind = 'card' AND deleted_at IS NULL ORDER BY position, id`,
    ).all(deckId) as any[];
  }

  it('分析接口默认设置下走规则，识别开场白、问答合卡、流程词与评价切分行', async () => {
    const conv = customConversation('conv-analyze', QA_MESSAGES);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt/analyze',
      payload: { conversation: conv },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ChatgptAnalyzeResult;
    expect(body.source).toBe('rule');
    expect(body.items.map((i) => [i.messageId, i.action, i.reason])).toEqual([
      ['u0', 'card', 'opening'],
      ['a1', 'card', 'assistant'],
      ['u2', 'merge_to_prev', 'answer'],
      ['a3', 'card', 'assistant'],
      ['u4', 'skip', 'command'],
      ['a5', 'card', 'assistant'],
      ['u6', 'card', 'question'],
      ['a7', 'card', 'assistant'],
    ]);
    expect(body.items[2]).toMatchObject({ targetAssistantId: 'a1' });
    expect(body.items[3].evalEndLine).toBe(1);
    expect(body.items[3].evalSnippet).toBe('回答得很好，基本正确。');
    expect(body.items[7].evalEndLine).toBeNull();
  });

  it('开启本地 LLM 并 mock fetch 时返回 llm；失败时降级 rule', async () => {
    const conv = customConversation('conv-analyze-llm', QA_MESSAGES);
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { llmEnabled: true, llmBaseUrl: 'http://127.0.0.1:12345/v1', llmModel: 'local-model' },
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              items: QA_MESSAGES.map((m) => ({
                messageId: m.id,
                action: m.role === 'assistant' ? 'card' : (m.id === 'u2' ? 'merge_to_prev' : m.id === 'u4' ? 'skip' : 'card'),
                reason: m.role === 'assistant' ? 'assistant' : (m.id === 'u0' ? 'opening' : m.id === 'u2' ? 'answer' : m.id === 'u4' ? 'command' : 'question'),
                evalEndLine: m.id === 'a3' ? 1 : null,
              })),
            }),
          },
        }],
      }),
    })));
    const ok = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt/analyze',
      payload: { conversation: conv },
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as ChatgptAnalyzeResult).source).toBe('llm');

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }));
    const fail = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt/analyze',
      payload: { conversation: conv },
    });
    expect(fail.statusCode).toBe(200);
    const body = fail.json() as ChatgptAnalyzeResult;
    expect(body.source).toBe('rule');
    expect(body.warning).toContain('ECONNREFUSED');
  });

  it('完整多轮对话一次性导入：开场白、问答合卡、评价剥离、流程词与长篇新提问', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-full', QA_MESSAGES);
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, qaMerge: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 6, created: 6, updated: 0, skipped: 0 });

    const rows = cardRows(deckId);
    expect(rows.length).toBe(6);
    expect(rows.map((r) => r.source_ref)).toEqual(['u0', 'a1', 'a3', 'a5', 'u6', 'a7']);

    // 开场白独立 note 卡
    expect(rows[0]).toMatchObject({ card_type: 'note', front: '开始', back: '' });

    // 问答合卡：正面是 AI 原文，背面是我的回答 + 下一条 AI 的评价段
    expect(rows[1].card_type).toBe('qa');
    expect(rows[1].front).toContain('第一轮讲解。');
    expect(rows[1].front).toContain('思考题：什么是容器？');
    expect(rows[1].back).toContain('> **我的回答**：容器是隔离的运行环境。');
    expect(rows[1].back).toContain('回答得很好，基本正确。');

    // 下一张卡正面从 ## 开始，不残留评价段
    expect(rows[2].card_type).toBe('note');
    expect(rows[2].front.startsWith('## 二、镜像')).toBe(true);
    expect(rows[2].front).not.toContain('回答得很好');

    // 流程词跳过，不建卡
    expect(rows.some((r) => r.source_ref === 'u4')).toBe(false);

    // 长篇新提问独立 note 卡，其回答不被错切
    expect(rows[4]).toMatchObject({ card_type: 'note', front: LONG_QUESTION, back: '' });
    expect(rows[5].front).toContain('这是新问题的回答。');
    expect(rows[5].front).toContain('## 回答');
  });

  it('增量同步：老卡原地升级为 qa，新卡正面裁掉评价段，status 包含合并的用户消息', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-inc', QA_MESSAGES.slice(0, 4));

    const first = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a1'] },
    });
    expect(first.statusCode).toBe(200);
    const a1Before = ctx.db.prepare(
      `SELECT id, card_type FROM items WHERE deck_id = ? AND source_ref = 'a1'`,
    ).get(deckId) as any;
    expect(a1Before.card_type).toBe('note');

    const second = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u2', 'a3'], qaMerge: true },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ created: 1, updated: 1, skipped: 0 });

    const a1After = ctx.db.prepare(
      `SELECT card_type, front, back FROM items WHERE id = ?`,
    ).get(a1Before.id) as any;
    expect(a1After.card_type).toBe('qa');
    expect(a1After.front).toContain('第一轮讲解。');
    expect(a1After.back).toContain('> **我的回答**：容器是隔离的运行环境。');
    expect(a1After.back).toContain('回答得很好，基本正确。');

    const a3Row = ctx.db.prepare(
      `SELECT front FROM items WHERE deck_id = ? AND source_ref = 'a3'`,
    ).get(deckId) as any;
    expect(a3Row.front.startsWith('## 二、镜像')).toBe(true);
    expect(a3Row.front).not.toContain('回答得很好');

    const status = await app.inject({
      method: 'GET',
      url: `/api/import/chatgpt/status?deckId=${deckId}&conversationId=conv-qa-inc`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().savedMessageIds).toEqual(expect.arrayContaining(['a1', 'u2', 'a3']));
  });

  it('人工修改过老卡背面后再次同步：不覆盖且计入 skipped，评价段不剥离', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-edit', QA_MESSAGES.slice(0, 4));
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a1'] },
    });
    const a1 = ctx.db.prepare(
      `SELECT id FROM items WHERE deck_id = ? AND source_ref = 'a1'`,
    ).get(deckId) as any;
    ctx.db.prepare('UPDATE items SET back = ? WHERE id = ?').run('人工修改的背面', a1.id);

    const second = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u2', 'a3'], qaMerge: true },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ created: 1, updated: 0, skipped: 1 });

    const a1After = ctx.db.prepare(`SELECT back FROM items WHERE id = ?`).get(a1.id) as any;
    expect(a1After.back).toBe('人工修改的背面');
    const a3 = ctx.db.prepare(
      `SELECT front FROM items WHERE deck_id = ? AND source_ref = 'a3'`,
    ).get(deckId) as any;
    expect(a3.front).toContain('回答得很好，基本正确。');
    expect(a3.front).toContain('## 二、镜像');
  });

  it('目标 AI 已软删除时，用户消息安全降级为独立 note 卡且不报错', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-deleted', QA_MESSAGES.slice(0, 4));
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u0', 'a1'] },
    });
    const a1 = ctx.db.prepare(
      `SELECT id FROM items WHERE deck_id = ? AND source_ref = 'a1'`,
    ).get(deckId) as any;
    ctx.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(1_700_000_000_001, a1.id);

    const second = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['u2', 'a3'], qaMerge: true },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ created: 2, updated: 0, skipped: 0 });

    const u2 = ctx.db.prepare(
      `SELECT card_type, front, back FROM items WHERE deck_id = ? AND source_ref = 'u2' AND deleted_at IS NULL`,
    ).get(deckId) as any;
    expect(u2.card_type).toBe('note');
    expect(u2.front).toContain('容器是隔离的运行环境。');
    expect(u2.back).toBe('');

    const a3 = ctx.db.prepare(
      `SELECT front FROM items WHERE deck_id = ? AND source_ref = 'a3'`,
    ).get(deckId) as any;
    expect(a3.front).toContain('回答得很好，基本正确。');
    expect(a3.front).toContain('## 二、镜像');
  });

  it('qaMerge 为 false 时保持旧行为逐条建 note 卡', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-off', QA_MESSAGES.slice(0, 4));
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conv,
        messageIds: ['u0', 'a1', 'u2', 'a3'],
        qaMerge: false,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 4, created: 4, updated: 0, skipped: 0 });
    const rows = cardRows(deckId);
    expect(rows.length).toBe(4);
    expect(rows.every((r) => r.card_type === 'note')).toBe(true);
    expect(rows[1].back).toBe('');
    expect(rows[3].front).toContain('回答得很好，基本正确。');
  });

  it('qaMerge 未传时同样保持旧行为（只导入 AI 回答）', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-absent', QA_MESSAGES.slice(0, 4));
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv },
    });
    expect(res.statusCode).toBe(200);
    const rows = cardRows(deckId);
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.source_ref)).toEqual(['a1', 'a3']);
    expect(rows.every((r) => r.card_type === 'note')).toBe(true);
  });

  it('先导 [a1, u2] 再仅增量导入 [a3] 时，a1 背面补全评价且 a3 正面裁掉评价', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-inc-a3', QA_MESSAGES.slice(0, 4));
    const r1 = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a1', 'u2'], qaMerge: true },
    });
    expect(r1.statusCode).toBe(200);
    const a1Before = cardRows(deckId).find((r) => r.source_ref === 'a1');
    expect(a1Before.card_type).toBe('qa');
    expect(a1Before.back).toBe('> **我的回答**：容器是隔离的运行环境。');

    const r2 = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a3'], qaMerge: true },
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ created: 1, updated: 1, skipped: 0 });
    const rows = cardRows(deckId);
    const a1After = rows.find((r) => r.source_ref === 'a1');
    const a3After = rows.find((r) => r.source_ref === 'a3');
    expect(a1After.back).toContain('> **我的回答**：容器是隔离的运行环境。');
    expect(a1After.back).toContain('回答得很好，基本正确。');
    expect(a3After.front).not.toContain('回答得很好');
    expect(a3After.front).toContain('## 二、镜像');
  });

  it('仅重导已合并的 a1（未勾选 u2/a3）时保留既有背面不降级为 note', async () => {
    const deckId = insertDeck();
    const conv = customConversation('conv-qa-resync-a1', QA_MESSAGES.slice(0, 4));
    await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a1', 'u2', 'a3'], qaMerge: true },
    });
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conv, messageIds: ['a1'], qaMerge: true },
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ created: 0, updated: 0, skipped: 1 });
    const a1 = cardRows(deckId).find((r) => r.source_ref === 'a1');
    expect(a1.card_type).toBe('qa');
    expect(a1.back).toContain('回答得很好，基本正确。');
  });
});
