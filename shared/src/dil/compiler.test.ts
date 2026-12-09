import { describe, expect, it } from 'vitest';
import { compileDilTemplate } from './compiler';

interface VNode {
  tag: string | symbol;
  props: Record<string, unknown> | null;
  children: unknown[];
}

const FRAG = Symbol('Fragment');

function runCompiled(code: string) {
  let rootFn: (() => unknown) | null = null;
  const states: unknown[] = [];
  let cursor = 0;
  let tree: unknown = null;

  const DIL = {
    render(fn: () => unknown) {
      rootFn = fn;
      cursor = 0;
      tree = fn();
    },
    useState<T>(init: T | (() => T)): [T, (v: T | ((prev: T) => T)) => void] {
      const idx = cursor++;
      if (!(idx in states)) {
        states[idx] = typeof init === 'function' ? (init as () => T)() : init;
      }
      const set = (next: T | ((prev: T) => T)) => {
        states[idx] = typeof next === 'function' ? (next as (p: T) => T)(states[idx] as T) : next;
        cursor = 0;
        tree = rootFn?.();
      };
      return [states[idx] as T, set];
    },
    useConstants: () => ({}),
    useAppData: () => ({}),
  };

  const __dil = {
    Fragment: FRAG,
    h(tag: string | symbol, props: Record<string, unknown> | null, ...rawChildren: unknown[]): VNode {
      const flat: unknown[] = [];
      const push = (c: unknown) => {
        if (c === null || c === undefined || typeof c === 'boolean') return;
        if (Array.isArray(c)) {
          for (const item of c) push(item);
        } else {
          flat.push(c);
        }
      };
      push(rawChildren);
      return { tag, props, children: flat };
    },
    safe<T>(fn: () => T, fallback: T): T {
      try {
        return fn();
      } catch {
        return fallback;
      }
    },
    each<T>(getList: () => unknown, renderItem: (item: T, index: number) => unknown): unknown[] {
      let list: unknown;
      try {
        list = getList();
      } catch {
        return [];
      }
      if (!Array.isArray(list)) return [];
      return list.map((item, i) => renderItem(item as T, i));
    },
    mdInline(text: string): VNode {
      return { tag: '__mdInline', props: null, children: [text] };
    },
    mdBlock(text: string): VNode {
      return { tag: '__mdBlock', props: null, children: [text] };
    },
  };

  const fn = new Function('DIL', '__dil', code);
  fn(DIL, __dil);
  return { getTree: () => tree as VNode };
}

function findAll(node: unknown, pred: (n: VNode) => boolean, out: VNode[] = []): VNode[] {
  if (!node || typeof node !== 'object') return out;
  const v = node as VNode;
  if (pred(v)) out.push(v);
  for (const c of v.children ?? []) findAll(c, pred, out);
  return out;
}

/** 收集树里所有字符串子节点（文本节点在测试 harness 里就是字符串） */
function collectStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') { out.push(node); return out; }
  if (!node || typeof node !== 'object') return out;
  for (const c of (node as VNode).children ?? []) collectStrings(c, out);
  return out;
}

describe('compileDilTemplate', () => {
  it('编译并执行 git commit 交互模板（useState / #each / #if / 模板字符串 / onClick）', () => {
    const bodies = ['const [committed,setCommitted]=DIL.useState(false)'];
    const src = `
<card gap={3}>
  <svg viewBox="0 0 340 146" width="100%">
    {#each ["A","B","C","D"].slice(0,committed?4:3) as v,i}
      <circle cx={35+i*90} cy="94" r="19" stroke={i===3?"#16a34a":"#64748b"}/>
      <text x={35+i*90} y="99">{v}</text>
      {#if i>0}
        <path d={\`M\${15+i*90} 94 H\${55+(i-1)*90}\`} stroke="currentColor"/>
      {/if}
    {/each}
  </svg>
  <button block onClick={()=>setCommitted(true)} disabled={committed}>git commit</button>
</card>`;
    const code = compileDilTemplate(bodies, src);
    const { getTree } = runCompiled(code);

    expect(findAll(getTree(), (n) => n.tag === 'circle')).toHaveLength(3);
    expect(findAll(getTree(), (n) => n.tag === 'path')).toHaveLength(2);
    const btn = findAll(getTree(), (n) => n.tag === 'button')[0];
    expect(btn.props?.block).toBe(true);
    expect(btn.props?.disabled).toBe(false);

    (btn.props?.onClick as () => void)();
    expect(findAll(getTree(), (n) => n.tag === 'circle')).toHaveLength(4);
    expect(findAll(getTree(), (n) => n.tag === 'path')).toHaveLength(3);
    const btnAfter = findAll(getTree(), (n) => n.tag === 'button')[0];
    expect(btnAfter.props?.disabled).toBe(true);
  });

  it('编译并执行多分支 3 段切换模板（segmented-control + 对象数组 #each + 多 #if）', () => {
    const bodies = ['const [step,setStep]=DIL.useState("0")', 'const n=Number(step)'];
    const src = `
<card gap={3}>
  <segmented-control value={step} onChange={setStep} options={[{"label":"初始状态","value":"0"},{"label":"开发新功能","value":"1"},{"label":"修复 Bug","value":"2"}]}/>
  <svg viewBox="0 0 340 235">
    {#each [{x:32,y:113,v:"A"},{x:92,y:113,v:"B"},{x:152,y:113,v:"C"}] as p}
      <circle cx={p.x} cy={p.y} r="15"/>
    {/each}
    {#if n>=1}
      {#each [{x:222,v:"D"},{x:298,v:"E"}] as p}
        <circle cx={p.x} cy="170" r="16"/>
      {/each}
    {/if}
    {#if n===2}
      <circle cx="222" cy="55" r="16"/>
    {/if}
  </svg>
</card>`;
    const code = compileDilTemplate(bodies, src);
    const { getTree } = runCompiled(code);

    expect(findAll(getTree(), (n) => n.tag === 'circle')).toHaveLength(3);
    const seg = findAll(getTree(), (n) => n.tag === 'segmented-control')[0];
    const onChange = seg.props?.onChange as (v: string) => void;
    onChange('1');
    expect(findAll(getTree(), (n) => n.tag === 'circle')).toHaveLength(5);
    onChange('2');
    expect(findAll(getTree(), (n) => n.tag === 'circle')).toHaveLength(6);
  });

  it('支持 {:else if} / {:else}、对象字面量属性与布尔简写属性', () => {
    const bodies = ['const [mode,setMode]=DIL.useState("a")'];
    const src = `
<box border style={{color:"red"}}>
  {#if mode==="a"}
    <text>分支A</text>
  {:else if mode==="b"}
    <text>分支B</text>
  {:else}
    <text>其他分支</text>
  {/if}
  <button onClick={()=>setMode("b")}>切B</button>
  <button onClick={()=>setMode("c")}>切C</button>
</box>`;
    const { getTree } = runCompiled(compileDilTemplate(bodies, src));
    expect(getTree().props?.border).toBe(true);
    expect(getTree().props?.style).toEqual({ color: 'red' });
    expect(findAll(getTree(), (n) => n.tag === 'text')[0].children).toEqual(['分支A']);

    const [btnB, btnC] = findAll(getTree(), (n) => n.tag === 'button');
    (btnB.props?.onClick as () => void)();
    expect(findAll(getTree(), (n) => n.tag === 'text')[0].children).toEqual(['分支B']);

    (btnC.props?.onClick as () => void)();
    expect(findAll(getTree(), (n) => n.tag === 'text')[0].children).toEqual(['其他分支']);
  });

  it('非 SVG 文本中的粗体和行内代码走 mdInline，SVG 内文本不走 mdInline', () => {
    const src = `
<card>
  <text>**GitHub 远程仓库** \`git clone\`</text>
  <svg viewBox="0 0 100 40">
    <text x="10" y="20">**原样**</text>
  </svg>
</card>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const mdNodes = findAll(getTree(), (n) => n.tag === '__mdInline');
    expect(mdNodes).toHaveLength(1);
    expect(mdNodes[0].children[0]).toContain('**GitHub 远程仓库**');

    const svg = findAll(getTree(), (n) => n.tag === 'svg')[0];
    const svgText = findAll(svg, (n) => n.tag === 'text')[0];
    expect(svgText.children).toEqual(['**原样**']);
  });

  it('文本节点里的 Markdown 表格编译成 mdBlock，走块级渲染', () => {
    const src = `
<box>
  **fields：描述单个点内部的布局**
  | name | offset | datatype | count |
  |---|---:|---:|---:|
  | x | 0 | 7 | 1 |
</box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const blocks = findAll(getTree(), (n) => n.tag === '__mdBlock');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].children[0]).toContain('| name | offset | datatype | count |');
    expect(findAll(getTree(), (n) => n.tag === '__mdInline')).toHaveLength(0);
  });

  it('<code> 子节点按原样文本处理，表格语法不转成 mdBlock', () => {
    const src = `<box><code>| a | b |
|---|---|
| 1 | 2 |</code></box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    expect(findAll(getTree(), (n) => n.tag === '__mdBlock')).toHaveLength(0);
    const code = findAll(getTree(), (n) => n.tag === 'code')[0];
    expect(collectStrings(code).join('')).toContain('| a | b |');
  });

  it('<escape> 内的表格语法原样保留，不转成 mdBlock', () => {
    const src = `<box><escape>| a | b |
|---|---|
| 1 | 2 |</escape></box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    expect(findAll(getTree(), (n) => n.tag === '__mdBlock')).toHaveLength(0);
    const box = findAll(getTree(), (n) => n.tag === 'box')[0];
    expect(collectStrings(box).join('')).toContain('| a | b |');
  });

  it('`<escape>` 标签内部原样保留文本，不当作标签解析', () => {
    const src = `<box><escape><<<<<<< HEAD</escape></box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const box = findAll(getTree(), (n) => n.tag === 'box')[0];
    expect(collectStrings(box)).toContain('<<<<<<< HEAD');
  });

  it('文本节点里的 HTML 实体只解码一次，不再双重转义', () => {
    const src = `<text>+&lt;&lt;&lt; A &gt;&gt;&gt;</text>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const text = findAll(getTree(), (n) => n.tag === 'text')[0];
    expect(text.children).toEqual(['+<<< A >>>']);
  });

  it('跨表达式 `**{expr}**` 编译成 bold 组件，不留下字面 `**`', () => {
    const src = `<box>{#each [{name:"甲"},{name:"乙"}] as item}<text>**{item.name}**</text>{/each}</box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const bolds = findAll(getTree(), (n) => n.tag === 'bold');
    expect(bolds.map((b) => b.children)).toEqual([['甲'], ['乙']]);
    expect(collectStrings(getTree()).filter((s) => s.includes('**'))).toEqual([]);
  });

  it('跨表达式粗体支持前缀在文本开头、后缀在文本末尾的写法', () => {
    const src = `<box>{#each [{id:0},{id:1}] as c}<text>**Connection {c.id}**</text>{/each}</box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const bolds = findAll(getTree(), (n) => n.tag === 'bold');
    expect(bolds.map((b) => b.children)).toEqual([['Connection ', 0], ['Connection ', 1]]);
    expect(collectStrings(getTree()).filter((s) => s.includes('**'))).toEqual([]);
  });

  it('跨表达式粗体把表达式之后的文字也并入粗体', () => {
    const src = `<box><text>**{gap} ms**</text></box>`;
    const bodies = ['const gap=5'];
    const { getTree } = runCompiled(compileDilTemplate(bodies, src));
    const bolds = findAll(getTree(), (n) => n.tag === 'bold');
    expect(bolds.map((b) => b.children)).toEqual([[5, ' ms']]);
    expect(collectStrings(getTree()).filter((s) => s.includes('**'))).toEqual([]);
  });

  it('跨表达式粗体支持前后都有文字的写法', () => {
    const src = `<box><text>**msg：{kind} 对象**</text></box>`;
    const bodies = ['const kind="PointCloud2"'];
    const { getTree } = runCompiled(compileDilTemplate(bodies, src));
    const bolds = findAll(getTree(), (n) => n.tag === 'bold');
    expect(bolds.map((b) => b.children)).toEqual([['msg：', 'PointCloud2', ' 对象']]);
    expect(collectStrings(getTree()).filter((s) => s.includes('**'))).toEqual([]);
  });

  it('跨表达式粗体支持多个表达式（如 **{a} / {b}**）', () => {
    const src = `<box><text>**{idx+1} / {total}**</text></box>`;
    const bodies = ['const idx=0', 'const total=5'];
    const { getTree } = runCompiled(compileDilTemplate(bodies, src));
    const bolds = findAll(getTree(), (n) => n.tag === 'bold');
    expect(bolds.map((b) => b.children)).toEqual([[1, ' / ', 5]]);
    expect(collectStrings(getTree()).filter((s) => s.includes('**'))).toEqual([]);
  });

  it('行内代码里的花括号按原样文本处理，不当作表达式', () => {
    const src = `<box><text>**report.json**
\`{"count": 65}\`</text></box>`;
    const code = compileDilTemplate([], src);
    expect(code).not.toContain('__dil.safe(() => ("count"');
    const { getTree } = runCompiled(code);
    expect(collectStrings(getTree()).join('')).toContain('{"count": 65}');
  });

  it('围栏里的花括号按原样文本处理，不当作表达式', () => {
    const src = `<box>
\`\`\`json
{
  "topic": "/imu"
}
\`\`\`
</box>`;
    const code = compileDilTemplate([], src);
    expect(code).toContain('__dil.mdBlock(');
    expect(code).not.toContain('__dil.safe(() => (');
    const { getTree } = runCompiled(code);
    const blocks = findAll(getTree(), (n) => n.tag === '__mdBlock');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].children[0]).toContain('"topic": "/imu"');
  });

  it('代码围栏文本编译成 mdBlock，不再走 mdInline', () => {
    const src = `<box>
  **遍历键**
  \`\`\`python
  for k in counts:
      print(k)
  \`\`\`
</box>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const blocks = findAll(getTree(), (n) => n.tag === '__mdBlock');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].children[0]).toContain('```python');
    const mdInlineTexts = findAll(getTree(), (n) => n.tag === '__mdInline').map((n) => String(n.children[0]));
    expect(mdInlineTexts.filter((s) => s.includes('```'))).toEqual([]);
  });

  it('表达式抛异常时由 __dil.safe 兜底不崩溃', () => {
    const src = `<card><text>{notDefinedVar.foo}</text></card>`;
    const { getTree } = runCompiled(compileDilTemplate([], src));
    const text = findAll(getTree(), (n) => n.tag === 'text')[0];
    expect(text.children).toEqual(['']);
  });
});
