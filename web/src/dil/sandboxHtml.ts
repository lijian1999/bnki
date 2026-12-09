/**
 * 沙箱 HTML 生成器：把编译后的 DIL 代码打包成一份完全自包含、可离线的 HTML，
 * 交给宿主用 `<iframe sandbox="allow-scripts" srcDoc={...}>` 渲染。
 *
 * 不加载任何外部资源（无 CDN、无网络请求），亮/暗主题靠内置 CSS 变量切换。
 */
import { SANDBOX_RUNTIME_JS } from './components';

export interface SandboxOptions {
  id: string;
  theme: 'light' | 'dark';
  constants?: Record<string, unknown> | undefined;
  appData?: Record<string, unknown> | undefined;
}

/** 亮色 / 暗色设计令牌，命名对齐 DIL 的 surface / foreground / semantic 体系。 */
const CSS_TOKENS = `
:root {
  color-scheme: light;
  --dil-bg: #f5f6f8;
  --dil-panel: #ffffff;
  --dil-panel-2: #f8f9fb;
  --dil-soft: #eef0f4;
  --dil-text: #1c1c1f;
  --dil-muted: #6b6b72;
  --dil-faint: #9b9ba2;
  --dil-line: #e6e6ea;
  --dil-line-2: #d7d7de;
  --dil-accent: #3b82f6;
  --dil-accent-soft: #e8f0fe;
  --dil-info: #3b82f6;
  --dil-success: #16a34a;
  --dil-warning: #d97706;
  --dil-danger: #dc2626;
  --dil-code-bg: #f4f4f6;
  --dil-shadow: 0 1px 2px rgba(17, 17, 26, .05), 0 2px 10px rgba(17, 17, 26, .05);
  --dil-radius: 12px;
  --dil-gap: 10px;
  --dil-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --dil-bg: #17181b;
  --dil-panel: #202124;
  --dil-panel-2: #26272b;
  --dil-soft: #2d2f34;
  --dil-text: #ececf1;
  --dil-muted: #a1a1ab;
  --dil-faint: #6e6e78;
  --dil-line: #33353b;
  --dil-line-2: #44464d;
  --dil-accent: #63b0ff;
  --dil-accent-soft: #1e2f4a;
  --dil-info: #63b0ff;
  --dil-success: #4ade80;
  --dil-warning: #fbbf24;
  --dil-danger: #f87171;
  --dil-code-bg: #1b1c1f;
  --dil-shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 2px 12px rgba(0, 0, 0, .3);
}
`;

/** 67 个组件的样式；全部按 data-dil 属性选择，避免与用户传入的 class 冲突。 */
const CSS_COMPONENTS = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--dil-bg);
  color: var(--dil-text);
  font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
#root { display: block; padding: 12px; }
[hidden] { display: none !important; }
img { max-width: 100%; }
a { color: var(--dil-accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.dil-frag { display: contents; }
[data-dil="icon"] { display: inline-flex; align-items: center; line-height: 1; color: inherit; }
[data-dil="icon"][data-spin="1"] .dil-glyph { animation: dil-spin 1s linear infinite; }
[data-dil="glyph"], .dil-glyph { display: inline-flex; align-items: center; line-height: 1; }
.dil-glyph svg { width: 1em; height: 1em; }
[data-dil="text"], [data-dil="caption"], [data-dil="bold"], [data-dil="label"],
[data-dil="badge"], [data-dil="tooltip"], [data-dil="citation-pill"],
[data-dil="shimmer-text"], [data-dil="pulse-indicator"], [data-dil="math"],
[data-dil="loading-indicator"] { display: inline-block; vertical-align: middle; }

/* —— 布局容器 —— */
[data-dil="box"], [data-dil="card"], [data-dil="column"], [data-dil="stack"],
[data-dil="accordion"], [data-dil="alert"], [data-dil="blockquote"],
[data-dil="table-section"], [data-dil="flow"], [data-dil="popover-content"],
[data-dil="carousel-item"], [data-dil="tab"] {
  display: flex; flex-direction: column; gap: var(--dil-gap); position: relative;
}
[data-dil="row"], [data-dil="toolbar"] { display: flex; flex-direction: row; gap: var(--dil-gap); align-items: center; flex-wrap: nowrap; }
[data-dil="stack-item"], [data-dil="grid-item"], [data-dil="flow-item"] { min-width: 0; }
[data-dil="spacer"] { flex: 1 1 auto; min-height: 8px; }
[data-dil="divider"] { height: 1px; background: var(--dil-line); margin: 4px 0; position: relative; }
[data-dil="divider"][data-style="dashed"] { background: repeating-linear-gradient(90deg, var(--dil-line-2) 0 6px, transparent 6px 12px); }
[data-dil="divider"] .dil-divider-label {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  background: var(--dil-bg); padding: 0 10px; color: var(--dil-faint); font-size: 12px;
}
[data-dil="card"] { background: var(--dil-panel); border: 1px solid var(--dil-line); border-radius: var(--dil-radius); padding: 16px; box-shadow: var(--dil-shadow); }
[data-dil="box"] { padding: 12px; background: var(--dil-panel); border: 1px solid var(--dil-line); border-radius: var(--dil-radius); }
[data-dil="grid"] { display: grid; gap: var(--dil-gap); grid-template-columns: repeat(2, minmax(0, 1fr)); }
[data-dil="bento"] { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
[data-dil="column"] > * , [data-dil="stack"] > * { min-width: 0; }

/* —— 排印 —— */
[data-dil="heading"], [data-dil="title"] { margin: 0; font-weight: 650; letter-spacing: -.01em; line-height: 1.3; }
[data-dil="heading"][data-level="1"], [data-dil="title"][data-level="1"] { font-size: 22px; }
[data-dil="heading"][data-level="2"], [data-dil="title"][data-level="2"] { font-size: 18px; }
[data-dil="heading"][data-level="3"], [data-dil="title"][data-level="3"] { font-size: 16px; }
[data-dil="heading"][data-level="4"], [data-dil="title"][data-level="4"] { font-size: 14px; }
[data-dil="text"][data-size="sm"] { font-size: 12.5px; }
[data-dil="text"][data-size="lg"] { font-size: 16px; }
[data-dil="text"][data-block="1"] { display: block; }
[data-dil="text"][data-tone="muted"], [data-dil="text"][data-muted="1"] { color: var(--dil-muted); }
[data-dil="text"][data-strong="1"] { font-weight: 600; }
[data-dil="caption"] { color: var(--dil-muted); font-size: 12px; }
[data-dil="bold"] { font-weight: 650; }
[data-dil="blockquote"] {
  margin: 0; padding: 10px 14px; border-left: 3px solid var(--dil-line-2);
  background: var(--dil-panel-2); border-radius: 0 10px 10px 0; color: var(--dil-muted);
}
[data-dil="link"] { cursor: pointer; }
[data-dil="math"] { font-family: var(--dil-mono); font-size: 13.5px; }
[data-dil="math"][data-block="1"] { display: block; text-align: center; padding: 6px 0; }
[data-dil="math"] sup, [data-dil="math"] sub { font-size: .7em; }
[data-dil="math"] i { font-style: italic; }

/* —— 列表 / 表格 —— */
[data-dil="list"] { display: flex; flex-direction: column; gap: 6px; position: relative; }
[data-dil="list-item"] { display: flex; align-items: flex-start; gap: 10px; position: relative; }
[data-dil="list-item"]::before {
  content: ""; flex: 0 0 auto; width: 6px; height: 6px; margin-top: 8px;
  border-radius: 50%; background: var(--dil-faint);
}
[data-dil="list-item"][data-marker="none"]::before { display: none; }
/* 列表项内容纵向排列：标题、代码块、说明各占一行。 */
.dil-list-item-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
/* 列表级 marker="number"：按出现顺序自动编号。 */
[data-dil="list"][data-marker="number"] { counter-reset: dil-list; }
[data-dil="list"][data-marker="number"] > [data-dil="list-item"] { counter-increment: dil-list; }
[data-dil="list"][data-marker="number"] > [data-dil="list-item"]::before {
  content: counter(dil-list); width: 20px; height: auto; background: none;
  color: var(--dil-muted); font-size: 12px; line-height: 1.6; margin-top: 2px;
  text-align: center; border-radius: 0;
}
[data-dil="list"][data-marker="number"] > [data-dil="list-item"][data-index]::before { content: attr(data-index); }
/* connector="solid"：在 marker 列画一条贯穿各项的竖线（画在内容之前，标记盖在上面）。 */
[data-dil="list"][data-connector="solid"]::before {
  content: ""; position: absolute; left: 3px; top: 16px; bottom: 30px; width: 1px;
  background: var(--dil-line-2);
}
[data-dil="list"][data-marker="number"][data-connector="solid"]::before { left: 10px; top: 22px; bottom: 27px; }
[data-dil="list-item-description"] { color: var(--dil-muted); font-size: 12.5px; }
[data-dil="table"] { display: block; border: 1px solid var(--dil-line); border-radius: 10px; overflow: hidden; background: var(--dil-panel); }
[data-dil="table-row"], .dil-tr { display: grid; grid-auto-flow: column; align-items: center; gap: 10px; padding: 9px 12px; }
[data-dil="table-row"] + [data-dil="table-row"] { border-top: 1px solid var(--dil-line); }
[data-dil="table-row"][data-selected="1"] { background: var(--dil-accent-soft); }
[data-dil="table-cell"] { min-width: 0; font-size: 13px; }
[data-dil="table-cell"][data-align="center"] { text-align: center; }
[data-dil="table-cell"][data-align="right"] { text-align: right; }
[data-dil="table-row-label"] { font-weight: 600; color: var(--dil-muted); font-size: 12.5px; }
.dil-thead { background: var(--dil-panel-2); }
.dil-th { font-weight: 600; color: var(--dil-muted); font-size: 12px; letter-spacing: .02em; text-transform: uppercase; }
[data-dil="table-section"] { border-top: 1px solid var(--dil-line); }
.dil-section-label { padding: 8px 12px 0; color: var(--dil-faint); font-size: 11.5px; text-transform: uppercase; }

/* —— 控件 —— */
[data-dil="button"] {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  border: 1px solid var(--dil-line-2); background: var(--dil-panel); color: var(--dil-text);
  font: inherit; font-weight: 550; font-size: 13px; padding: 8px 14px; border-radius: 10px;
  cursor: pointer; transition: background .12s, border-color .12s, transform .06s;
}
[data-dil="button"]:hover:not([disabled]) { background: var(--dil-panel-2); }
[data-dil="button"]:active:not([disabled]) { transform: translateY(1px); }
[data-dil="button"][disabled] { opacity: .5; cursor: not-allowed; }
[data-dil="button"][data-block="1"] { display: flex; width: 100%; }
[data-dil="button"][data-variant="primary"] { background: var(--dil-text); border-color: var(--dil-text); color: var(--dil-panel); }
[data-dil="button"][data-variant="primary"][data-color="danger"] { background: var(--dil-danger); border-color: var(--dil-danger); color: #fff; }
[data-dil="button"][data-variant="primary"][data-color="success"] { background: var(--dil-success); border-color: var(--dil-success); color: #fff; }
[data-dil="button"][data-variant="ghost"] { background: transparent; border-color: transparent; }
[data-dil="button"][data-variant="ghost"]:hover:not([disabled]) { background: var(--dil-soft); }
[data-dil="button"][data-variant="outline"] { background: transparent; border-color: var(--dil-line-2); }
[data-dil="button"][data-color="danger"] { color: var(--dil-danger); border-color: var(--dil-danger); }
[data-dil="button"][data-color="success"] { color: var(--dil-success); border-color: var(--dil-success); }
[data-dil="button"][data-size="sm"] { padding: 4px 10px; font-size: 12px; }
[data-dil="button"][data-size="lg"] { padding: 11px 18px; font-size: 14px; }
[data-dil="pressable"] { cursor: pointer; border-radius: 10px; transition: background .12s, transform .06s; }
[data-dil="pressable"]:hover { background: var(--dil-soft); }
[data-dil="pressable"]:active { transform: scale(.99); }
[data-dil="pressable"][disabled] { opacity: .5; pointer-events: none; }

[data-dil="input"], [data-dil="textarea"], [data-dil="select"], [data-dil="slider"] {
  font: inherit; font-size: 13.5px; color: var(--dil-text); background: var(--dil-panel);
  border: 1px solid var(--dil-line-2); border-radius: 10px; padding: 8px 11px; width: 100%;
}
[data-dil="input"]:focus, [data-dil="textarea"]:focus, [data-dil="select"]:focus { outline: 2px solid var(--dil-accent); outline-offset: -1px; }
[data-dil="textarea"] { min-height: 74px; resize: vertical; }
[data-dil="slider"] { padding: 0; height: 24px; accent-color: var(--dil-accent); border: 0; }
[data-dil="select"] { appearance: none; }

[data-dil="checkbox"], [data-dil="switch"], [data-dil="radio"] {
  display: inline-flex; align-items: center; gap: 9px; cursor: pointer; font-size: 13.5px;
}
[data-dil="checkbox"] input, [data-dil="switch"] input, [data-dil="radio"] input { position: absolute; opacity: 0; width: 0; height: 0; }
[data-dil="checkbox"] .dil-ctl-box {
  width: 18px; height: 18px; border-radius: 6px; border: 1.5px solid var(--dil-line-2);
  display: inline-flex; align-items: center; justify-content: center; background: var(--dil-panel);
}
[data-dil="checkbox"][data-checked="1"] .dil-ctl-box { background: var(--dil-accent); border-color: var(--dil-accent); }
[data-dil="checkbox"] .dil-ctl-tick { display: none; color: #fff; font-size: 12px; }
[data-dil="checkbox"][data-checked="1"] .dil-ctl-tick { display: inline-flex; }
[data-dil="switch"] .dil-switch-track {
  width: 38px; height: 22px; border-radius: 999px; background: var(--dil-line-2); position: relative; transition: background .16s;
}
[data-dil="switch"] .dil-switch-knob {
  position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: left .16s;
}
[data-dil="switch"][data-checked="1"] .dil-switch-track { background: var(--dil-accent); }
[data-dil="switch"][data-checked="1"] .dil-switch-knob { left: 19px; }
[data-dil="radio"] .dil-ctl-box, [data-dil="radio"]::before {
  content: ""; width: 17px; height: 17px; border-radius: 50%; border: 1.5px solid var(--dil-line-2); background: var(--dil-panel);
}
[data-dil="radio"] { display: inline-flex; }
[data-dil="radio"]::before { margin-right: 9px; }
[data-dil="radio"][data-checked="1"]::before { border: 5px solid var(--dil-accent); }
[data-dil="radio-group"] { display: flex; flex-direction: column; gap: 8px; }
[data-dil="radio-group"] .dil-radio-opt {
  display: flex; align-items: center; gap: 9px; cursor: pointer; padding: 8px 11px;
  border: 1px solid var(--dil-line); border-radius: 10px; background: var(--dil-panel);
}
[data-dil="radio-group"] .dil-radio-opt[data-selected="1"] { border-color: var(--dil-accent); background: var(--dil-accent-soft); }
[data-dil="radio-group"] input[type="radio"] { position: absolute; opacity: 0; width: 0; height: 0; }
.dil-ctl-text { line-height: 1.4; }

[data-dil="segmented-control"] {
  display: inline-flex; padding: 3px; gap: 3px; background: var(--dil-soft);
  border-radius: 11px; border: 1px solid var(--dil-line);
}
[data-dil="segmented-control"] .dil-seg-opt {
  padding: 6px 14px; border-radius: 8px; font-size: 13px; cursor: pointer; color: var(--dil-muted);
  display: inline-flex; align-items: center; gap: 6px; transition: background .14s, color .14s;
}
[data-dil="segmented-control"] .dil-seg-opt[data-selected="1"] {
  background: var(--dil-panel); color: var(--dil-text); box-shadow: var(--dil-shadow); font-weight: 550;
}
[data-dil="segmented-control"][data-size="sm"] .dil-seg-opt { padding: 3px 10px; font-size: 12px; }
[data-dil="segmented-control-option"] { cursor: inherit; }

[data-dil="tabs"] { display: flex; flex-direction: column; gap: 12px; }
.dil-tabs-nav { display: flex; gap: 4px; border-bottom: 1px solid var(--dil-line); }
.dil-tab {
  padding: 8px 13px; font-size: 13px; color: var(--dil-muted); cursor: pointer;
  border-bottom: 2px solid transparent; margin-bottom: -1px;
}
.dil-tab:hover { color: var(--dil-text); }
.dil-tab[data-selected="1"] { color: var(--dil-text); border-bottom-color: var(--dil-accent); font-weight: 550; }
.dil-tab-panel { min-height: 40px; }

[data-dil="accordion"] { border: 1px solid var(--dil-line); border-radius: 12px; background: var(--dil-panel); overflow: hidden; }
.dil-acc-head {
  display: flex; align-items: center; gap: 9px; padding: 11px 14px; cursor: pointer;
  font-weight: 550; font-size: 13.5px; background: var(--dil-panel-2);
}
.dil-acc-head:hover { background: var(--dil-soft); }
.dil-chev { display: inline-flex; transition: transform .18s; color: var(--dil-muted); }
[data-dil="accordion"][data-open="1"] .dil-chev { transform: rotate(0deg); }
[data-dil="accordion"][data-open="0"] .dil-chev { transform: rotate(-90deg); }
.dil-acc-title { flex: 1 1 auto; }
.dil-acc-body { padding: 12px 14px; }
.dil-acc-body[data-open="0"] { display: none; }

[data-dil="flashcard-flip"] {
  position: relative; min-height: 110px; cursor: pointer; border-radius: 14px;
  border: 1px solid var(--dil-line); background: var(--dil-panel); box-shadow: var(--dil-shadow); padding: 16px;
}
.dil-fc-face { display: block; }
.dil-fc-front { font-size: 16px; font-weight: 550; }
.dil-fc-back { color: var(--dil-success); }
[data-dil="flashcard-flip"][data-flipped="0"] .dil-fc-back { display: none; }
[data-dil="flashcard-flip"][data-flipped="1"] .dil-fc-front { display: none; }
.dil-fc-empty { color: var(--dil-faint); }

[data-dil="chip-input"] {
  display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 7px 9px;
  background: var(--dil-panel); border: 1px solid var(--dil-line-2); border-radius: 11px;
}
.dil-chip {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 6px 3px 9px;
  background: var(--dil-accent-soft); color: var(--dil-text); border-radius: 8px; font-size: 12.5px;
}
.dil-chip-x { cursor: pointer; font-size: 11px; opacity: .6; display: inline-flex; }
.dil-chip-x:hover { opacity: 1; }
.dil-chip-field { flex: 1 1 90px; min-width: 90px; border: 0; outline: 0; background: transparent; color: var(--dil-text); font: inherit; font-size: 13px; }

[data-dil="menu"], [data-dil="native-menu"] {
  display: flex; flex-direction: column; gap: 2px; padding: 5px; min-width: 160px;
  background: var(--dil-panel); border: 1px solid var(--dil-line); border-radius: 11px; box-shadow: var(--dil-shadow);
}
.dil-menu-item {
  padding: 7px 10px; border-radius: 8px; cursor: pointer; font-size: 13px;
  display: flex; align-items: center; gap: 8px;
}
.dil-menu-item:hover { background: var(--dil-soft); }
.dil-menu-item[data-selected="1"] { background: var(--dil-accent-soft); font-weight: 550; }

[data-dil="popover-trigger"] { cursor: pointer; }
[data-dil="popover-content"] {
  display: none; position: absolute; z-index: 30; top: calc(100% + 6px); left: 0;
  min-width: 200px; max-width: 340px; padding: 11px 13px; background: var(--dil-panel);
  border: 1px solid var(--dil-line); border-radius: 12px; box-shadow: var(--dil-shadow-lg, var(--dil-shadow));
}
[data-pop="1"] > [data-dil="popover-content"] { display: block; }

[data-dil="tooltip"] { position: relative; border-bottom: 1px dashed var(--dil-line-2); cursor: help; }
[data-dil="tooltip"]::after {
  content: attr(data-tip); position: absolute; bottom: calc(100% + 7px); left: 50%; transform: translateX(-50%);
  background: var(--dil-text); color: var(--dil-panel); padding: 5px 9px; border-radius: 8px;
  font-size: 12px; white-space: nowrap; opacity: 0; pointer-events: none; transition: opacity .14s; z-index: 40;
}
[data-dil="tooltip"]:hover::after { opacity: 1; }
[data-dil="tooltip"][data-placement="bottom"]::after { bottom: auto; top: calc(100% + 7px); }

/* —— 提示 / 状态 / 装饰 —— */
[data-dil="badge"] {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px;
  font-size: 11.5px; font-weight: 550; background: var(--dil-soft); color: var(--dil-muted);
  border: 1px solid transparent;
}
[data-dil="badge"][data-color="info"], [data-dil="badge"][data-color="primary"] { background: var(--dil-accent-soft); color: var(--dil-accent); }
[data-dil="badge"][data-color="success"] { background: rgba(22, 163, 74, .14); color: var(--dil-success); }
[data-dil="badge"][data-color="warning"], [data-dil="badge"][data-color="caution"] { background: rgba(217, 119, 6, .14); color: var(--dil-warning); }
[data-dil="badge"][data-color="danger"] { background: rgba(220, 38, 38, .12); color: var(--dil-danger); }
[data-dil="badge"][data-variant="outline"] { background: transparent; border-color: currentColor; }
[data-dil="badge"][data-variant="solid"] { background: var(--dil-text); color: var(--dil-panel); }
[data-dil="badge"][data-dot="1"]::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

[data-dil="alert"] { flex-direction: row; align-items: flex-start; gap: 11px; padding: 12px 14px; border-radius: 12px; border-left: 3px solid var(--dil-info); background: var(--dil-panel); border-top: 1px solid var(--dil-line); border-right: 1px solid var(--dil-line); border-bottom: 1px solid var(--dil-line); }
[data-dil="alert"][data-tone="info"] { border-left-color: var(--dil-info); background: var(--dil-accent-soft); }
[data-dil="alert"][data-tone="success"] { border-left-color: var(--dil-success); background: rgba(22, 163, 74, .08); }
[data-dil="alert"][data-tone="warning"], [data-dil="alert"][data-tone="caution"] { border-left-color: var(--dil-warning); background: rgba(217, 119, 6, .08); }
[data-dil="alert"][data-tone="danger"] { border-left-color: var(--dil-danger); background: rgba(220, 38, 38, .07); }
.dil-alert-icon { flex: 0 0 auto; margin-top: 2px; }
.dil-alert-body { display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-width: 0; }
.dil-alert-title { font-weight: 600; }

[data-dil="code"] {
  margin: 0; padding: 12px 14px; background: var(--dil-code-bg); color: var(--dil-text);
  border: 1px solid var(--dil-line); border-radius: 11px; overflow-x: auto;
  font-family: var(--dil-mono); font-size: 12.8px; line-height: 1.65;
}
.dil-code-line { display: block; white-space: pre-wrap; word-break: break-word; font-family: inherit; }
.hl-kw { color: #b91c8f; }
.hl-str { color: #15803d; }
.hl-num { color: #b45309; }
.hl-cmt { color: var(--dil-faint); font-style: italic; }
:root[data-theme="dark"] .hl-kw { color: #f472b6; }
:root[data-theme="dark"] .hl-str { color: #86efac; }
:root[data-theme="dark"] .hl-num { color: #fbbf24; }

[data-dil="markdown"] { line-height: 1.7; }
.dil-md p { margin: 0 0 9px; }
.dil-md p:last-child { margin-bottom: 0; }
.dil-md h3 { margin: 6px 0; font-size: 15px; }
.dil-md ul, .dil-md ol { margin: 0 0 9px; padding-left: 20px; }
.dil-md li { margin: 3px 0; }
.dil-md code { font-family: var(--dil-mono); font-size: .88em; background: var(--dil-soft); padding: 1px 5px; border-radius: 6px; }
.dil-md strong { font-weight: 650; }
.dil-md table { width: 100%; border-collapse: collapse; margin: 0 0 9px; font-size: 13px; }
.dil-md table:last-child { margin-bottom: 0; }
.dil-md th, .dil-md td { padding: 7px 10px; border-bottom: 1px solid var(--dil-line); text-align: left; vertical-align: top; }
.dil-md th { font-weight: 600; color: var(--dil-text); }
.dil-md tbody tr:last-child td { border-bottom: none; }
.dil-md th[data-align="right"], .dil-md td[data-align="right"] { text-align: right; }
.dil-md th[data-align="center"], .dil-md td[data-align="center"] { text-align: center; }
.dil-md pre { margin: 0 0 9px; padding: 12px 14px; background: var(--dil-code-bg); border: 1px solid var(--dil-line); border-radius: 11px; overflow-x: auto; font-family: var(--dil-mono); font-size: 12.8px; line-height: 1.65; }
.dil-md pre:last-child { margin-bottom: 0; }
.dil-md pre code { display: block; background: none; padding: 0; border-radius: 0; font-size: inherit; white-space: pre-wrap; word-break: break-word; }
.dil-md-link { color: var(--dil-accent); border-bottom: 1px dashed currentColor; cursor: pointer; }

[data-dil="image"] { display: flex; flex-direction: column; gap: 7px; }
.dil-img { display: block; width: 100%; border-radius: 11px; border: 1px solid var(--dil-line); object-fit: cover; }
[data-dil="image"][data-broken="1"] .dil-img { display: none; }
.dil-img-caption { color: var(--dil-muted); font-size: 12px; text-align: center; }

[data-dil="loading"] { display: inline-flex; align-items: center; gap: 9px; color: var(--dil-muted); font-size: 13px; }
.dil-spinner, [data-dil="loading-indicator"] {
  width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--dil-line-2);
  border-top-color: var(--dil-accent); display: inline-block; animation: dil-spin .8s linear infinite;
}
[data-dil="loading-indicator"][data-size="sm"] { width: 12px; height: 12px; }
[data-dil="loading-indicator"][data-size="lg"] { width: 22px; height: 22px; }
@keyframes dil-spin { to { transform: rotate(360deg); } }
[data-dil="loading-block"] { display: flex; flex-direction: column; gap: 8px; }
[data-dil="loading-block"] > * { display: none; }
[data-dil="loading-block"]::before { content: ""; height: 14px; border-radius: 7px; background: linear-gradient(90deg, var(--dil-soft) 25%, var(--dil-panel-2) 50%, var(--dil-soft) 75%); background-size: 300% 100%; animation: dil-shimmer 1.4s ease infinite; }
@keyframes dil-shimmer { 0% { background-position: 300% 0; } 100% { background-position: -300% 0; } }
[data-dil="shimmer-text"] {
  background: linear-gradient(90deg, var(--dil-muted), var(--dil-text), var(--dil-muted));
  background-size: 300% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: dil-shimmer 2.4s linear infinite;
}
[data-dil="pulse-indicator"] {
  width: 9px; height: 9px; border-radius: 50%; background: var(--dil-info);
  display: inline-block; animation: dil-pulse 1.6s ease-out infinite;
}
[data-dil="pulse-indicator"][data-color="success"] { background: var(--dil-success); }
[data-dil="pulse-indicator"][data-color="warning"] { background: var(--dil-warning); }
[data-dil="pulse-indicator"][data-color="danger"] { background: var(--dil-danger); }
@keyframes dil-pulse { 0% { box-shadow: 0 0 0 0 currentColor; opacity: .9; } 100% { box-shadow: 0 0 0 8px transparent; opacity: .55; } }
[data-dil="citation-pill"] {
  display: inline-flex; align-items: center; padding: 0 7px; height: 18px; border-radius: 9px;
  background: var(--dil-soft); color: var(--dil-muted); font-size: 11px; font-weight: 600; cursor: pointer;
}
[data-dil="citation-pill"]::before { content: attr(data-index); }
[data-dil="carousel-item"] { border-radius: 12px; overflow: hidden; }
[data-dil="flow"] { gap: 4px; }
[data-dil="flow-item"] { position: relative; padding: 9px 12px; border: 1px solid var(--dil-line); border-radius: 11px; background: var(--dil-panel); }
[data-dil="flow-item"]::after {
  content: ""; position: absolute; left: 50%; bottom: -8px; width: 1px; height: 7px; background: var(--dil-line-2);
}
[data-dil="flow-item"]:last-child::after { display: none; }
[data-dil="toolbar"] { justify-content: flex-start; }
[data-dil="svg"] { overflow: visible; display: block; }
svg[data-dil="svg"] { overflow: visible; }
[data-dil="caption"], [data-dil="bold"] { line-height: inherit; }
[data-dil="spacer"][hidden] { display: none; }
[data-unknown] { display: block; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;

/** 内联脚本安全化：避免 `</script>` 提前闭合标签。 */
function inlineScript(source: string): string {
  return source.replace(/<\/(script)/gi, '<\\/$1');
}

/** JSON 内联安全化：把 `<` 转成 Unicode 转义，杜绝任何标签注入。 */
function inlineJson(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** 生成沙箱 HTML：自包含、离线、亮/暗主题、带高度上报与错误上报。 */
export function buildSandboxHtml(compiledCode: string, opts: SandboxOptions): string {
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const id = inlineJson(opts.id);
  const init = [
    'window.__dilId = ' + id + ';',
    'window.__dilConstants = ' + inlineJson(opts.constants ?? {}) + ';',
    'window.__dilAppData = ' + inlineJson(opts.appData ?? {}) + ';',
    // 高度上报：内容变化 / 每次渲染后都通知宿主，宿主据此调整 iframe 高度。
    'var __dilLastH = -1;',
    'function __dilMeasure() {',
    // 测量时临时隐藏滚动条：滚动条会挤占内容宽度，让代码块折行、内容变高；
    // 宿主又按上报高度调整 iframe，高度一变滚动条又消失 —— 两者互相影响会无限来回跳。
    '  var de = document.documentElement;',
    '  var prevOverflow = de.style.overflow;',
    // 隐藏滚动条可能把滚动位置夹回 0，先记下来，测完再还原。
    '  var prevScroll = de.scrollTop;',
    '  de.style.overflow = \'hidden\';',
    // 只测 body：documentElement.scrollHeight 等于 iframe 当前视口高，会把短组件撑高、长组件测偏小。
    '  var rectH = document.body.getBoundingClientRect().height;',
    '  var h = Math.max(document.body.scrollHeight || 0, rectH || 0, 80);',
    '  de.style.overflow = prevOverflow;',
    '  if (prevScroll) de.scrollTop = prevScroll;',
    // 向上取整：亚像素高度（如 280.4）截成 280 会让宿主设的高度比内容矮，滚动条再次出现。
    '  h = Math.ceil(h);',
    '  if (h === __dilLastH) return;',
    '  __dilLastH = h;',
    '  try { window.parent.postMessage({ type: \'dil:resize\', id: window.__dilId, height: h }, \'*\'); } catch (e) {}',
    '}',
    'window.__dilAfterRender = function () {',
    '  if (window.requestAnimationFrame) requestAnimationFrame(__dilMeasure);',
    '  else setTimeout(__dilMeasure, 0);',
    '};',
    // 首次渲染后内容可能还在变化（字体加载、图片解码），补几次重新测量。
    'window.addEventListener(\'load\', __dilMeasure);',
    'if (document.fonts && document.fonts.ready) {',
    '  document.fonts.ready.then(function () { __dilMeasure(); });',
    '}',
    'setTimeout(__dilMeasure, 100);',
    'if (window.ResizeObserver) {',
    '  var ro = new ResizeObserver(function () { __dilMeasure(); });',
    '  ro.observe(document.documentElement);',
    '  ro.observe(document.body);',
    '}',
    // 主题与运行时异常：错误一律回报给宿主，由宿主降级为封面图。
    'window.addEventListener(\'message\', function (ev) {',
    '  var d = ev && ev.data;',
    '  if (d && d.type === \'dil:theme\') {',
    '    document.documentElement.setAttribute(\'data-theme\', d.theme === \'dark\' ? \'dark\' : \'light\');',
    '  }',
    '});',
    'window.onerror = function (message) {',
    '  try { window.parent.postMessage({ type: \'dil:error\', id: window.__dilId, message: String(message) }, \'*\'); } catch (e) {}',
    '};',
    'window.addEventListener(\'unhandledrejection\', function (ev) {',
    '  try { window.parent.postMessage({ type: \'dil:error\', id: window.__dilId, message: String(ev.reason) }, \'*\'); } catch (e) {}',
    '});',
  ].join('\n');

  return '<!doctype html>\n<html lang="zh-CN" data-theme="' + theme + '">\n<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>DIL</title>\n' +
    '<style>' + CSS_TOKENS + CSS_COMPONENTS + '</style>\n' +
    '</head>\n<body>\n<div id="root"></div>\n' +
    '<script>\n' + inlineScript(init) + '\n</script>\n' +
    '<script>\n' + inlineScript(SANDBOX_RUNTIME_JS) + '\n</script>\n' +
    '<script>\ntry {\n' + inlineScript(compiledCode) + '\n} catch (e) {\n' +
    '  try { window.parent.postMessage({ type: \'dil:error\', id: window.__dilId, message: String(e && e.message ? e.message : e) }, \'*\'); } catch (e2) {}\n' +
    '}\n</script>\n</body>\n</html>\n';
}
