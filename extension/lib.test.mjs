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
  isCommandMessage,
  findRuleEvalEndLine,
  planMessagesByRules,
  resolveMessagePlan,
  computeQaMergeSummary,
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

test('isCommandMessage：空白、流程词与末尾标点识别为指令', () => {
  for (const text of ['', '   ', '开始', '继续吧', '好的。', 'OK!', ' 收到～ ', 'yes', '下一题！']) {
    assert.equal(isCommandMessage(text), true, `${JSON.stringify(text)} 应识别为流程词`);
  }
  for (const text of ['继续讲一下闭包', '好问题', '嗯，但是再解释一下', '可以帮我写代码吗']) {
    assert.equal(isCommandMessage(text), false, `${JSON.stringify(text)} 不应识别为流程词`);
  }
});

test('findRuleEvalEndLine：返回标题行前一行，忽略围栏代码块与 DIL 块内标题', () => {
  assert.equal(findRuleEvalEndLine('评价。\n\n## 新知识点\n内容'), 1);
  assert.equal(findRuleEvalEndLine('只有正文\n第二行'), null);
  assert.equal(findRuleEvalEndLine('## 第一行就是标题\n内容'), null, '标题在第一行时没有评价段');
  assert.equal(findRuleEvalEndLine('\n## 标题\n正文'), null, '标题前没有有效评价段');
  assert.equal(
    findRuleEvalEndLine('评价\n```js\n# 代码里的标题\n```\n## 真正标题\n正文'),
    3,
    '围栏代码块里的 # 不算标题',
  );
  assert.equal(
    findRuleEvalEndLine('<box>\n# 组件里的标题\n</box>\n\n## 真正标题\n正文'),
    3,
    '闭合的 DIL 块内部标题不算，块结束后的标题才算',
  );
  assert.equal(findRuleEvalEndLine('<box>\n内容\n## 未闭合块内标题'), null, '未闭合 DIL 块内标题不算');
});

function qaMessages() {
  return [
    { id: 'u1', role: 'user', text: '请解释闭包' },
    { id: 'a2', role: 'assistant', text: '闭包是函数和其词法环境的组合。\n\n思考题：请说说闭包的用途？' },
    { id: 'u3', role: 'user', text: '好' },
    { id: 'a4', role: 'assistant', text: '下一题：变量提升是什么？' },
    { id: 'u5', role: 'user', text: '我的理解是变量声明会被提升。' },
    { id: 'a6', role: 'assistant', text: '回答正确。\n\n## 变量提升\n`var` 声明会提升。' },
    { id: 'u7', role: 'user', text: '继续' },
    { id: 'a8', role: 'assistant', text: '最后总结。' },
  ];
}

test('planMessagesByRules：首条成卡、流程词跳过、回答合入上一张卡并剥离评价段', () => {
  assert.deepEqual(planMessagesByRules(qaMessages()), [
    { messageId: 'u1', role: 'user', action: 'card', reason: 'opening' },
    { messageId: 'a2', role: 'assistant', action: 'card', reason: 'assistant', evalEndLine: null },
    { messageId: 'u3', role: 'user', action: 'skip', reason: 'command' },
    { messageId: 'a4', role: 'assistant', action: 'card', reason: 'assistant', evalEndLine: null },
    {
      messageId: 'u5',
      role: 'user',
      action: 'merge_to_prev',
      reason: 'answer',
      targetAssistantId: 'a4',
    },
    {
      messageId: 'a6',
      role: 'assistant',
      action: 'card',
      reason: 'assistant',
      evalEndLine: 1,
      evalSnippet: '回答正确。',
    },
    { messageId: 'u7', role: 'user', action: 'skip', reason: 'command' },
    { messageId: 'a8', role: 'assistant', action: 'card', reason: 'assistant', evalEndLine: null },
  ]);
});

test('planMessagesByRules：长回答带问号、前序无 AI、提问信号超出末尾 500 字', () => {
  const longQuestion = `${'a'.repeat(119)}？`;
  const messages = [
    { id: 'u1', role: 'user', text: '开场' },
    { id: 'a2', role: 'assistant', text: '请回答下面的问题？' },
    { id: 'u3', role: 'user', text: longQuestion },
    { id: 'a4', role: 'assistant', text: '收到。' },
    { id: 'u5', role: 'user', text: '补充一个问题' },
  ];
  const plan = planMessagesByRules(messages);
  assert.equal(plan[2].action, 'card');
  assert.equal(plan[2].reason, 'question');
  assert.equal(plan[4].action, 'card', '前序 AI 未带提问信号时用户消息独立成卡');

  const farMarker = [
    { id: 'x1', role: 'user', text: '开场' },
    { id: 'x2', role: 'assistant', text: `思考题\n${'x'.repeat(600)}结束` },
    { id: 'x3', role: 'user', text: '我的答案' },
  ];
  assert.equal(planMessagesByRules(farMarker)[2].action, 'card', '提问信号只检查末尾 500 字');

  const noPrevAi = [
    { id: 'y1', role: 'user', text: '第一条' },
    { id: 'y2', role: 'user', text: '第二条' },
  ];
  assert.equal(planMessagesByRules(noPrevAi)[1].action, 'card');
  assert.equal(planMessagesByRules(noPrevAi)[1].reason, 'question');
});

test('resolveMessagePlan：无覆盖时与规则计划一致且不修改入参', () => {
  const messages = qaMessages();
  const base = planMessagesByRules(messages);
  const snapshot = JSON.parse(JSON.stringify(base));
  const resolved = resolveMessagePlan(messages, base, new Map());
  assert.deepEqual(resolved, base);
  assert.deepEqual(base, snapshot, 'basePlan 不应被修改');
  assert.equal(messages[0].text, '请解释闭包', 'messages 不应被修改');
});

test('resolveMessagePlan：用户改为独立成卡或跳过时，下一条 AI 取消评价剥离', () => {
  const messages = qaMessages();
  const base = planMessagesByRules(messages);
  for (const action of ['card', 'skip']) {
    const resolved = resolveMessagePlan(messages, base, new Map([['u5', { action }]]));
    const u5 = resolved.find((item) => item.messageId === 'u5');
    const a6 = resolved.find((item) => item.messageId === 'a6');
    assert.equal(u5.action, action);
    assert.equal(u5.reason, action === 'skip' ? 'command' : 'question');
    assert.equal(a6.evalEndLine, null);
    assert.equal(a6.evalSnippet, undefined);
  }
  assert.equal(base.find((item) => item.messageId === 'a6').evalEndLine, 1, '基准计划保持不变');
});

test('resolveMessagePlan：用户改为合入时绑定最近前序 AI 并补算评价段', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '开场' },
    { id: 'a2', role: 'assistant', text: '请回答这个问题？' },
    { id: 'u3', role: 'user', text: '继续' },
    { id: 'a4', role: 'assistant', text: '评价不错。\n\n## 新知识\n内容' },
  ];
  const base = planMessagesByRules(messages);
  assert.equal(base[2].action, 'skip');
  assert.equal(base[3].evalEndLine, null);

  const resolved = resolveMessagePlan(messages, base, { u3: { action: 'merge_to_prev' } });
  assert.deepEqual(resolved[2], {
    messageId: 'u3',
    role: 'user',
    action: 'merge_to_prev',
    reason: 'answer',
    targetAssistantId: 'a2',
  });
  assert.equal(resolved[3].evalEndLine, 1);
  assert.equal(resolved[3].evalSnippet, '评价不错。');
});

test('resolveMessagePlan：前面没有 AI 时合入退回独立成卡', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '第一条' },
    { id: 'u2', role: 'user', text: '第二条' },
  ];
  const base = planMessagesByRules(messages);
  const resolved = resolveMessagePlan(messages, base, { u2: { action: 'merge_to_prev' } });
  assert.equal(resolved[1].action, 'card');
  assert.equal(resolved[1].targetAssistantId, undefined);
});

test('resolveMessagePlan：手动禁用评价剥离后置空，恢复后可重新补算', () => {
  const messages = qaMessages();
  const base = planMessagesByRules(messages);
  const disabled = resolveMessagePlan(messages, base, { a6: { disableEvalSplit: true } });
  const a6 = disabled.find((item) => item.messageId === 'a6');
  assert.equal(a6.evalEndLine, null);
  assert.equal(a6.evalSnippet, '');

  const restored = resolveMessagePlan(messages, base, { a6: { disableEvalSplit: false } });
  const restoredA6 = restored.find((item) => item.messageId === 'a6');
  assert.equal(restoredA6.evalEndLine, 1);
  assert.equal(restoredA6.evalSnippet, '回答正确。');
});

test('resolveMessagePlan：无手动覆盖时保留基准计划显式为 null 的评价段', () => {
  const messages = qaMessages();
  const base = planMessagesByRules(messages).map((item) =>
    item.messageId === 'a6' ? { ...item, evalEndLine: null, evalSnippet: undefined } : item,
  );
  const resolved = resolveMessagePlan(messages, base, new Map());
  const a6 = resolved.find((item) => item.messageId === 'a6');
  assert.equal(a6.evalEndLine, null, 'LLM 判定不拆分时不应被规则强行补算');
  assert.equal(a6.evalSnippet, undefined);
});

test('resolveMessagePlan：仍有其它合入前序 AI 的回答时不取消评价剥离', () => {
  const messages = [
    { id: 'u0', role: 'user', text: '开场' },
    { id: 'a1', role: 'assistant', text: '请回答这个问题？' },
    { id: 'u2', role: 'user', text: '第一个回答' },
    { id: 'u3', role: 'user', text: '继续' },
    { id: 'a4', role: 'assistant', text: '评价不错。\n\n## 新知识\n内容' },
  ];
  const base = planMessagesByRules(messages);
  const resolved = resolveMessagePlan(messages, base, {
    u2: { action: 'card' },
    u3: { action: 'merge_to_prev' },
  });
  assert.equal(resolved[2].action, 'card');
  assert.equal(resolved[3].action, 'merge_to_prev');
  assert.equal(resolved[3].targetAssistantId, 'a1');
  assert.equal(resolved[4].evalEndLine, 1, 'u3 仍指向前序 AI，评价段保留');
});

test('computeQaMergeSummary：未保存可选数、合并回答数与预计卡片数', () => {
  const messages = [
    { id: 'u1', role: 'user' },
    { id: 'a2', role: 'assistant' },
    { id: 'u3', role: 'user' },
    { id: 'a4', role: 'assistant' },
    { id: 'u5', role: 'user' },
  ];
  const plan = [
    { messageId: 'u1', role: 'user', action: 'card', reason: 'opening' },
    { messageId: 'a2', role: 'assistant', action: 'card', reason: 'assistant', evalEndLine: null },
    { messageId: 'u3', role: 'user', action: 'merge_to_prev', reason: 'answer', targetAssistantId: 'a2' },
    { messageId: 'a4', role: 'assistant', action: 'card', reason: 'assistant', evalEndLine: null },
    { messageId: 'u5', role: 'user', action: 'skip', reason: 'command' },
  ];
  const savedIds = new Set(['a2']);
  const selectedIds = new Set(['u1', 'u3', 'a4', 'u5']);

  assert.deepEqual(computeQaMergeSummary(messages, selectedIds, savedIds, plan, true), {
    total: 5,
    selectedCount: 4,
    aiCount: 1,
    userCount: 3,
    newCount: 4,
    existingCount: 0,
    unsavedTotal: 4,
    unsavedSelectableTotal: 3,
    mergedUserSelectedCount: 1,
    estimatedCards: 3,
  });

  const closed = computeQaMergeSummary(messages, selectedIds, savedIds, plan, false);
  assert.equal(closed.unsavedSelectableTotal, 4);
  assert.equal(closed.mergedUserSelectedCount, 0);
  assert.equal(closed.estimatedCards, 4);

  const withTargetSelected = computeQaMergeSummary(
    messages,
    new Set(['u1', 'a2', 'u3', 'a4']),
    savedIds,
    plan,
    true,
  );
  assert.equal(withTargetSelected.mergedUserSelectedCount, 1);
  assert.equal(withTargetSelected.estimatedCards, 3, '合入目标 AI 已选中时不重复计数');
});
