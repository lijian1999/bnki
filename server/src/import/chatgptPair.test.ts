// 问答合卡切分引擎与双段渲染测试。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatgptMessage } from './chatgpt';
import {
  analyzeConversationByRules,
  analyzeConversationWithLlm,
  findRuleEvalEndLine,
  formatMergedBack,
  formatUserAnswerQuote,
  hasTrailingQuestion,
  isCommandUserMessage,
  makeEvalSnippet,
  renderSplitAssistantMarkdown,
  sanitizeEvalEndLine,
  splitAssistantText,
} from './chatgptPair';

function msg(id: string, role: 'user' | 'assistant', text: string): ChatgptMessage {
  return { id, role, contentType: 'text', text };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('流程词与提问信号', () => {
  it('识别常见流程词与空消息', () => {
    for (const t of ['开始', '继续', '继续吧', '好的！', 'OK', 'okay。', '明白', '收到~', '下一题', '  go  ', '']) {
      expect(isCommandUserMessage(t)).toBe(true);
    }
    for (const t of ['开始学习 Docker', '这是问题吗？', '请解释一下', '继续讲网络']) {
      expect(isCommandUserMessage(t)).toBe(false);
    }
  });

  it('末尾 500 字里出现问号或提问关键词才算提问', () => {
    expect(hasTrailingQuestion('讲完了。\n\n思考题：Docker 是什么？')).toBe(true);
    expect(hasTrailingQuestion('这是基础诊断，请回答。')).toBe(true);
    expect(hasTrailingQuestion('下面是下一道题')).toBe(true);
    expect(hasTrailingQuestion('全部讲完了，没有别的内容。')).toBe(false);
    expect(hasTrailingQuestion(`${'很长'.repeat(300)}？`)).toBe(true);
  });
});

describe('findRuleEvalEndLine', () => {
  it('找到第一个可切分的标题行，返回评价段最后一行', () => {
    const text = '答得很好。\n\n## 下一节\n\nDocker 是一个容器平台。';
    expect(findRuleEvalEndLine(text)).toBe(1);
  });

  it('开头就是标题或没有标题时返回 null', () => {
    expect(findRuleEvalEndLine('# 标题\n\n正文')).toBeNull();
    expect(findRuleEvalEndLine('只有正文，没有标题')).toBeNull();
    expect(findRuleEvalEndLine('评价\n\n## 下一节')).toBe(1);
  });

  it('围栏代码块里的 # 行不算标题', () => {
    const text = '答得很好。\n\n```\n# 这是代码注释\n```\n\n## 下一节\n\n正文';
    expect(findRuleEvalEndLine(text)).toBe(5);
  });

  it('未闭合的 DIL 块里的标题不算标题', () => {
    const text = '先看图示。\n<box>\n# 盒子里的标题\n</box>\n\n## 下一节';
    expect(findRuleEvalEndLine(text)).toBe(4);
    expect(findRuleEvalEndLine('先看图示。\n<box>\n# 盒子里的标题\n内容')).toBeNull();
  });

  it('列表项 list-item 不会被当成未闭合的 list', () => {
    const text = '评价\n\n<list-item>条目</list-item>\n\n## 下一节';
    expect(findRuleEvalEndLine(text)).toBe(3);
  });
});

describe('makeEvalSnippet', () => {
  it('去掉标记、折叠空白并截断到 80 字', () => {
    const text = '> **答得不错**，`思路` 很清晰。\n\n## 下一节';
    expect(makeEvalSnippet(text, 1)).toBe('答得不错，思路 很清晰。');
    const long = `${'字'.repeat(100)}\n\n## 下一节`;
    expect(makeEvalSnippet(long, 0)?.length).toBe(80);
    expect(makeEvalSnippet(text, null)).toBeUndefined();
    expect(makeEvalSnippet(text, -1)).toBeUndefined();
  });
});

describe('analyzeConversationByRules', () => {
  it('开场白、标准问答、流程词与评价切分', () => {
    const messages = [
      msg('u0', 'user', '开始'),
      msg('a1', 'assistant', '我们学习 Docker。\n\n思考题：容器和虚拟机有什么区别？'),
      msg('u2', 'user', '不知道'),
      msg('a3', 'assistant', '没关系。\n\n## 一、容器是什么\n\n容器共享内核。'),
      msg('u4', 'user', '继续'),
      msg('a5', 'assistant', '好的，我们继续讲镜像。'),
    ];
    const items = analyzeConversationByRules(messages);
    expect(items.map((i) => [i.messageId, i.action, i.reason])).toEqual([
      ['u0', 'card', 'opening'],
      ['a1', 'card', 'assistant'],
      ['u2', 'merge_to_prev', 'answer'],
      ['a3', 'card', 'assistant'],
      ['u4', 'skip', 'command'],
      ['a5', 'card', 'assistant'],
    ]);
    expect(items[1].evalEndLine).toBeNull();
    expect(items[2].targetAssistantId).toBe('a1');
    expect(items[3].evalEndLine).toBe(1);
    expect(items[3].evalSnippet).toBe('没关系。');
  });

  it('长篇中途新提问独立成卡，紧跟的回答不被错切', () => {
    const messages = [
      msg('u0', 'user', '开始'),
      msg('a1', 'assistant', '请回答：什么是容器？'),
      msg('u2', 'user', '不清楚'),
      msg('a3', 'assistant', '没关系。\n\n## 下一节\n\n继续讲容器。'),
      msg('u4', 'user', `${'我想换个话题，'.repeat(20)}那镜像和容器到底有什么区别？`),
      msg('a5', 'assistant', '这是新问题。\n\n## 回答\n\n区别如下。'),
    ];
    const items = analyzeConversationByRules(messages);
    expect(items[3].evalEndLine).toBe(1);
    expect(items[4]).toMatchObject({ action: 'card', reason: 'question' });
    expect(items[5].evalEndLine).toBeNull();
  });

  it('AI 没有提问信号时用户消息独立成卡', () => {
    const messages = [
      msg('u0', 'user', '开始'),
      msg('a1', 'assistant', '这是完整讲解，没有提问。'),
      msg('u2', 'user', '那我再问一个：为什么？'),
    ];
    const items = analyzeConversationByRules(messages);
    expect(items[2]).toMatchObject({ action: 'card', reason: 'question' });
  });
});

describe('sanitizeEvalEndLine', () => {
  it('越界、非整数、空段都拒绝', () => {
    const text = 'a\n\n## b\n\nc';
    expect(sanitizeEvalEndLine(text, 1)).toBe(1);
    expect(sanitizeEvalEndLine(text, 4)).toBeNull();
    expect(sanitizeEvalEndLine(text, -1)).toBeNull();
    expect(sanitizeEvalEndLine(text, 1.5)).toBeNull();
    expect(sanitizeEvalEndLine('a\n\n## b', 0)).toBe(0);
    expect(sanitizeEvalEndLine('\n\n## b\n\n正文', 0)).toBeNull();
    expect(sanitizeEvalEndLine('a\n\n## b\n\n', 3)).toBeNull();
  });

  it('代码块内与未闭合 DIL 块内都拒绝', () => {
    const fenced = '```\ncode\n```\n\n正文';
    expect(sanitizeEvalEndLine(fenced, 1)).toBeNull();
    expect(sanitizeEvalEndLine(fenced, 2)).toBe(2);
    const boxed = '<box>\n内容\n\n正文';
    expect(sanitizeEvalEndLine(boxed, 1)).toBeNull();
  });
});

describe('formatUserAnswerQuote / formatMergedBack', () => {
  it('多条回答各自成引用块，空行分隔', () => {
    expect(formatUserAnswerQuote(['第一行\n第二行', '第二段回答'])).toBe(
      '> **我的回答**：第一行\n> 第二行\n\n> **我的回答**：第二段回答',
    );
    expect(formatUserAnswerQuote([''])).toBe('');
  });

  it('背面拼接用户回答与评价段', () => {
    expect(formatMergedBack(['我的答案'], '答得不错。')).toBe('> **我的回答**：我的答案\n\n答得不错。');
    expect(formatMergedBack(['我的答案'], '  ')).toBe('> **我的回答**：我的答案');
    expect(formatMergedBack([], '只有评价')).toBe('只有评价');
    expect(formatMergedBack([], '')).toBe('');
  });
});

describe('splitAssistantText', () => {
  it('有效切分行按行拆分，无效时整条留在正面', () => {
    const text = '评价段\n\n## 下一节\n\n正文';
    expect(splitAssistantText(text, 1)).toEqual({ evalText: '评价段\n', mainText: '## 下一节\n\n正文' });
    expect(splitAssistantText(text, null)).toEqual({ evalText: '', mainText: text });
    expect(splitAssistantText(text, 99)).toEqual({ evalText: '', mainText: text });
  });
});

describe('renderSplitAssistantMarkdown 共享截图队列', () => {
  it('前后两段按文档顺序各消费 1 张截图，不错位', () => {
    const text = '<box gap={1}>第一段图示</box>\n\n## 下一节\n\n<box gap={1}>第二段图示</box>';
    const images = [
      { messageId: 'a1', domIndex: 0, type: 'component', dataUrl: pngDataUrl(0) },
      { messageId: 'a1', domIndex: 1, type: 'component', dataUrl: pngDataUrl(1) },
    ];
    const paths: string[] = [];
    const result = renderSplitAssistantMarkdown(text, 1, images, {
      saveMedia: (bytes) => {
        const path = `media/img-${bytes[0]}.png`;
        paths.push(path);
        return { path, created: true };
      },
      messageId: 'a1',
    });
    expect(result.evalMarkdown).toContain('media/img-0.png');
    expect(result.mainMarkdown).toContain('media/img-1.png');
    expect(result.evalMarkdown).not.toContain('media/img-1.png');
    expect(result.mainMarkdown).not.toContain('media/img-0.png');
    expect(result.media).toBe(2);
    expect(result.fallback).toBe(0);
    expect(result.report.visualNodes).toBe(2);
    expect(result.report.componentImages).toBe(2);
    expect(paths).toEqual(['media/img-0.png', 'media/img-1.png']);
  });

  it('没有有效切分行时单段渲染', () => {
    const text = '<box gap={1}>唯一图示</box>';
    const result = renderSplitAssistantMarkdown(
      text,
      null,
      [{ messageId: 'a1', domIndex: 0, type: 'component', dataUrl: pngDataUrl(2) }],
      { saveMedia: (bytes) => ({ path: `media/img-${bytes[0]}.png`, created: true }) },
    );
    expect(result.evalMarkdown).toBe('');
    expect(result.mainMarkdown).toContain('media/img-2.png');
    expect(result.media).toBe(1);
  });
});

describe('analyzeConversationWithLlm', () => {
  const cfg = {
    llmEnabled: true,
    llmBaseUrl: 'http://127.0.0.1:12345/v1/',
    llmModel: 'local-model',
    llmApiKey: 'key',
  };
  const messages = [
    msg('u0', 'user', '开始'),
    msg('a1', 'assistant', '请回答思考题：Docker 是什么？'),
    msg('u2', 'user', '不清楚'),
    msg('a3', 'assistant', '没关系。\n\n## 下一节\n\nDocker 是容器平台。'),
  ];

  function jsonResponse(content: string): { ok: boolean; status: number; json: () => Promise<unknown> } {
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
  }

  it('正常返回 JSON（含 ```json 包裹）时使用 LLM 结果', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(
        '```json\n' +
          JSON.stringify({
            items: [
              { messageId: 'u0', action: 'card', reason: 'opening', evalEndLine: null },
              { messageId: 'a1', action: 'card', reason: 'assistant', evalEndLine: null },
              { messageId: 'u2', action: 'merge_to_prev', reason: 'answer', evalEndLine: null },
              { messageId: 'a3', action: 'card', reason: 'assistant', evalEndLine: 1 },
            ],
          }) +
          '\n```',
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await analyzeConversationWithLlm(messages, cfg);
    expect(result.source).toBe('llm');
    expect(result.items.map((i) => i.messageId)).toEqual(['u0', 'a1', 'u2', 'a3']);
    expect(result.items[2]).toMatchObject({ action: 'merge_to_prev', targetAssistantId: 'a1' });
    expect(result.items[3].evalEndLine).toBe(1);
    expect(result.items[3].evalSnippet).toBe('没关系。');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:12345/v1/chat/completions');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer key');
    const payload = JSON.parse(String((init as RequestInit).body));
    expect(payload).toMatchObject({ model: 'local-model', temperature: 0, max_tokens: 4096, stream: false });
    // 行号必须与原文一一对应：a3 的 4 行都在提示词里
    const prompt = String(payload.messages[1].content);
    for (let i = 0; i < 5; i++) expect(prompt).toContain(`L${i}: `);
  });

  it('越界或切在代码块内的 evalEndLine 被安全修正', async () => {
    const fenced = '答得不错。\n\n```\n# 代码注释\n```\n\n## 下一节\n\n正文';
    const msgs = [
      msg('u0', 'user', '开始'),
      msg('a1', 'assistant', '请回答：这是什么？'),
      msg('u2', 'user', '不知道'),
      msg('a3', 'assistant', fenced),
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonResponse(
        JSON.stringify({
          items: [
            { messageId: 'u0', action: 'card', reason: 'opening', evalEndLine: null },
            { messageId: 'a1', action: 'card', reason: 'assistant', evalEndLine: null },
            { messageId: 'u2', action: 'merge_to_prev', reason: 'answer', evalEndLine: null },
            { messageId: 'a3', action: 'card', reason: 'assistant', evalEndLine: 99 },
          ],
        }),
      ),
    ));
    const result = await analyzeConversationWithLlm(msgs, cfg);
    expect(result.source).toBe('llm');
    // 越界后回退到规则值（标题在第 6 行 → 5）
    expect(result.items[3].evalEndLine).toBe(5);

    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonResponse(
        JSON.stringify({
          items: [
            { messageId: 'u0', action: 'card', reason: 'opening', evalEndLine: null },
            { messageId: 'a1', action: 'card', reason: 'assistant', evalEndLine: null },
            { messageId: 'u2', action: 'merge_to_prev', reason: 'answer', evalEndLine: null },
            { messageId: 'a3', action: 'card', reason: 'assistant', evalEndLine: 3 },
          ],
        }),
      ),
    ));
    const second = await analyzeConversationWithLlm(msgs, cfg);
    expect(second.source).toBe('llm');
    expect(second.items[3].evalEndLine).toBe(5);
  });

  it('网络错误、非 JSON、超时都降级为规则并带 warning', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('boom');
    }));
    const netFail = await analyzeConversationWithLlm(messages, cfg);
    expect(netFail.source).toBe('rule');
    expect(netFail.warning).toContain('boom');
    expect(netFail.items.length).toBe(messages.length);

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse('这不是 JSON')));
    const jsonFail = await analyzeConversationWithLlm(messages, cfg);
    expect(jsonFail.source).toBe('rule');
    expect(jsonFail.warning).toBeTruthy();

    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      (init as RequestInit).signal?.addEventListener('abort', () => reject(new Error('aborted')));
    })));
    const pending = analyzeConversationWithLlm(messages, cfg);
    await vi.advanceTimersByTimeAsync(30_000);
    const timeout = await pending;
    expect(timeout.source).toBe('rule');
    expect(timeout.warning).toContain('超时');
  });

  it('未启用或地址为空时不发起 fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const disabled = await analyzeConversationWithLlm(messages, { ...cfg, llmEnabled: false });
    expect(disabled.source).toBe('rule');
    const emptyUrl = await analyzeConversationWithLlm(messages, { ...cfg, llmBaseUrl: '   ' });
    expect(emptyUrl.source).toBe('rule');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('merge_to_prev 前面没有 AI 时降级为独立卡片', async () => {
    const msgs = [msg('u0', 'user', '开始'), msg('u1', 'user', '这是什么？')];
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonResponse(
        JSON.stringify({
          items: [
            { messageId: 'u0', action: 'merge_to_prev', reason: 'answer', evalEndLine: null },
            { messageId: 'u1', action: 'merge_to_prev', reason: 'answer', evalEndLine: null },
          ],
        }),
      ),
    ));
    const result = await analyzeConversationWithLlm(msgs, cfg);
    expect(result.source).toBe('llm');
    expect(result.items[0]).toMatchObject({ action: 'card' });
    expect(result.items[1]).toMatchObject({ action: 'card' });
  });
});

function pngDataUrl(byte: number): string {
  return `data:image/png;base64,${Buffer.from([byte, byte, byte, 0]).toString('base64')}`;
}
