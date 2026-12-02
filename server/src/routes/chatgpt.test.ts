import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { buildApp } from '../app';
import type { Ctx } from '../app';

let tmpDir: string;
let app: any;
let ctx: Ctx;

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bnki-chatgpt-'));
  ({ app, ctx } = await buildApp({ dataDir: tmpDir, memory: true, now: () => 1_700_000_000_000 }));
});

afterEach(async () => {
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
  it('带网页截图导入：图示用截图，不再重画', async () => {
    const deckId = insertDeck();
    // 1x1 白色 PNG（真实截图的最小替身）
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const conv = conversation([DIAGRAM]);
    const messageId = 'a0';
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: {
        deckId,
        source: 'json',
        conversation: conv,
        images: [{ messageId, domIndex: 0, type: 'component', dataUrl }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 1, fallback: 0 });

    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
    expect(front).toMatch(/!\[\]\(media\/[0-9a-f]{16}\.png\)/);
    expect(front).not.toMatch(/!\[\]\(media\/[0-9a-f]{16}\.svg\)/);

    const media = ctx.db.prepare('SELECT * FROM media').all() as any[];
    expect(media.length).toBe(1);
    expect(media[0].mime).toBe('image/png');
    expect(fs.existsSync(path.join(tmpDir, media[0].path))).toBe(true);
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

  it('每条 AI 回答一张笔记卡，Markdown 保留，图示采集不到时退化成文字', async () => {
    const deckId = insertDeck();
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/chatgpt',
      payload: { deckId, source: 'json', conversation: conversation([MARKDOWN]) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cards: 1, media: 0, fallback: 1 });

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

    // 采集不到：退化成文字，不画空 SVG
    expect(front).not.toMatch(/media\//);
    expect(front).toContain('运行关系示意');
    expect(front).toContain('宿主机终端');
    expect(front).toContain('Docker 容器');
    expect(front).toContain('Bash 进程');
    expect(front).toContain('容器主进程 PID 1');
    expect(front).toContain('当前终端连接到容器内的 Bash');

    // 选择题保留静态文字
    expect(front).toContain('A. 只关闭 Bash，容器仍然运行。');
    expect(front).toContain('B. Bash 退出，同时容器停止运行。');
    expect(front).toContain('提交答案');
    expect(front).not.toContain('<box');
    expect(front).not.toContain('<radio');
    expect(front).not.toContain('<button');

    // 不再生成 SVG 兜底文件
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as any).toEqual({ n: 0 });
  });

  it('截图数和视觉节点数不一致时报告 mismatch', async () => {
    const deckId = insertDeck();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    // 两个视觉节点（两个 box），只给一张截图
    const text = '<box gap={1}>甲</box>\n\n<box gap={1}>乙</box>';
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
    // 缺的那张退化成文字，不丢内容
    const front = (ctx.db.prepare(`SELECT front FROM items WHERE deck_id = ? AND kind = 'card'`).get(deckId) as any).front;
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
    expect(front.match(/!\[\]\(media\//g)?.length).toBe(3);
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
    expect(second.json()).toMatchObject({ cards: 1, media: 0, fallback: 1 });

    const items = ctx.db.prepare(`SELECT id, front, updated_at FROM items WHERE deck_id = ? AND kind = 'card'`).all(deckId) as any[];
    expect(items.length).toBe(1);
    expect(items[0].id).toBe(before.id);
    expect(items[0].front).toBe(before.front);
    expect(items[0].updated_at).toBe(before.updated_at);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as any).toEqual({ n: 0 });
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
    expect(second.json()).toMatchObject({ cards: 1, media: 0, fallback: 1 });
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
    expect(front).toMatch(/!\[\]\(media\/[0-9a-f]{16}\.png\)/);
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
});
