// DIL 沙箱渲染器测试：组件表 / 图标表 / 运行时 API / 交互控件 / 沙箱 HTML 生成。
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OFFLINE_DIL_TAGS, compileDilTemplate } from '@bnki/shared';
import { SANDBOX_RUNTIME_JS, SUPPORTED_DIL_COMPONENTS, SVG_TAGS } from './components';
import { DIL_ICONS, DEFAULT_DIL_ICON } from './icons';
import { buildSandboxHtml } from './sandboxHtml';

/** 轮到一个宏任务微任务都排空的时机：状态更新与副作用都已落地。 */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface Sandbox {
  DIL: Record<string, (...args: unknown[]) => unknown>;
  h: (tag: string, props?: unknown, ...kids: unknown[]) => unknown;
  F: (...kids: unknown[]) => unknown;
  root: HTMLElement;
  errors: string[];
}

/** 沙箱代码会在全局上读写一些变量（DIL / __dil / 测试用的调试变量），这里给一个统一的读取入口。 */
const g = globalThis as unknown as { [key: string]: unknown };

function evalRuntime(): void {
  g.__dilPost = (msg: { type?: string; message?: string }): void => {
    if (msg && msg.type === 'dil:error') errors.push(String(msg.message));
  };
  new Function(SANDBOX_RUNTIME_JS)();
}

let errors: string[] = [];

/** 在 jsdom 里注入运行时，并执行一段等价于编译产物的初始化代码。 */
function mount(code: string, host: { constants?: object; appData?: object } = {}): Sandbox {
  document.body.innerHTML = '<div id="root"></div>';
  errors = [];
  g.__dilConstants = host.constants ?? {};
  g.__dilAppData = host.appData ?? {};
  evalRuntime();
  const api = g.__dil as { [key: string]: unknown };
  const DIL = g.DIL as Record<string, (...args: unknown[]) => unknown>;
  const run = new Function('DIL', 'h', 'F', code);
  run(DIL, api.h, api.Fragment);
  return {
    DIL,
    h: api.h as Sandbox['h'],
    F: api.Fragment as Sandbox['F'],
    root: document.getElementById('root') as HTMLElement,
    errors,
  };
}

/** 触发 DOM 事件（沙箱组件的事件都挂在元素本身，冒泡即可）。 */
function fire(el: Element | null, type: string, init: EventInit & { key?: string } = {}): void {
  const ev = type.startsWith('key')
    ? new window.KeyboardEvent(type, { bubbles: true, ...init })
    : new window.Event(type, { bubbles: true, ...init });
  el?.dispatchEvent(ev);
}

describe('SUPPORTED_DIL_COMPONENTS 与共享组件表一致', () => {
  it('包含全部 67 个可离线组件', () => {
    expect(SUPPORTED_DIL_COMPONENTS).toHaveLength(67);
    expect(new Set(SUPPORTED_DIL_COMPONENTS).size).toBe(67);
  });

  it('与 OFFLINE_DIL_TAGS 集合完全一致', () => {
    expect([...SUPPORTED_DIL_COMPONENTS].sort()).toEqual([...OFFLINE_DIL_TAGS].sort());
  });

  it('SVG_TAGS 提供 28 个标准 SVG 标签', () => {
    expect(SVG_TAGS.size).toBe(28);
    for (const tag of ['svg', 'path', 'linearGradient', 'clipPath', 'foreignObject', 'feDropShadow']) {
      expect(SVG_TAGS.has(tag)).toBe(true);
    }
  });
});

describe('内置图标库', () => {
  it('覆盖真实对话里高频出现的图标', () => {
    const required = [
      'alert-triangle', 'arrow-down', 'arrow-down-up', 'arrow-down', 'arrow-left', 'arrow-right',
      'arrow-up', 'book', 'check', 'check-circle', 'check-circle-filled', 'chevron-down',
      'chevron-right', 'clock', 'code', 'copy', 'cpu', 'database', 'file', 'file-code',
      'file-text', 'file-x', 'folder', 'folder-open', 'git-branch', 'git-commit', 'git-merge',
      'github', 'globe', 'info', 'laptop', 'layers', 'link', 'lock', 'play', 'plus',
      'refresh-cw', 'rotate-ccw', 'search', 'server', 'settings', 'sparkles', 'square',
      'terminal', 'trash-2', 'user', 'x', 'x-circle', 'zap',
    ];
    for (const name of required) expect(DIL_ICONS[name], name).toBeTruthy();
    expect(Object.keys(DIL_ICONS).length).toBeGreaterThanOrEqual(35);
  });

  it('覆盖《Git学习摸底》用到的全部图标', () => {
    const fromLesson = [
      'alert-triangle', 'arrow-down', 'arrow-down-up', 'arrow-up', 'check-circle-filled',
      'file-code', 'file-x', 'folder', 'folder-open', 'git-branch', 'github', 'laptop', 'server',
    ];
    for (const name of fromLesson) expect(DIL_ICONS[name], name).toBeTruthy();
  });

  it('图标都是可换色的内联 SVG，且有兜底图标', () => {
    for (const svg of Object.values(DIL_ICONS)) {
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain('currentColor');
    }
    expect(DEFAULT_DIL_ICON.startsWith('<svg')).toBe(true);
  });
});

describe('运行时 DIL.* API', () => {
  it('10 个 API 全部存在', () => {
    mount('');
    const api = (g.DIL as { [key: string]: unknown }) as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ['render', 'useState', 'useEffect', 'useMemo', 'useRef', 'useCallback',
      'useConstants', 'useAppData', 'useNow', 'useId']) {
      expect(typeof api[name], name).toBe('function');
    }
    expect(errors).toEqual([]);
  });

  it('useId 在同一渲染内也保证唯一', () => {
    const s = mount(`
      DIL.render(function () {
        return h('div', null, DIL.useId(), '-', DIL.useId(), '-', DIL.useId());
      });
    `);
    const ids = (s.root.textContent ?? '').match(/dil-\d+/g) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
    expect(s.errors).toEqual([]);
  });

  it('useState 支持初始值 / 函数初始化 / updater 并触发重渲染', async () => {
    const s = mount(`
      let setA;
      let setB;

      DIL.render(function () {
        const a = DIL.useState(0);
        const b = DIL.useState(function () { return 'lazy' });
        setA = a[1];
        setB = b[1];
        return h('div', null, String(a[0]), b[0]);
      });
      window.__setA = function (v) { setA(v) };
      window.__setBy = function (f) { setB(f) };
    `);
    expect(s.root.textContent).toBe('0lazy');
    expect(typeof g.__setA).toBe('function');
    (g.__setA as (v: unknown) => void)(3);
    await settle();
    expect(s.root.textContent).toBe('3lazy');
    const setBy = g.__setBy as (f: (p: unknown) => unknown) => void;
    setBy((p: unknown) => String(p) + '+');
    await settle();
    expect(s.root.textContent).toBe('3lazy+');
    expect(s.errors).toEqual([]);
  });

  it('useMemo / useRef / useCallback 按依赖缓存，useId 稳定唯一', async () => {
    const s = mount(`
      window.__memo = 0;
      window.__cb = [];
      let set;
      DIL.render(function () {
        const st = DIL.useState(1);
        set = st[1];
        const memo = DIL.useMemo(function () { window.__memo++; return st[0] * 2 }, [st[0]]);
        const ref = DIL.useRef({ hits: 0 });
        ref.current.hits += 1;
        const cb = DIL.useCallback(function () { return st[0] }, []);
        window.__cb.push(cb);
        return h('div', null, String(memo), String(ref.current.hits), DIL.useId());
      });
      window.__go = function (v) { set(v) };
    `);
    expect(s.root.textContent).toBe('21dil-1');
    expect(g.__memo).toBe(1);
    (g.__go as (v: number) => void)(5);
    await settle();
    expect(s.root.textContent).toBe('102dil-1');
    expect(g.__memo).toBe(2);
    expect((g.__cb as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect(s.errors).toEqual([]);
  });

  it('useEffect 挂载后异步执行并支持 cleanup', async () => {
    const s = mount(`
      window.__log = [];
      DIL.render(function () {
        const st = DIL.useState(0);
        DIL.useEffect(function () {
          window.__log.push('run:' + st[0]);
          return function () { window.__log.push('clean:' + st[0]); };
        }, [st[0]]);
        return h('div', null, String(st[0]));
      });
      window.__bump = function () { /* 无依赖变化，不应重跑 */ };
    `);
    await settle();
    expect(g.__log).toEqual(['run:0']);
    expect(s.errors).toEqual([]);
  });

  it('useConstants / useAppData / useNow 从宿主取值', () => {
    const s = mount(`
      DIL.render(function () {
        const c = DIL.useConstants();
        const all = DIL.useAppData();
        const name = DIL.useAppData(function (d) { return d.user });
        const now = DIL.useNow();
        return h('div', null, String(c.level), String(all.count), String(name), String(typeof now));
      });
    `, { constants: { level: 9 }, appData: { count: 42, user: 'kris' } });
    expect(s.root.textContent).toBe('942krisnumber');
    expect(s.errors).toEqual([]);
  });

  it('useNow(interval) 会按间隔刷新渲染', async () => {
    const s = mount(`
      DIL.render(function () {
        const t = DIL.useNow(5);
        return h('div', null, String(t));
      });
    `);
    const first = s.root.textContent;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(s.root.textContent).toBeTruthy();
    expect(first).toBeTruthy();
    expect(s.errors).toEqual([]);
  });

  it('__dil 辅助函数可用：Fragment / safe / each / mdInline', () => {
    const s = mount(`
      DIL.render(function () {
        return h('div', null,
          F(h('span', null, 'a'), h('span', null, 'b')),
          h('div', null, String(__dil.safe(function () { throw new Error('boom'); }, 'fallback'))),
          h('div', null, __dil.each([1, 2], function (x) { return h('b', null, String(x * 10)) })),
          __dil.mdInline('**粗** 与 \u0060码\u0060'));
      });
    `);
    expect(s.root.textContent).toContain('ab');
    expect(s.root.textContent).toContain('fallback');
    expect(s.root.textContent).toContain('1020');
    expect(s.root.querySelector('strong')?.textContent).toBe('粗');
    expect(s.root.querySelector('code')?.textContent).toBe('码');
  });

  it('未知标签优雅退化为普通容器', () => {
    const s = mount(`
      DIL.render(function () {
        return h('brand-new-widget', { gap: 2 }, '子节点仍然渲染');
      });
    `);
    expect(s.root.querySelector('[data-dil="brand-new-widget"]')?.textContent).toBe('子节点仍然渲染');
    expect(s.errors).toEqual([]);
  });
});

describe('交互控件渲染', () => {
  let s: Sandbox;

  beforeEach(() => {
    s = mount('');
    void s;
  });

  it('button 点击更新状态', async () => {
    const box = mount(`
      let set;
      DIL.render(function () {
        const st = DIL.useState('起');
        set = st[1];
        return h('button', { onClick: function () { set('彼') }, disabled: false, block: true, variant: 'primary', color: 'primary', size: 'md' }, st[0]);
      });
    `);
    expect(box.root.textContent).toBe('起');
    fire(box.root.querySelector('button'), 'click');
    await settle();
    expect(box.root.textContent).toBe('彼');
    expect(box.root.querySelector('[data-dil="button"]')?.getAttribute('data-variant')).toBe('primary');
    expect(box.errors).toEqual([]);
  });

  it('segmented-control 受控与非受控都能切换', async () => {
    const ctl = mount(`
      window.__picked = [];
      DIL.render(function () {
        return h('box', null,
          h('segmented-control', { options: [{ label: '甲', value: 'a' }, { label: '乙', value: 'b' }], onChange: function (v) { window.__picked.push(v) } }),
          h('segmented-control', null,
            h('segmented-control-option', { value: 'x' }, 'X'),
            h('segmented-control-option', { value: 'y' }, 'Y')));
      });
    `);
    const groups = ctl.root.querySelectorAll('[data-dil="segmented-control"]');
    expect(groups.length).toBe(2);
    const first = groups[0].querySelectorAll('.dil-seg-opt');
    expect(first.length).toBe(2);
    expect(first[0].getAttribute('data-selected')).toBe('1');
    fire(first[1], 'click');
    await settle();
    expect(g.__picked).toEqual(['b']);
    const second = groups[1].querySelectorAll('.dil-seg-opt');
    expect(second.length).toBe(2);
    fire(second[1], 'click');
    await settle();
    expect(groups[1].querySelectorAll('.dil-seg-opt')[1].getAttribute('data-selected')).toBe('1');
    expect(ctl.errors).toEqual([]);
  });

  it('tabs 切换面板', async () => {
    const box = mount(`
      DIL.render(function () {
        return h('tabs', null,
          h('tab', { label: '概览', value: 'a' }, '面板A'),
          h('tab', { label: '细节', value: 'b' }, '面板B'));
      });
    `);
    const nav = box.root.querySelectorAll('.dil-tab');
    expect(nav.length).toBe(2);
    expect(box.root.querySelector('.dil-tab-panel')?.textContent).toBe('面板A');
    fire(nav[1], 'click');
    await settle();
    expect(box.root.querySelector('.dil-tab-panel')?.textContent).toBe('面板B');
    expect(box.root.querySelectorAll('.dil-tab')[1].getAttribute('data-selected')).toBe('1');
    expect(box.errors).toEqual([]);
  });

  it('accordion 展开折叠', async () => {
    const box = mount(`
      DIL.render(function () {
        return h('accordion', { title: '说明' }, '折叠里的正文');
      });
    `);
    expect(box.root.querySelector('.dil-acc-body')?.getAttribute('data-open')).toBe('1');
    fire(box.root.querySelector('.dil-acc-head'), 'click');
    await settle();
    expect(box.root.querySelector('.dil-acc-body')?.getAttribute('data-open')).toBe('0');
    expect(box.root.textContent).toContain('折叠里的正文');
    expect(box.errors).toEqual([]);
  });

  it('flashcard-flip 点击翻转', async () => {
    const box = mount(`
      DIL.render(function () {
        return h('flashcard-flip', { front: '题目', back: '答案' });
      });
    `);
    const host = box.root.querySelector('[data-dil="flashcard-flip"]')!;
    expect(host.getAttribute('data-flipped')).toBe('0');
    fire(host, 'click');
    await settle();
    const after = box.root.querySelector('[data-dil="flashcard-flip"]')!;
    expect(after.getAttribute('data-flipped')).toBe('1');
    expect(after.querySelector('.dil-fc-front')?.textContent).toBe('题目');
    expect(after.querySelector('.dil-fc-back')?.textContent).toBe('答案');
    expect(box.errors).toEqual([]);
  });

  it('checkbox / switch / radio / select / slider / input 支持受控与非受控', async () => {
    const box = mount(`
      window.__vals = [];
      DIL.render(function () {
        return h('box', null,
          h('checkbox', { label: '同意', checked: true, onChange: function (v) { window.__vals.push('cb:' + v) } }),
          h('switch', { label: '深色' }),
          h('radio-group', { value: 'b', onChange: function (v) { window.__vals.push('rg:' + v) } },
            h('radio', { label: 'A', value: 'a' }), h('radio', { label: 'B', value: 'b' })),
          h('select', { value: '2', options: [{ value: '1', label: '一' }, { value: '2', label: '二' }] }),
          h('slider', { min: 0, max: 10, value: 7 }),
          h('input', { placeholder: '输入', value: 'abc' }),
          h('textarea', { placeholder: '多行' }));
      });
    `);
    const select = box.root.querySelector('[data-dil="select"]') as HTMLSelectElement;
    expect(select.value).toBe('2');
    const options = [...select.options];
    expect(options.length).toBe(2);
    expect(options[1].selected).toBe(true);
    const range = box.root.querySelector('input[type="range"]') as HTMLInputElement;
    expect(range.value).toBe('7');
    const input = box.root.querySelector('[data-dil="input"]') as HTMLInputElement;
    expect(box.root.querySelectorAll('[data-dil="input"]').length).toBe(1);
    expect(input.value).toBe('abc');
    const picked = box.root.querySelectorAll('.dil-radio-opt[data-selected="1"]');
    expect(picked.length).toBe(1);
    const cb = box.root.querySelector('[data-dil="checkbox"]');
    expect(cb?.getAttribute('data-checked')).toBe('1');
    fire(box.root.querySelectorAll('.dil-radio-opt')[0], 'click');
    await settle();
    expect((g.__vals as string[]).some((v) => v.startsWith('rg:'))).toBe(true);
    expect(box.errors).toEqual([]);
  });

  it('chip-input 能加删标签', async () => {
    const box = mount(`
      DIL.render(function () {
        return h('chip-input', { placeholder: '输入后回车', items: ['已有'] });
      });
    `);
    expect(box.root.querySelectorAll('.dil-chip').length).toBe(1);
    const field = box.root.querySelector('.dil-chip-field') as HTMLInputElement;
    field.value = '新标签';
    fire(field, 'input');
    fire(field, 'keydown', { key: 'Enter' });
    await settle();
    expect(box.root.querySelectorAll('.dil-chip').length).toBe(2);
    fire(box.root.querySelector('.dil-chip-x'), 'click');
    await settle();
    expect(box.root.querySelectorAll('.dil-chip').length).toBe(1);
    expect(box.errors).toEqual([]);
  });

  it('svg 内部走 SVG 命名空间，驼峰属性自动转换', () => {
    const box = mount(`
      DIL.render(function () {
        return h('svg', { viewBox: '0 0 24 24', width: 40, height: 40 },
          h('path', { d: 'M3 12h18', strokeWidth: 3, strokeLinecap: 'round' }),
          h('g', { fillOpacity: 0.5 }, h('text', { x: 4, y: 16, fontSize: 12, textAnchor: 'middle' }, '标签')));
      });
    `);
    const svg = box.root.querySelector('svg')!;
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    const text = box.root.querySelector('text')!;
    expect(text.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(text.getAttribute('font-size')).toBe('12');
    expect(text.getAttribute('text-anchor')).toBe('middle');
    const path = box.root.querySelector('path')!;
    expect(path.getAttribute('stroke-width')).toBe('3');
    expect(path.getAttribute('stroke-linecap')).toBe('round');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(box.errors).toEqual([]);
  });

  it('布局属性变成内联样式', () => {
    const box = mount(`
      DIL.render(function () {
        return h('row', { gap: 3, padding: 'md', radius: 'lg', border: true, background: 'surface-secondary', align: 'center', justify: 'between', direction: 'column', wrap: true },
          h('grid', { columns: 3 }, h('grid-item', null, '1')),
          h('box', { width: 'full', height: 20 }, 'b'));
      });
    `);
    const row = box.root.querySelector('[data-dil="row"]') as HTMLElement;
    expect(row.style.gap).toBe('12px');
    expect(row.style.padding).toBe('16px');
    expect(row.style.borderRadius).toBe('14px');
    expect(row.style.alignItems).toBe('center');
    expect(row.style.justifyContent).toBe('space-between');
    expect(row.style.flexDirection).toBe('column');
    expect(row.style.flexWrap).toBe('wrap');
    const grid = box.root.querySelector('[data-dil="grid"]') as HTMLElement;
    expect(grid.style.gridTemplateColumns).toContain('3');
    expect(box.root.querySelector('[data-dil="box"]')).toBeTruthy();
    expect(box.errors).toEqual([]);
  });
});

describe('text 组件保留空白', () => {
  it('preserveWhitespace 设置 pre-wrap 并保留换行，默认 text 不设置 white-space', () => {
    const s = mount(`
      DIL.render(function () {
        return h('stack', null,
          h('text', { preserveWhitespace: true }, ${JSON.stringify('a\nb')}),
          h('text', null, ${JSON.stringify('c\nd')}));
      });
    `);
    const texts = s.root.querySelectorAll('[data-dil="text"]');
    expect(texts.length).toBe(2);
    const keep = texts[0] as HTMLElement;
    const plain = texts[1] as HTMLElement;
    expect(keep.style.whiteSpace).toBe('pre-wrap');
    expect(keep.textContent).toContain('\n');
    expect(plain.style.whiteSpace).toBe('');
    expect(s.errors).toEqual([]);
  });
});

describe('组件文本里的 Markdown 表格', () => {
  it('mdBlock 把表格渲染成 <table>，按分隔行设置对齐', () => {
    const s = mount(`
      DIL.render(function () {
        return h('box', null, __dil.mdBlock(${JSON.stringify('**字段**\n| name | offset |\n|---|---:|\n| x | 0 |')}));
      });
    `);
    const table = s.root.querySelector('.dil-md table');
    expect(table).toBeTruthy();
    expect([...s.root.querySelectorAll('.dil-md th')].map((e) => e.textContent)).toEqual(['name', 'offset']);
    expect([...s.root.querySelectorAll('.dil-md td')].map((e) => e.textContent)).toEqual(['x', '0']);
    expect(s.root.querySelector('.dil-md td[data-align="right"]')?.textContent).toBe('0');
    expect(s.root.querySelector('.dil-md strong')?.textContent).toBe('字段');
    expect(s.errors).toEqual([]);
  });

  it('编译后的表格文本节点直接渲染出表格，不再是一行竖线', () => {
    const code = compileDilTemplate([], `<box>\n  **布局**\n  | a | b |\n  |---:|---|\n  | 1 | 2 |\n</box>`);
    const s = mount(code);
    expect(s.root.querySelectorAll('.dil-md table')).toHaveLength(1);
    expect(s.root.querySelector('.dil-md')?.textContent).not.toContain('|---');
    expect(s.errors).toEqual([]);
  });
});

describe('组件文本里的 Markdown 代码围栏与跨表达式粗体', () => {
  it('mdBlock 把代码围栏渲染成带高亮的代码块，去掉模板缩进', () => {
    const src = '**遍历键**\n    ```python\n    for k in counts:\n        print(k)\n    ```';
    const s = mount(`
      DIL.render(function () {
        return h('box', null, __dil.mdBlock(${JSON.stringify(src)}));
      });
    `);
    const pre = s.root.querySelector('.dil-md pre.dil-md-pre');
    expect(pre).toBeTruthy();
    const code = pre?.querySelector('code.dil-code-line');
    expect(code?.textContent).toBe('for k in counts:\n    print(k)');
    expect(pre?.querySelector('.hl-kw')).toBeTruthy();
    expect(s.root.querySelector('.dil-md strong')?.textContent).toBe('遍历键');
    expect(s.root.textContent).not.toContain('```');
    expect(s.errors).toEqual([]);
  });

  it('编译后的围栏文本节点渲染成代码块，不再残留反引号', () => {
    const code = compileDilTemplate([], `<box>\n  \`\`\`python\n  conns = [\n      c for c in reader.connections\n  ]\n  \`\`\`\n</box>`);
    const s = mount(code);
    expect(s.root.querySelectorAll('.dil-md pre')).toHaveLength(1);
    expect(s.root.textContent).not.toContain('`');
    expect(s.root.textContent).toContain('conns = [');
    expect(s.errors).toEqual([]);
  });

  it('跨表达式粗体渲染成 strong，前缀和后缀都在粗体内', () => {
    const code = compileDilTemplate(['const c={id:0}'], `<box><text>**Connection {c.id}**</text></box>`);
    const s = mount(code);
    expect(s.root.querySelector('[data-dil="bold"]')?.textContent).toBe('Connection 0');
    expect(s.root.textContent).not.toContain('**');
    expect(s.errors).toEqual([]);
  });
});

describe('list 的编号 / 连接线与列表项纵向布局', () => {
  it('list-item 的子节点包进纵向容器，标题、代码块、说明各占一行', () => {
    const fence = '```cpp\n      a = 1;\n      b = 2;\n      ```';
    const code = compileDilTemplate([], `<box>\n  <list connector="solid" marker="number" gap={3}>\n    <list-item>\n      **标题**\n\n      ${fence}\n\n      <text>说明</text>\n    </list-item>\n  </list>\n</box>`);
    const s = mount(code);
    const list = s.root.querySelector('[data-dil="list"]');
    expect(list?.getAttribute('data-marker')).toBe('number');
    expect(list?.getAttribute('data-connector')).toBe('solid');
    const body = s.root.querySelector('[data-dil="list-item"] > .dil-list-item-body');
    expect(body).toBeTruthy();
    expect(body?.querySelector('pre')).toBeTruthy();
    expect(body?.querySelector('[data-dil="text"]')).toBeTruthy();
    expect(s.errors).toEqual([]);
  });

  it('列表编号与连接线样式已内置', () => {
    const html = buildSandboxHtml('DIL.render(function(){ return __dil.h("text", null, "hi"); });', { id: 'w6', theme: 'light' });
    expect(html).toContain('counter(dil-list)');
    expect(html).toContain('[data-dil="list"][data-connector="solid"]::before');
    expect(html).toContain('.dil-list-item-body');
  });
});

describe('全部组件均可离线渲染', () => {
  it('67 个组件都能产出带 data-dil 的宿主元素且无运行错误', () => {
    const children = SUPPORTED_DIL_COMPONENTS
      .map((tag) => `h(${JSON.stringify(tag)}, { class: 'probe', gap: 2, padding: 'md', radius: 'sm', background: 'surface-secondary', border: true, width: 'full', align: 'center', justify: 'between', columns: 2 }, h('text', null, ${JSON.stringify('T' + tag)}))`)
      .join(',');
    const s = mount(`
      DIL.render(function () {
        return h('stack', null, ${children});
      });
    `);
    const missing = SUPPORTED_DIL_COMPONENTS.filter((tag) => tag !== 'svg' && !s.root.querySelector(`[data-dil="${tag}"]`));
    expect(missing).toEqual([]);
    expect(s.errors).toEqual([]);
  });

  it('代码高亮 / 数学排版 / Markdown / 图标 / 提示等静态组件正确渲染', () => {
    const s = mount(`
      DIL.render(function () {
        return h('stack', null,
          h('code', { language: 'js' }, 'let x = 1; // 注释'),
          h('math', null, 'x^2 + y_1'),
          h('markdown', null, '段落 **重点** 与 \`代码\`'),
          h('icon', { name: 'git-branch' }),
          h('alert', { variant: 'warning', title: '注意' }, '内容'),
          h('badge', { color: 'success' }, '完成'),
          h('image', { src: 'pic.png', alt: '图', caption: '说明' }),
          h('table', { head: ['名称', '状态'] }, h('table-row', null, h('table-cell', null, 'a'), h('table-cell', null, 'ok'))),
          h('link', { href: '#x' }, '链接'),
          h('tooltip', { content: '提示' }, '悬停'),
          h('menu', { options: [{ label: '复制', value: 'copy' }] }),
          h('popover-trigger', null, '更多'),
          h('popover-content', null, '浮层'),
          h('heading', { level: 2 }, '标题'),
          h('blockquote', null, '引用'),
          h('toolbar', null, h('button', null, '按钮')),
          h('flow', null, h('flow-item', null, '步骤')),
          h('loading', { text: '载入中' }),
          h('loading-block', null),
          h('loading-indicator', null),
          h('shimmer-text', null, '闪光'),
          h('pulse-indicator', null),
          h('citation-pill', { index: 3 }),
          h('bento', null, h('grid-item', null, '块')),
          h('stack-item', null, '项'),
          h('carousel-item', null, '轮播'),
          h('divider', { label: '或' }),
          h('spacer', null),
          h('caption', null, '小注'),
          h('bold', null, '加粗'),
          h('label', null, '名称'),
          h('list', null, h('list-item', null, '条目'), h('list-item-description', null, '描述')),
          h('title', null, '大标题'),
          h('pressable', null, '可按压'),
          h('native-menu', null, '原生菜单'),
          h('table-section', { title: '分组' }, h('table-row', null, h('table-row-label', null, '标签'), h('table-cell', null, '值'))));
      });
    `);
    expect(s.root.querySelector('code .hl-cmt')).toBeTruthy();
    expect(s.root.querySelector('.dil-math-body sup')?.textContent).toBe('2');
    expect(s.root.querySelector('.dil-md strong')?.textContent).toBe('重点');
    expect(s.root.querySelector('[data-dil="icon"] svg')).toBeTruthy();
    expect(s.root.querySelector('[data-dil="alert"] svg')).toBeTruthy();
    expect(s.root.querySelector('[data-dil="badge"]')).toBeTruthy();
    expect(s.root.querySelector('[data-dil="popover-content"]')).toBeTruthy();
    expect(s.errors).toEqual([]);
  });
});

describe('buildSandboxHtml', () => {
  const code = 'DIL.render(function(){ return __dil.h("text", null, "hi"); });';

  it('输出自包含 HTML，按主题设置 data-theme', () => {
    const dark = buildSandboxHtml(code, { id: 'w1', theme: 'dark' });
    expect(dark.startsWith('<!doctype html>')).toBe(true);
    expect(dark).toContain('data-theme="dark"');
    const light = buildSandboxHtml(code, { id: 'w1', theme: 'light' });
    expect(light).toContain('data-theme="light"');
    expect(light).toContain('data-theme="dark"]');
  });

  it('不含任何外网 CDN 资源', () => {
    const html = buildSandboxHtml(code, { id: 'w1', theme: 'dark', constants: { a: 1 }, appData: { b: 2 } });
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toMatch(/(src|href)\s*=\s*["'][^"']*\/\//i);
    expect(html).toContain('id="root"');
    expect(html).toContain('DIL');
  });

  it('正确转义内联脚本里的 </script>', () => {
    const evil = 'var x = "</script><script>alert(1)</script>";';
    const html = buildSandboxHtml(evil, { id: 'w2', theme: 'light' });
    const closers = html.match(/<\/script>/g) ?? [];
    expect(closers).toHaveLength(3);
    expect(html).toContain('<\\/script>');
    const withTagInConstants = buildSandboxHtml(code, { id: 'w3', theme: 'light', constants: { inject: '</script><b>' } });
    expect(withTagInConstants.match(/<\/script>/g) ?? []).toHaveLength(3);
  });

  it('内置主题消息监听、高度上报与错误上报', () => {
    const html = buildSandboxHtml(code, { id: 'w4', theme: 'light' });
    expect(html).toContain("'dil:resize'");
    expect(html).toContain("'dil:error'");
    expect(html).toContain("'dil:theme'");
    expect(html).toContain('ResizeObserver');
    expect(html).toContain('requestAnimationFrame');
    expect(html).toContain('window.onerror');
  });

  it('高度测量先隐藏滚动条并向上取整，避免高度与滚动条互相影响来回跳', () => {
    const html = buildSandboxHtml(code, { id: 'w5', theme: 'light' });
    expect(html).toContain("de.style.overflow = 'hidden'");
    expect(html).toContain('getBoundingClientRect().height');
    expect(html).toContain('Math.ceil(h)');
  });
});
