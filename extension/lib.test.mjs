import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractConversationMessages,
  groupDecksByFolder,
  buildSectionList,
  filterMessages,
  selectRangeBetween,
  computeSelectionSummary,
  extractJumpMessageId,
  stripJumpMessageParam,
} from './lib.js';

function makeMessage(id, role, text, createTime, metadata = {}, contentType = 'text') {
  return {
    id,
    author: { role },
    content: { content_type: contentType, parts: [text] },
    create_time: createTime,
    metadata,
  };
}

function makeNode(id, parent, message) {
  return { id, parent, message };
}

test('extractConversationMessages：沿 current_node 回溯主线并排除旁支', () => {
  const conversation = {
    current_node: 'n4',
    mapping: {
      n1: makeNode('n1', null, makeMessage('u1', 'user', '第一问', 100)),
      n2: makeNode('n2', 'n1', makeMessage('a1', 'assistant', '第一答', 101)),
      n3: makeNode('n3', 'n2', makeMessage('u2', 'user', '第二问', 102)),
      n4: makeNode('n4', 'n3', makeMessage('a2', 'assistant', '第二答', 103)),
      branch: makeNode('branch', 'n2', makeMessage('u3', 'user', '旁支追问', 104)),
    },
  };
  const messages = extractConversationMessages(conversation);
  assert.deepEqual(messages.map((m) => m.id), ['u1', 'a1', 'u2', 'a2']);
  assert.deepEqual(messages.map((m) => m.index), [1, 2, 3, 4]);
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
});

test('extractConversationMessages：跳过隐藏、非文本、非 user/assistant 与空消息', () => {
  const conversation = {
    current_node: 'n6',
    mapping: {
      n1: makeNode('n1', null, makeMessage('empty', 'user', '   ', 100)),
      n2: makeNode('n2', 'n1', makeMessage('hidden', 'assistant', '隐藏内容', 101, {
        is_visually_hidden_from_conversation: true,
      })),
      n3: makeNode('n3', 'n2', makeMessage('system', 'system', '系统提示', 102)),
      n4: makeNode('n4', 'n3', makeMessage('code', 'assistant', '代码内容', 103, {}, 'code')),
      n5: makeNode('n5', 'n4', makeMessage('tool', 'tool', '工具结果', 104)),
      n6: makeNode('n6', 'n5', makeMessage('keep', 'user', '保留这条', 105)),
    },
  };
  const messages = extractConversationMessages(conversation);
  assert.deepEqual(messages.map((m) => m.id), ['keep']);
  assert.equal(messages[0].index, 1);
});

test('extractConversationMessages：无效 current_node 时按 create_time 排序', () => {
  const conversation = {
    current_node: 'missing',
    mapping: {
      a: makeNode('a', null, makeMessage('m2', 'assistant', '第二条', 200)),
      b: makeNode('b', null, makeMessage('m1', 'user', '第一条', 100)),
      c: makeNode('c', null, makeMessage('m3', 'assistant', '第三条', 300)),
    },
  };
  const messages = extractConversationMessages(conversation);
  assert.deepEqual(messages.map((m) => m.id), ['m1', 'm2', 'm3']);
});

test('extractConversationMessages：支持 conversation.messages 数组', () => {
  const conversation = {
    messages: [
      makeMessage('x1', 'user', '用户消息', 10),
      makeMessage('x2', 'assistant', 'AI 回答', 11),
    ],
  };
  const messages = extractConversationMessages(conversation);
  assert.deepEqual(messages.map((m) => m.id), ['x1', 'x2']);
  assert.equal(messages[0].createTime, 10);
});

test('extractConversationMessages：识别 DIL 图示组件与围栏代码块', () => {
  const conversation = {
    messages: [
      makeMessage('w1', 'assistant', '正文 <box title="图示">内容</box>', 100),
      makeMessage('w2', 'assistant', '正文 <grid>内容</grid>', 101),
      makeMessage('w3', 'assistant', '纯文本回答', 102),
      makeMessage('w4', 'user', '用户也带 <box>内容</box>', 103),
      makeMessage('w5', 'assistant', '示例：\n```js\nconsole.log(1)\n```', 104),
      makeMessage('w6', 'user', '用户代码\n```py\nprint(1)\n```', 105),
    ],
  };
  const messages = extractConversationMessages(conversation);
  assert.equal(messages[0].hasWidget, true);
  assert.equal(messages[1].hasWidget, true);
  assert.equal(messages[2].hasWidget, false);
  assert.equal(messages[3].hasWidget, false, '用户消息不算图示组件');
  assert.equal(messages[4].hasCode, true);
  assert.equal(messages[5].hasCode, true);
});

test('extractConversationMessages：snippet 去掉 DIL 标签、折叠空白并截断 160 字', () => {
  const longText = `${'长'.repeat(200)}`;
  const conversation = {
    messages: [
      makeMessage('s1', 'assistant', '  开头   <card>\n  中间\n  </card>   结尾  ', 100),
      makeMessage('s2', 'assistant', longText, 101),
    ],
  };
  const messages = extractConversationMessages(conversation);
  assert.equal(messages[0].snippet, '开头 中间 结尾');
  assert.equal(messages[1].snippet.length, 160);
  assert.equal(messages[0].text, '  开头   <card>\n  中间\n  </card>   结尾  ', '原始文本保持不变');
});

test('extractConversationMessages：timeLabel 格式化为 HH:MM，缺省为空字符串', () => {
  const conversation = {
    messages: [
      makeMessage('t1', 'user', '有时间', 1700000000),
      makeMessage('t2', 'user', '无时间', undefined),
    ],
  };
  const messages = extractConversationMessages(conversation);
  const date = new Date(1700000000 * 1000);
  const expected = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  assert.equal(messages[0].timeLabel, expected);
  assert.equal(messages[0].createTime, 1700000000);
  assert.equal(messages[1].timeLabel, '');
  assert.equal(messages[1].createTime, null);
});

test('groupDecksByFolder：无分类归入「未分类」，支持标题与分类名模糊搜索', () => {
  const folders = [
    { id: 'f1', name: '编程语言' },
    { id: 'f2', name: '开发工具' },
  ];
  const decks = [
    { id: 'd1', title: 'Python 工程与命令行', folderId: 'f1' },
    { id: 'd2', title: 'Docker 容器与镜像原理', folderId: 'f2' },
    { id: 'd3', title: '临时笔记', folderId: null },
    { id: 'd4', title: '孤儿卡片集', folderId: 'missing' },
  ];

  const all = groupDecksByFolder(decks, folders, '');
  assert.deepEqual(all.map((g) => g.folderName), ['编程语言', '开发工具', '未分类']);
  assert.deepEqual(all[0].decks.map((d) => d.id), ['d1']);
  assert.deepEqual(all[2].decks.map((d) => d.id), ['d3', 'd4'], '缺失分类的卡片集也归入未分类');

  const byTitle = groupDecksByFolder(decks, folders, 'PYTHON');
  assert.deepEqual(byTitle.map((g) => g.folderName), ['编程语言']);
  assert.deepEqual(byTitle[0].decks.map((d) => d.id), ['d1']);

  const byFolder = groupDecksByFolder(decks, folders, '开发');
  assert.deepEqual(byFolder.map((g) => g.folderName), ['开发工具']);
  assert.deepEqual(byFolder[0].decks.map((d) => d.id), ['d2']);

  const none = groupDecksByFolder(decks, folders, '不存在');
  assert.deepEqual(none, []);
});

test('buildSectionList：嵌套 H1/H2/H3 目录计数到下一个同级目录为止', () => {
  const items = [
    { id: 'A', kind: 'section', level: 1, title: '第 1 章' },
    { id: 'a1', kind: 'card' },
    { id: 'A1', kind: 'section', level: 2, title: '1.1' },
    { id: 'a2', kind: 'card' },
    { id: 'a3', kind: 'card' },
    { id: 'A1a', kind: 'section', level: 3, title: '1.1.1' },
    { id: 'a4', kind: 'card' },
    { id: 'A2', kind: 'section', level: 2, title: '1.2' },
    { id: 'a5', kind: 'card' },
    { id: 'B', kind: 'section', level: 1, title: '第 2 章' },
    { id: 'b1', kind: 'card' },
  ];
  const sections = buildSectionList(items);
  assert.deepEqual(
    sections.map((s) => ({ id: s.id, level: s.level, title: s.title, count: s.count })),
    [
      { id: 'A', level: 1, title: '第 1 章', count: 5 },
      { id: 'A1', level: 2, title: '1.1', count: 3 },
      { id: 'A1a', level: 3, title: '1.1.1', count: 1 },
      { id: 'A2', level: 2, title: '1.2', count: 1 },
      { id: 'B', level: 1, title: '第 2 章', count: 1 },
    ],
  );
});

test('buildSectionList：空数组与无目录时返回空列表', () => {
  assert.deepEqual(buildSectionList([]), []);
  assert.deepEqual(buildSectionList([{ id: 'c1', kind: 'card' }]), []);
});

test('filterMessages：隐藏已保存 + 正文/预览大小写不敏感搜索', () => {
  const messages = [
    { id: 'm1', text: 'Python 命令行工具', snippet: 'Python 命令行工具' },
    { id: 'm2', text: 'Docker 容器原理', snippet: 'Docker 容器原理' },
    { id: 'm3', text: 'argparse 参数解析', snippet: 'argparse 参数解析' },
  ];
  const savedIds = new Set(['m1']);

  assert.deepEqual(filterMessages(messages, { savedIds, query: '', hideSaved: false }).map((m) => m.id), ['m1', 'm2', 'm3']);
  assert.deepEqual(filterMessages(messages, { savedIds, query: '', hideSaved: true }).map((m) => m.id), ['m2', 'm3']);
  assert.deepEqual(filterMessages(messages, { savedIds, query: 'PYTHON', hideSaved: false }).map((m) => m.id), ['m1']);
  assert.deepEqual(filterMessages(messages, { savedIds, query: 'docker', hideSaved: true }).map((m) => m.id), ['m2']);
  assert.deepEqual(filterMessages(messages, { savedIds, query: 'python', hideSaved: true }).map((m) => m.id), []);
  assert.deepEqual(filterMessages(messages, { savedIds, query: 'argparse', hideSaved: false }).map((m) => m.id), ['m3']);
});

test('selectRangeBetween：正向与反向连选都含两端并保留已有选中', () => {
  const messages = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'm4' }, { id: 'm5' }];

  const forward = selectRangeBetween(messages, 'm2', 'm4', new Set(['m5']));
  assert.deepEqual([...forward].sort(), ['m2', 'm3', 'm4', 'm5']);

  const backward = selectRangeBetween(messages, 'm4', 'm2', new Set());
  assert.deepEqual([...backward].sort(), ['m2', 'm3', 'm4']);

  const same = selectRangeBetween(messages, 'm3', 'm3', new Set());
  assert.deepEqual([...same], ['m3']);

  const missing = selectRangeBetween(messages, 'm2', 'nope', new Set(['m1']));
  assert.deepEqual([...missing], ['m1']);
});

test('computeSelectionSummary：底部计数汇总', () => {
  const messages = [
    { id: 'm1', role: 'user' },
    { id: 'm2', role: 'assistant' },
    { id: 'm3', role: 'user' },
    { id: 'm4', role: 'assistant' },
    { id: 'm5', role: 'assistant' },
  ];
  const savedIds = new Set(['m1', 'm2']);
  const selectedIds = new Set(['m2', 'm3', 'm4']);

  assert.deepEqual(computeSelectionSummary(messages, selectedIds, savedIds), {
    total: 5,
    selectedCount: 3,
    aiCount: 2,
    userCount: 1,
    newCount: 2,
    existingCount: 1,
    unsavedTotal: 3,
  });

  assert.deepEqual(computeSelectionSummary(messages, new Set(), savedIds), {
    total: 5,
    selectedCount: 0,
    aiCount: 0,
    userCount: 0,
    newCount: 0,
    existingCount: 0,
    unsavedTotal: 3,
  });
});

test('extractJumpMessageId：普通链接无 bnki_msg 返回 null，stripJumpMessageParam 原样返回', () => {
  const url = 'https://chatgpt.com/c/abc-123';
  assert.equal(extractJumpMessageId(url), null);
  assert.equal(stripJumpMessageParam(url), url);
});

test('extractJumpMessageId：提取 ?bnki_msg=msg-123，清理后无多余 ?', () => {
  const url = 'https://chatgpt.com/c/abc-123?bnki_msg=msg-123';
  assert.equal(extractJumpMessageId(url), 'msg-123');
  const cleaned = stripJumpMessageParam(url);
  assert.equal(cleaned, 'https://chatgpt.com/c/abc-123');
  assert.equal(cleaned.includes('?'), false);
});

test('stripJumpMessageParam：多参数时仅移除 bnki_msg，保留 model 与 #top', () => {
  const url = 'https://chatgpt.com/c/abc-123?model=gpt-4o&bnki_msg=msg-123#top';
  assert.equal(extractJumpMessageId(url), 'msg-123');
  assert.equal(stripJumpMessageParam(url), 'https://chatgpt.com/c/abc-123?model=gpt-4o#top');
});

test('extractJumpMessageId：空白 bnki_msg 视为不存在', () => {
  assert.equal(extractJumpMessageId('https://chatgpt.com/c/abc-123?bnki_msg=%20%20'), null);
});

test('extractJumpMessageId / stripJumpMessageParam：非法 URL 不抛异常', () => {
  const bad = '这不是一个链接';
  assert.doesNotThrow(() => extractJumpMessageId(bad));
  assert.equal(extractJumpMessageId(bad), null);
  assert.doesNotThrow(() => stripJumpMessageParam(bad));
  assert.equal(stripJumpMessageParam(bad), bad);
});
