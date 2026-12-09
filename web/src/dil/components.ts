/**
 * DIL 沙箱运行时：可离线组件表、SVG 标签表，以及注入沙箱 `<script>` 的纯浏览器 JS。
 *
 * 运行时完全自包含（不依赖任何外部资源），提供 10 个 `DIL.*` API、`__dil` 辅助函数、
 * 67 个组件的渲染映射与 28 个 SVG 元素的原生命名空间创建。
 */
import { DIL_ICONS, DEFAULT_DIL_ICON } from './icons';

/** 一档 + 二档共 67 个可离线组件（与 `shared/src/widget.ts` 的分级表一一对应）。 */
export const SUPPORTED_DIL_COMPONENTS: readonly string[] = [
  // 一档：学习模式核心必备（37 个）
  'accordion', 'badge', 'bold', 'box', 'button', 'caption', 'card', 'checkbox',
  'code', 'column', 'divider', 'grid', 'grid-item', 'icon', 'image', 'input',
  'label', 'list', 'list-item', 'math', 'radio', 'radio-group', 'row',
  'segmented-control', 'segmented-control-option', 'select', 'slider', 'spacer',
  'svg', 'switch', 'tab', 'table', 'table-cell', 'table-row', 'tabs', 'text', 'title',
  // 二档：进阶可离线组件（30 个）
  'alert', 'bento', 'blockquote', 'carousel-item', 'chip-input', 'citation-pill',
  'flashcard-flip', 'flow', 'flow-item', 'heading', 'link', 'list-item-description',
  'loading', 'loading-block', 'loading-indicator', 'markdown', 'menu', 'native-menu',
  'popover-content', 'popover-trigger', 'pressable', 'pulse-indicator', 'shimmer-text',
  'stack', 'stack-item', 'table-row-label', 'table-section', 'textarea', 'toolbar', 'tooltip',
];

/** 标准 SVG 标签（沙箱内原生命名空间创建，不做组件映射）。 */
export const SVG_TAGS: ReadonlySet<string> = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath',
  'mask', 'pattern', 'marker', 'use', 'symbol', 'title', 'desc', 'foreignObject',
  'image', 'filter', 'feGaussianBlur', 'feDropShadow',
]);

/** 图标表注入运行时：把 `<` 转义成 `<`，避免内联脚本被提前闭合。 */
function injectIcons(): string {
  const esc = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');
  return (
    '  var ICONS = ' + esc(DIL_ICONS) + ';\n' +
    '  var FALLBACK_ICON = ' + esc(DEFAULT_DIL_ICON) + ';\n'
  );
}

/** 运行时主体（严格模式，只把 `DIL` 与 `__dil` 两个名字暴露到全局）。 */
const RUNTIME_BODY = String.raw`
  /* ===================== 虚拟节点 ===================== */

  function isArray(x) {
    return Object.prototype.toString.call(x) === '[object Array]';
  }

  function mkText(s) {
    return { t: 1, text: String(s), dom: null };
  }

  /** 把任意子节点参数展开成 vnode 数组（字符串/数字自动变成文本节点）。 */
  function flatten(x, out) {
    out = out || [];
    if (x === null || x === undefined || x === false || x === true) return out;
    if (isArray(x)) {
      for (var i = 0; i < x.length; i++) flatten(x[i], out);
      return out;
    }
    if (typeof x === 'string' || typeof x === 'number') {
      out.push(mkText(x));
      return out;
    }
    if (typeof x === 'object' && (x.t || typeof x.tag === 'string')) { out.push(x); return out; }
    out.push(mkText(String(x)));
    return out;
  }

  /** 兼容 DIL 源码里的短横线事件名（on-click -> onClick）。 */
  function normKey(k) {
    if (k.charAt(0) !== 'o' || k.charAt(1) !== 'n') return k;
    var dash = k.indexOf('-');
    if (dash < 1 || dash > 2) return k;
    return 'on' + k.charAt(2).toUpperCase() + k.slice(3);
  }

  /** 创建元素 vnode（未知标签会退化成普通容器，不会报错）。
   *  标签名前加美元符号可强制按原生 HTML 标签渲染（例：h('$code', ...)）。 */
  function h(tag, props) {
    var nat = false;
    if (typeof tag === 'string' && tag.charAt(0) === '$') {
      nat = true;
      tag = tag.slice(1);
    }
    if (typeof tag === 'function') tag = '#frag';
    var kids = [];
    for (var i = 2; i < arguments.length; i++) flatten(arguments[i], kids);
    var p = {};
    if (props) {
      for (var k in props) {
        if (Object.prototype.hasOwnProperty.call(props, k)) p[normKey(k)] = props[k];
      }
    }
    return { tag: String(tag), props: p, children: kids, dom: null, ns: null, comp: false, nat: nat };
  }

  /** 无 DOM 包裹意义的分组节点（渲染成 display:contents 的 span，不影响布局）。 */
  function Fragment() {
    var kids = [];
    for (var i = 0; i < arguments.length; i++) flatten(arguments[i], kids);
    return { tag: '#frag', props: {}, children: kids, dom: null, ns: null, comp: true, nat: false };
  }

  /** Fragment 的简写，便于映射函数里拼结构。 */
  var F = function () {
    return Fragment.apply(null, arguments);
  };

  /** 安全求值：出错时上报并返回兜底值。 */
  function safe(fn, fallback) {
    try {
      return fn();
    } catch (e) {
      reportError(e);
      return fallback === undefined ? null : fallback;
    }
  }

  /** 列表渲染：getList 可以是数组或返回数组的函数。 */
  function each(getList, renderItem) {
    var list = typeof getList === 'function' ? getList() : getList;
    var out = [];
    if (!list || !list.length) return out;
    for (var i = 0; i < list.length; i++) {
      var r = renderItem(list[i], i);
      if (r !== null && r !== undefined) flatten(r, out);
    }
    return out;
  }

  function escapeText(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** 行内 Markdown：粗体、代码、斜体、删除线；外层加 dil-md，让沙箱 CSS 给行内代码加灰底 chip。 */
  function mdInline(str) {
    var s = escapeText(str);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\u0060([^\u0060]+)\u0060/g, '<code>$1</code>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return h('span', { class: 'dil-md', html: s });
  }

  /** 表格行拆分：去掉首尾竖线后按竖线切分。 */
  function splitTableRow(line) {
    var s = String(line).trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    var parts = s.split('|');
    var out = [];
    for (var i = 0; i < parts.length; i++) out.push(parts[i].trim());
    return out;
  }

  /** 表格分隔行（如 |---:|---|）→ 每列对齐方式。 */
  function tableAligns(line) {
    var cells = splitTableRow(line);
    var out = [];
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      if (/^:-+:$/.test(c)) out.push('center');
      else if (/^-+:$/.test(c)) out.push('right');
      else if (/^:-+$/.test(c)) out.push('left');
      else out.push('');
    }
    return out;
  }

  /** 是否是 Markdown 表格分隔行（首尾竖线可省略）。 */
  function isTableDelim(line) {
    return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(String(line).trim());
  }

  /** 块级 Markdown 兜底：段落、无序/有序列表、标题、表格、代码围栏、行内样式。 */
  function mdBlockHtml(str) {
    var src = String(str === null || str === undefined ? '' : str).replace(/\r\n/g, '\n');
    var lines = src.split('\n');
    var html = '';
    var para = [];
    var listType = '';
    var flushPara = function () {
      if (!para.length) return;
      html += '<p>' + mdInlineStr(para.join(' ').trim()) + '</p>';
      para = [];
    };
    var flushList = function () {
      if (!listType) return;
      html += listType === 'ul' ? '<ul>' : '<ol>';
      for (var i = 0; i < listItems.length; i++) html += '<li>' + mdInlineStr(listItems[i]) + '</li>';
      html += listType === 'ul' ? '</ul>' : '</ol>';
      listType = '';
      listItems = [];
    };
    var listItems = [];
    var mdInlineStr = function (s) {
      return escapeText(s)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\u0060([^\u0060]+)\u0060/g, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (all, label, href) {
          return '<span class="dil-md-link">' + escapeText(label) + '</span>';
        });
    };
    var i = 0;
    while (i < lines.length) {
      var raw = lines[i];
      var line = raw.trim();
      if (!line) { flushList(); flushPara(); i++; continue; }
      var head = /^#{1,4}\s+(.*)$/.exec(line);
      if (head) { flushList(); flushPara(); html += '<h3>' + mdInlineStr(head[1]) + '</h3>'; i++; continue; }
      var ul = /^[-*]\s+(.*)$/.exec(line);
      if (ul) { flushPara(); if (listType && listType !== 'ul') flushList(); listType = 'ul'; listItems.push(ul[1]); i++; continue; }
      var ol = /^\d+[.)]\s+(.*)$/.exec(line);
      if (ol) { flushPara(); if (listType && listType !== 'ol') flushList(); listType = 'ol'; listItems.push(ol[1]); i++; continue; }
      // 代码围栏：三个及以上反引号或波浪线开头，到同样长度的围栏结束。
      var fence = /^(\u0060{3,}|~{3,})\s*([A-Za-z0-9_+.-]*)\s*$/.exec(line);
      if (fence) {
        flushList();
        flushPara();
        var fenceChar = fence[1].charAt(0);
        var fenceLen = fence[1].length;
        var lang = fence[2];
        var codeLines = [];
        i++;
        while (i < lines.length) {
          var closeLine = lines[i].trim();
          var isClose = closeLine.length >= fenceLen;
          if (isClose) {
            for (var fc = 0; fc < closeLine.length; fc++) {
              if (closeLine.charAt(fc) !== fenceChar) { isClose = false; break; }
            }
          }
          if (isClose) { i++; break; }
          codeLines.push(lines[i]);
          i++;
        }
        // 去掉模板缩进：按非空行的最小缩进整体左移。
        var minIndent = -1;
        for (var ci = 0; ci < codeLines.length; ci++) {
          var cl = codeLines[ci];
          if (!cl.trim()) continue;
          var ind = 0;
          while (ind < cl.length && (cl.charAt(ind) === ' ' || cl.charAt(ind) === '\t')) ind++;
          if (minIndent < 0 || ind < minIndent) minIndent = ind;
        }
        if (minIndent > 0) {
          for (var cj = 0; cj < codeLines.length; cj++) codeLines[cj] = codeLines[cj].slice(minIndent);
        }
        html += '<pre class="dil-md-pre"><code class="dil-code-line">' + hl(codeLines.join('\n'), lang) + '</code></pre>';
        continue;
      }
      // 表格：表头行 + 分隔行，后续连续以竖线开头的行都是数据行。
      if (line.charAt(0) === '|' && i + 1 < lines.length && isTableDelim(lines[i + 1])) {
        flushList();
        flushPara();
        var headCells = splitTableRow(line);
        var aligns = tableAligns(lines[i + 1]);
        var table = '<table><thead><tr>';
        for (var hc = 0; hc < headCells.length; hc++) {
          table += '<th' + (aligns[hc] ? ' data-align="' + aligns[hc] + '"' : '') + '>' + mdInlineStr(headCells[hc]) + '</th>';
        }
        table += '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].trim().charAt(0) === '|') {
          var cells = splitTableRow(lines[i]);
          table += '<tr>';
          for (var tc = 0; tc < headCells.length; tc++) {
            table += '<td' + (aligns[tc] ? ' data-align="' + aligns[tc] + '"' : '') + '>' + mdInlineStr(cells[tc] || '') + '</td>';
          }
          table += '</tr>';
          i++;
        }
        html += table + '</tbody></table>';
        continue;
      }
      flushList();
      para.push(line);
      i++;
    }
    flushList();
    flushPara();
    return html || '<p>' + mdInlineStr(src.trim()) + '</p>';
  }

  /** 块级 Markdown 节点：编译器把含表格的文本节点交给它渲染。 */
  function mdBlock(str) {
    return h('div', { class: 'dil-md', html: mdBlockHtml(str) });
  }

  /** 数学排版兜底：上下标 + 单字母变量斜体（不加载任何公式库）。 */
  function mathHtml(str) {
    var t = escapeText(str);
    t = t.replace(/\^\{([^}]*)\}/g, '<sup>$1</sup>').replace(/\^([A-Za-z0-9]+)/g, '<sup>$1</sup>');
    t = t.replace(/_\{([^}]*)\}/g, '<sub>$1</sub>').replace(/_([A-Za-z0-9]+)/g, '<sub>$1</sub>');
    t = t.replace(/(^|[\s(=,+\-*/<])([A-Za-z])(?=\s|$|[)=,+\-*/<])/g, '$1<i>$2</i>');
    return t;
  }

  /** 轻量代码高亮：只处理字符串、注释、数字与关键字，保持纯离线。 */
  function hl(code, lang) {
    var words = HL_KEYWORDS[String(lang || '').toLowerCase()] || HL_KEYWORDS[''];
    var src = String(code === null || code === undefined ? '' : code);
    var out = '';
    var i = 0;
    var isWord = function (ch) { return /[A-Za-z0-9_$]/.test(ch); };
    while (i < src.length) {
      var rest = src.slice(i);
      var line = /^(\/\/[^\n]*|#[^\n]*)/.exec(rest);
      if (line && (i === 0 || src.charAt(i - 1) === '\n' || /\s/.test(src.charAt(i - 1)))) {
        out += '<span class="hl-cmt">' + escapeText(line[1]) + '</span>';
        i += line[1].length;
        continue;
      }
      var block = /^\/\*[\s\S]*?\*\//.exec(rest);
      if (block) {
        out += '<span class="hl-cmt">' + escapeText(block[0]) + '</span>';
        i += block[0].length;
        continue;
      }
      var str = /^("""[^]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/.exec(rest);
      if (str) {
        out += '<span class="hl-str">' + escapeText(str[0]) + '</span>';
        i += str[0].length;
        continue;
      }
      var num = /^\d[\d._a-fxA-FX]*/.exec(rest);
      if (num && !isWord(src.charAt(i - 1))) {
        out += '<span class="hl-num">' + escapeText(num[0]) + '</span>';
        i += num[0].length;
        continue;
      }
      var word = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest);
      if (word) {
        var hit = false;
        for (var w = 0; w < words.length; w++) {
          if (word[0] === words[w]) { out += '<span class="hl-kw">' + word[0] + '</span>'; hit = true; break; }
        }
        out += hit ? '' : escapeText(word[0]);
        i += word[0].length;
        continue;
      }
      out += escapeText(src.charAt(i));
      i++;
    }
    return out;
  }

  var HL_KEYWORDS = {
    '': ['if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const', 'true', 'false', 'null', 'undefined'],
    'js': ['if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const', 'new', 'class', 'import', 'export', 'true', 'false', 'null', 'undefined', 'async', 'await'],
    'javascript': ['if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const', 'new', 'class', 'import', 'export', 'true', 'false', 'null', 'undefined', 'async', 'await'],
    'ts': ['if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const', 'new', 'class', 'import', 'export', 'type', 'interface', 'enum', 'public', 'private', 'true', 'false', 'null', 'undefined'],
    'typescript': ['if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const', 'new', 'class', 'import', 'export', 'type', 'interface', 'enum', 'public', 'private', 'true', 'false', 'null', 'undefined'],
    'py': ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with', 'try', 'except', 'finally', 'raise', 'None', 'True', 'False', 'lambda', 'yield', 'pass'],
    'python': ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with', 'try', 'except', 'finally', 'raise', 'None', 'True', 'False', 'lambda', 'yield', 'pass'],
    'sh': ['if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'case', 'esac', 'function', 'echo', 'exit', 'return', 'export', 'local'],
    'bash': ['if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'case', 'esac', 'function', 'echo', 'exit', 'return', 'export', 'local'],
    'sql': ['SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'BY', 'HAVING', 'LIMIT', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'AS', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX', 'PRIMARY', 'KEY', 'AND', 'OR', 'NOT', 'NULL', 'DISTINCT', 'UNION', 'CASE', 'WHEN', 'THEN', 'END'],
    'json': ['true', 'false', 'null'],
    'go': ['func', 'package', 'import', 'return', 'if', 'else', 'for', 'range', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan', 'nil', 'true', 'false', 'defer'],
    'rs': ['fn', 'let', 'mut', 'struct', 'impl', 'trait', 'enum', 'match', 'if', 'else', 'for', 'while', 'loop', 'return', 'pub', 'use', 'mod', 'async', 'await', 'true', 'false', 'Some', 'None', 'Ok', 'Err'],
  };

  /* ===================== DOM 工具 ===================== */

  var SIZE_TOKENS = { xs: '4px', sm: '8px', md: '16px', lg: '24px', xl: '32px', none: '0', full: '100%' };
  var RADIUS_TOKENS = { sm: '6px', md: '10px', lg: '14px', xl: '18px', none: '0', full: '999px' };
  var BG_TOKENS = {
    'surface': 'var(--dil-panel)',
    'surface-elevated': 'var(--dil-panel)',
    'surface-elevated-secondary': 'var(--dil-panel-2)',
    'surface-secondary': 'var(--dil-panel-2)',
    'surface-tertiary': 'var(--dil-bg)',
    'surface-soft': 'var(--dil-soft)',
    'surface-inverted': 'var(--dil-text)',
    'panel': 'var(--dil-panel)',
    'muted': 'var(--dil-panel-2)',
    'line': 'var(--dil-line)',
    'border': 'var(--dil-line)',
    'primary': 'var(--dil-accent)',
    'info': 'var(--dil-info)',
    'success': 'var(--dil-success)',
    'warning': 'var(--dil-warning)',
    'danger': 'var(--dil-danger)',
    'caution': 'var(--dil-warning)',
    'text': 'var(--dil-text)',
    'none': 'transparent',
    'transparent': 'transparent',
  };
  var COLOR_TOKENS = {
    'text': 'var(--dil-text)', 'foreground': 'var(--dil-text)', 'primary': 'var(--dil-text)',
    'secondary': 'var(--dil-muted)', 'tertiary': 'var(--dil-faint)', 'muted': 'var(--dil-muted)',
    'info': 'var(--dil-info)', 'success': 'var(--dil-success)', 'warning': 'var(--dil-warning)',
    'danger': 'var(--dil-danger)', 'caution': 'var(--dil-warning)', 'accent': 'var(--dil-accent)',
  };

  function sizeValue(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'number') return v + 'px';
    if (SIZE_TOKENS[v]) return SIZE_TOKENS[v];
    return String(v);
  }

  function gapValue(v) {
    if (typeof v === 'number') return (v * 4) + 'px';
    return sizeValue(v);
  }

  function radiusValue(v) {
    if (typeof v === 'number') return v + 'px';
    if (RADIUS_TOKENS[v]) return RADIUS_TOKENS[v];
    return String(v);
  }

  function bgValue(v) {
    if (BG_TOKENS[v]) return BG_TOKENS[v];
    return String(v);
  }

  function colorValue(v) {
    if (COLOR_TOKENS[v]) return COLOR_TOKENS[v];
    return String(v);
  }

  function alignValue(v) {
    var m = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch', baseline: 'baseline' };
    return m[v] || String(v);
  }

  function justifyValue(v) {
    var m = {
      start: 'flex-start', end: 'flex-end', center: 'center', between: 'space-between',
      'space-between': 'space-between', around: 'space-around', evenly: 'space-evenly',
    };
    return m[v] || String(v);
  }

  var LAYOUT_KEYS = {
    gap: 1, padding: 1, margin: 1, radius: 1, border: 1, background: 1, color: 1,
    align: 1, justify: 1, columns: 1, colSpan: 1, width: 1, height: 1, direction: 1,
    wrap: 1, style: 1, display: 1, overflow: 1, flex: 1, grow: 1, textAlign: 1,
  };

  function applyLayout(el, key, val) {
    var st = el.style;
    if (key === 'style') {
      if (val && typeof val === 'object') { for (var k in val) { if (Object.prototype.hasOwnProperty.call(val, k)) st[k] = String(val[k]); } }
      else if (val) st.cssText += ';' + String(val);
      return;
    }
    if (val === undefined || val === null || val === false) {
      if (key === 'colSpan') el.removeAttribute('data-colspan');
      return;
    }
    if (key === 'gap') st.gap = gapValue(val);
    else if (key === 'padding') st.padding = typeof val === 'number' ? (val <= 12 ? (val * 4) + 'px' : val + 'px') : sizeValue(val);
    else if (key === 'margin') st.margin = typeof val === 'number' ? val + 'px' : sizeValue(val);
    else if (key === 'radius') st.borderRadius = radiusValue(val);
    else if (key === 'border') st.border = borderValue(val);
    else if (key === 'background') st.background = bgValue(val);
    else if (key === 'color') st.color = colorValue(val);
    else if (key === 'align') st.alignItems = alignValue(val);
    else if (key === 'justify') st.justifyContent = justifyValue(val);
    else if (key === 'columns') {
      el.setAttribute('data-cols', String(val));
      st.gridTemplateColumns = typeof val === 'number' ? 'repeat(' + val + ', minmax(0, 1fr))' : String(val);
    }
    else if (key === 'colSpan') { st.gridColumn = 'span ' + val; el.setAttribute('data-colspan', String(val)); }
    else if (key === 'width') st.width = sizeValue(val);
    else if (key === 'height') st.height = sizeValue(val);
    else if (key === 'direction') st.flexDirection = (val === 'column' || val === 'col' || val === 'v') ? 'column' : 'row';
    else if (key === 'wrap') st.flexWrap = val ? 'wrap' : 'nowrap';
    else if (key === 'display') st.display = String(val);
    else if (key === 'overflow') st.overflow = String(val);
    else if (key === 'flex') st.flex = String(val);
    else if (key === 'grow') st.flexGrow = String(val);
    else if (key === 'textAlign') st.textAlign = String(val);
  }

  function borderValue(v) {
    if (v === true || v === '' || v === 'default') return '1px solid var(--dil-line)';
    if (typeof v === 'number') return v + 'px solid var(--dil-line)';
    var s = String(v);
    if (s === 'none' || s === '0') return 'none';
    if (/^\d+(px|rem|em)?$/.test(s)) return s + ' solid var(--dil-line)';
    if (BG_TOKENS[s]) return '1px solid ' + bgValue(s);
    return s;
  }

  /** SVG 驼峰属性 -> 浏览器原生短横线属性。 */
  var SVG_ATTR = {
    viewBox: 'viewBox',
    strokeWidth: 'stroke-width', fillOpacity: 'fill-opacity', strokeOpacity: 'stroke-opacity',
    textAnchor: 'text-anchor', fontSize: 'font-size', fontWeight: 'font-weight',
    fontFamily: 'font-family', strokeDasharray: 'stroke-dasharray',
    strokeLinecap: 'stroke-linecap', strokeLinejoin: 'stroke-linejoin',
    markerEnd: 'marker-end', markerStart: 'marker-start',
    stopColor: 'stop-color', stopOpacity: 'stop-opacity', clipPathUnits: 'clipPathUnits',
    xmlns: 'xmlns',
  };

  function svgAttrName(name) {
    if (SVG_ATTR[name]) return SVG_ATTR[name];
    if (name.indexOf('-') >= 0) return name;
    return name.replace(/([A-Z])/g, '-$1').toLowerCase();
  }

  function attrName(ns, name) {
    return ns ? svgAttrName(name) : name;
  }

  function evtName(key) {
    var n = key.slice(2);
    if (n === 'DoubleClick') return 'dblclick';
    return n.toLowerCase();
  }

  function isHandlerKey(key) {
    return key.length > 2 && key.charAt(0) === 'o' && key.charAt(1) === 'n' &&
      (key.charAt(2) === key.charAt(2).toUpperCase());
  }

  function applyProps(el, ns, oldProps, props) {
    if (!el.__h) { el.__h = {}; el.__lst = {}; }
    var k;
    for (k in oldProps) {
      if (!Object.prototype.hasOwnProperty.call(oldProps, k)) continue;
      if (props && Object.prototype.hasOwnProperty.call(props, k)) continue;
      applyOne(el, ns, k, undefined);
    }
    for (k in props) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      applyOne(el, ns, k, props[k]);
    }
  }

  function applyOne(el, ns, key, val) {
    if (key === 'children' || key === 'key') return;
    if (key === 'ref') {
      if (typeof val === 'function') { try { val(el); } catch (e) { reportError(e); } }
      else if (val && typeof val === 'object') val.current = el;
      return;
    }
    if (key === 'html') { el.innerHTML = val ? String(val) : ''; return; }
    if (isHandlerKey(key)) {
      var evt = evtName(key);
      el.__h[key] = val;
      if (!el.__lst[evt]) {
        el.__lst[evt] = true;
        el.addEventListener(evt, function (ev) { dispatchEventHandlers(el, evt, ev); });
      }
      return;
    }
    if (LAYOUT_KEYS[key]) { applyLayout(el, key, val); return; }
    if (key === 'class' || key === 'className') {
      if (val === undefined || val === null || val === false) el.removeAttribute('class');
      else el.setAttribute('class', String(val));
      return;
    }
    if (!ns && (key === 'value' || key === 'checked' || key === 'multiple' || key === 'readOnly')) {
      applyFieldProp(el, key, val);
      return;
    }
    if (!ns && key === 'disabled') {
      if (val === undefined || val === null) el.removeAttribute('disabled');
      else { el.disabled = !!val; el.setAttribute('disabled', val === true ? '' : String(val)); }
      return;
    }
    if (val === undefined || val === null || val === false) {
      el.removeAttribute(attrName(ns, key));
      return;
    }
    el.setAttribute(attrName(ns, key), val === true ? '' : String(val));
  }

  /** 表单控件的 value/checked 等必须走 DOM 属性，避免光标跳动与状态被覆盖。 */
  function applyFieldProp(el, key, val) {
    if (val === undefined || val === null) return;
    var tag = el.tagName;
    if (key === 'value' && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) {
      var s = String(val);
      if (el.value !== s) el.value = s;
      el.setAttribute('value', s);
      return;
    }
    if (key === 'checked' && tag === 'INPUT') { el.checked = !!val; return; }
    if (key === 'disabled') { el.disabled = !!val; return; }
    if (key === 'multiple') { el.multiple = !!val; return; }
    if (key === 'readonly') { el.readOnly = !!val; return; }
    el.setAttribute(key, val === true ? '' : String(val));
  }

  function dispatchEventHandlers(el, evt, ev) {
    var keys = [];
    for (var k in el.__h) {
      if (Object.prototype.hasOwnProperty.call(el.__h, k) && evtName(k) === evt) keys.push(k);
    }
    for (var i = 0; i < keys.length; i++) {
      var f = el.__h[keys[i]];
      if (typeof f === 'function') {
        try { f(ev); } catch (e) { reportError(e); }
      }
    }
  }

  /* ===================== 组件渲染映射 ===================== */

  /** 每个组件的宿主元素（不在表里的可离线组件按 div 处理）。 */
  var HOST = {
    accordion: 'div', alert: 'div', badge: 'span', bento: 'div', blockquote: 'blockquote',
    bold: 'strong', box: 'div', button: 'button', caption: 'span', card: 'div',
    carousel: 'div', 'carousel-item': 'div', checkbox: 'label', 'chip-input': 'div',
    'citation-pill': 'span', code: 'pre', column: 'div', divider: 'div',
    'flashcard-flip': 'div', flow: 'div', 'flow-item': 'div',
    grid: 'div', 'grid-item': 'div', heading: 'h2', icon: 'span', image: 'div',
    input: 'input', label: 'label', link: 'a', list: 'div', 'list-item': 'div',
    'list-item-description': 'div', loading: 'div', 'loading-block': 'div',
    'loading-indicator': 'span', markdown: 'div', math: 'span', menu: 'div',
    'native-menu': 'div', 'popover-content': 'div', 'popover-trigger': 'span',
    pressable: 'div', 'pulse-indicator': 'span', radio: 'label', 'radio-group': 'div',
    row: 'div', 'segmented-control': 'div', 'segmented-control-option': 'div',
    select: 'select', 'shimmer-text': 'span', slider: 'input', spacer: 'div', stack: 'div',
    'stack-item': 'div', switch: 'label', tab: 'div', table: 'div', 'table-cell': 'div',
    'table-row': 'div', 'table-row-label': 'div', 'table-section': 'div', tabs: 'div',
    textarea: 'textarea', text: 'span', title: 'div', toolbar: 'div', tooltip: 'span',
  };

  /** 明确按原生 HTML 标签创建的元素（不在组件表里，直接原样渲染）。 */
  var NATIVE_HTML = {
    a: 1, abbr: 1, b: 1, br: 1, code: 1, dd: 1, del: 1, div: 1, dl: 1, dt: 1, em: 1,
    figcaption: 1, figure: 1, footer: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    header: 1, hr: 1, i: 1, img: 1, ins: 1, li: 1, main: 1, mark: 1, nav: 1, ol: 1,
    option: 1, optgroup: 1, p: 1, pre: 1, s: 1, samp: 1, section: 1, small: 1, span: 1,
    strong: 1, sub: 1, sup: 1, table: 1, tbody: 1, td: 1, tfoot: 1, th: 1, thead: 1,
    tr: 1, u: 1, ul: 1, var: 1,
  };

  function hostOf(tag) {
    return HOST[tag] || 'div';
  }

  function walkText(nodes, keepBlank) {
    var out = '';
    var walk = function (list) {
      for (var i = 0; i < list.length; i++) {
        var n = list[i];
        if (!n) continue;
        if (n.t) { out += n.text; continue; }
        if (n.props && n.props.html) out += ' ';
        if (n.children) walk(n.children);
      }
    };
    walk(nodes || []);
    return keepBlank ? out : out.replace(/\s+/g, ' ').trim();
  }

  /** 取文字（折叠空白，用于 label / 选项文案）。 */
  function joinText(nodes) {
    return walkText(nodes, false);
  }

  /** 原样取文字（保留换行，用于 code / markdown）。 */
  function joinRaw(nodes) {
    return walkText(nodes, true);
  }

  function iconOf(name) {
    return ICONS[name] || FALLBACK_ICON;
  }

  function iconNode(name, cls) {
    return h('span', { class: 'dil-glyph' + (cls ? ' ' + cls : ''), html: iconOf(name) });
  }

  /** 语义色调 -> 默认图标，用于 alert / loading 等没有显式图标的场景。 */
  var SEMANTIC_ICON = {
    info: 'info', success: 'check-circle', warning: 'alert-triangle',
    danger: 'x-circle', caution: 'alert-triangle', tip: 'lightbulb',
  };

  function optsFromProps(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o === null || o === undefined) continue;
      if (typeof o === 'string' || typeof o === 'number') { out.push({ label: String(o), value: o }); continue; }
      out.push({
        label: o.label !== undefined && o.label !== null ? String(o.label) : String(o.value === undefined ? '' : o.value),
        value: o.value === undefined ? i : o.value,
      });
    }
    return out;
  }

  /** 从子节点收集选项（segmented-control-option / option / tab 等）。 */
  function optsFromChildren(children, tagName) {
    var out = [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (!c || c.tag !== tagName) continue;
      out.push({
        label: c.props.label || c.props.title || joinText(c.children) || String(c.props.value === undefined ? '' : c.props.value),
        value: c.props.value === undefined ? i : c.props.value,
        node: c,
      });
    }
    return out;
  }

  var chevron = function () {
    return h('span', { class: 'dil-chev', html: iconOf('chevron-down') });
  };

  var MAP = {
    accordion: function (p, c, api) {
      var ctrl = p.value !== undefined;
      var open = ctrl ? !!p.value : api.get('open', p.defaultOpen === undefined ? true : !!p.defaultOpen);
      api.attr('data-open', open ? '1' : '0');
      var toggle = function () {
        if (p.onChange) p.onChange(!open);
        if (!ctrl) { api.set('open', !open); }
        api.rerender();
      };
      var head = h('div', { class: 'dil-acc-head', role: 'button', tabindex: '0', onClick: toggle },
        chevron(),
        h('span', { class: 'dil-acc-title' }, p.title || p.label || '展开更多'));
      return F(head, h('div', { class: 'dil-acc-body', 'data-open': open ? '1' : '0' }, c));
    },

    alert: function (p, c, api) {
      var tone = p.variant || p.tone || p.color || 'info';
      api.attr('data-tone', tone);
      var iconName = p.icon !== undefined && p.icon !== null && p.icon !== false ? String(p.icon) : SEMANTIC_ICON[tone] || 'info';
      return F(
        iconName ? iconNode(iconName, 'dil-alert-icon') : null,
        h('div', { class: 'dil-alert-body' },
          p.title ? h('div', { class: 'dil-alert-title' }, p.title) : null,
          c)
      );
    },

    badge: function (p, c, api) {
      api.attr('data-color', p.color || 'neutral');
      api.attr('data-variant', p.variant || 'soft');
      if (p.dot) api.attr('data-dot', '1');
      return null;
    },

    button: function (p, c, api) {
      api.attr('data-variant', p.variant || 'secondary');
      api.attr('data-color', p.color || 'primary');
      if (p.size) api.attr('data-size', String(p.size));
      if (p.block) api.attr('data-block', '1');
      api.attr('type', p.type || 'button');
      api.attr('disabled', p.disabled ? '' : null);
      if (p.onClick) api.on('onClick', p.onClick);
      if (!p.icon) return null;
      return F(iconNode(String(p.icon)), c);
    },

    'carousel-item': function (p, c, api) {
      api.attr('data-active', p.active ? '1' : '0');
      return null;
    },

    'chip-input': function (p, c, api) {
      var ctrl = isArray(p.value);
      var chips = ctrl ? p.value.slice(0) : api.get('chips', isArray(p.items) ? p.items.slice(0) : []);
      var commit = function (next) {
        if (ctrl) { if (p.onChange) p.onChange(next); return; }
        api.set('chips', next);
        if (p.onChange) p.onChange(next);
        api.rerender();
      };
      var addText = function () {
        var t = String(api.get('text', '')).trim();
        if (!t) return;
        var next = chips.concat([t]);
        api.set('text', '');
        commit(next);
      };
      var removeAt = function (idx) {
        var next = chips.slice(0);
        next.splice(idx, 1);
        commit(next);
      };
      var kids = [];
      for (var i = 0; i < chips.length; i++) {
        kids.push(h('span', { class: 'dil-chip' }, String(chips[i]),
          h('span', {
            class: 'dil-chip-x', role: 'button', onClick: (function (idx) {
              return function () { removeAt(idx); };
            })(i)
          }, iconOf('x'))));
      }
      kids.push(h('$input', {
        class: 'dil-chip-field', type: 'text', placeholder: p.placeholder || '',
        value: api.get('text', ''), disabled: p.disabled,
        onInput: function (ev) { api.set('text', ev.target.value); },
        onKeyDown: function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); addText(); }
          else if (ev.key === 'Backspace' && !String(api.get('text', '')) && chips.length) removeAt(chips.length - 1);
        },
      }));
      return kids;
    },

    'citation-pill': function (p, c, api) {
      api.attr('data-index', String(p.index || p.number || joinText(c) || ''));
      return null;
    },

    code: function (p, c, api) {
      var src = p.code !== undefined && p.code !== null ? p.code : (p.content !== undefined ? p.content : joinRaw(c));
      api.attr('data-lang', String(p.language || p.lang || 'text').toLowerCase());
      return h('$code', { class: 'dil-code-line', html: hl(src, p.language || p.lang) });
    },

    divider: function (p, c, api) {
      api.attr('data-style', String(p.style || 'line'));
      if (p.label) return F(h('span', { class: 'dil-divider-label' }, p.label));
      return null;
    },

    'flashcard-flip': function (p, c, api) {
      var flipped = api.get('flipped', false);
      api.attr('data-flipped', flipped ? '1' : '0');
      api.attr('data-size', String(p.size || 'md'));
      var front = p.front !== undefined && p.front !== null ? [p.front] : c;
      var back = p.back !== undefined && p.back !== null ? [p.back] : (p.answer !== undefined ? [p.answer] : null);
      api.on('onClick', function () {
        api.set('flipped', !api.get('flipped', false));
        if (p.onFlip) p.onFlip(!flipped);
        api.rerender();
      });
      return F(
        h('div', { class: 'dil-fc-face dil-fc-front' }, front),
        h('div', { class: 'dil-fc-face dil-fc-back' }, back || h('div', { class: 'dil-fc-empty' }, '背面'))
      );
    },

    heading: function (p, c, api) {
      api.attr('data-level', String(p.level || p.size || 2));
      if (p.align) api.el.style.textAlign = String(p.align);
      return null;
    },

    icon: function (p, c, api) {
      api.attr('data-name', String(p.name || ''));
      if (p.size) api.el.style.fontSize = sizeValue(p.size);
      if (p.spin) api.attr('data-spin', '1');
      return h('span', { class: 'dil-glyph', html: iconOf(p.name || '') });
    },

    image: function (p, c, api) {
      var img = h('img', {
        src: p.src || '', alt: p.alt || '', width: p.width, height: p.height,
        class: 'dil-img', loading: 'lazy',
        onError: function () { api.attr('data-broken', '1'); },
      });
      if (!p.caption) return img;
      return F(img, h('div', { class: 'dil-img-caption' }, p.caption));
    },

    input: function (p, c, api) {
      api.attr('type', String(p.type || 'text'));
      api.attr('placeholder', p.placeholder || null);
      api.attr('data-size', p.size ? String(p.size) : null);
      api.attr('disabled', p.disabled ? '' : null);
      return null;
    },

    link: function (p, c, api) {
      api.attr('href', p.href || '#');
      if (p.target) { api.attr('target', String(p.target)); api.attr('rel', 'noreferrer'); }
      if (p.icon) return F(iconNode(String(p.icon)), c);
      return null;
    },

    list: function (p, c, api) {
      api.attr('data-variant', String(p.variant || 'default'));
      api.attr('data-gap', p.gap === undefined ? '' : String(p.gap));
      // 列表级 marker / connector 由 CSS 应用到所有列表项（编号、连接线）。
      api.attr('data-marker', String(p.marker || 'dot'));
      api.attr('data-connector', String(p.connector || 'none'));
      return null;
    },

    'list-item': function (p, c, api) {
      api.attr('data-marker', String(p.marker || p.bullet || 'dot'));
      if (p.index !== undefined) api.attr('data-index', String(p.index));
      // 标题、代码块、说明纵向排列，避免挤在同一行、代码块被压成窄列。
      return h('div', { class: 'dil-list-item-body' }, c);
    },

    'loading-indicator': function (p, c, api) {
      api.attr('data-size', p.size ? String(p.size) : 'md');
      return null;
    },

    loading: function (p, c, api) {
      return F(h('span', { class: 'dil-spinner' }), p.text ? h('span', { class: 'dil-loading-text' }, p.text) : c);
    },

    'loading-block': function (p, c, api) {
      api.attr('data-lines', String(p.lines || 3));
      return null;
    },

    markdown: function (p, c, api) {
      var src = p.content !== undefined && p.content !== null ? p.content : joinRaw(c);
      return h('div', { class: 'dil-md', html: mdBlockHtml(src) });
    },

    menu: menuRenderer,
    'native-menu': menuRenderer,

    math: function (p, c, api) {
      var src = p.content !== undefined && p.content !== null ? p.content : joinRaw(c);
      api.attr('data-block', p.block ? '1' : '0');
      return h('span', { class: 'dil-math-body', html: mathHtml(src) });
    },

    'popover-content': function (p, c, api) {
      api.attr('data-open', api.get('open', false) ? '1' : '0');
      return null;
    },

    'popover-trigger': function (p, c, api) {
      api.on('onClick', function (ev) {
        var holder = api.el.parentElement;
        if (holder) {
          var isOpen = holder.getAttribute('data-pop') === '1';
          if (isOpen) holder.removeAttribute('data-pop');
          else holder.setAttribute('data-pop', '1');
        }
        if (p.onClick) p.onClick(ev);
      });
      return null;
    },

    pressable: function (p, c, api) {
      api.attr('role', 'button');
      api.attr('tabindex', '0');
      api.attr('disabled', p.disabled ? '' : null);
      return null;
    },

    'pulse-indicator': function (p, c, api) {
      api.attr('data-color', p.color || 'info');
      return null;
    },

    radio: function (p, c, api) {
      api.attr('data-checked', p.checked ? '1' : '0');
      var val = p.value === undefined ? joinText(c) : p.value;
      api.on('onChange', function (ev) {
        api.attr('data-checked', ev.target.checked ? '1' : '0');
        if (p.onChange) p.onChange(val);
      });
      return F(
        h('$input', {
          type: 'radio', name: p.name || null, checked: !!p.checked,
          disabled: p.disabled, value: String(val),
        }),
        p.label ? h('span', { class: 'dil-ctl-text' }, p.label) : null,
        p.label ? null : c
      );
    },

    'radio-group': function (p, c, api) {
      var name = api.get('name', function () { return 'dil-rg-' + (++groupSeq); });
      var ctrl = p.value !== undefined;
      var sel = ctrl ? String(p.value) : api.get('sel', '');
      var kids = [];
      for (var i = 0; i < c.length; i++) {
        var r = c[i];
        if (!r || r.tag !== 'radio') { kids.push(r); continue; }
        var val = r.props.value === undefined ? String(i) : String(r.props.value);
        var isSel = ctrl ? val === String(p.value) : val === sel;
        kids.push(h('$label', {
          class: 'dil-radio-opt', 'data-selected': isSel ? '1' : '0',
          onClick: (function (v, node) {
            return function () {
              if (p.onChange) p.onChange(v);
              if (!ctrl) { api.set('sel', v); api.rerender(); }
              else api.rerender();
              var input = node && node.dom ? node.dom.querySelector('input') : null;
              if (input) input.checked = true;
            };
          })(val, r)
        }, h('$input', { type: 'radio', name: name, checked: isSel, disabled: r.props.disabled }),
          r.props.label ? h('span', { class: 'dil-ctl-text' }, r.props.label) : r.children));
      }
      return kids;
    },

    'segmented-control': function (p, c, api) {
      var opts = isArray(p.options) ? optsFromProps(p.options) : optsFromChildren(c, 'segmented-control-option');
      var ctrl = p.value !== undefined;
      var sel = String(ctrl ? p.value : api.get('sel', opts.length ? String(opts[0].value) : ''));
      api.attr('data-size', p.size ? String(p.size) : 'md');
      var items = [];
      for (var i = 0; i < opts.length; i++) {
        var o = opts[i];
        items.push(h('div', {
          class: 'dil-seg-opt', role: 'button', tabindex: '0',
          'data-selected': String(o.value) === sel ? '1' : '0',
          onClick: (function (value) {
            return function () { pick(value); };
          })(o.value)
        }, o.node ? o.node.children : String(o.label)));
      }
      function pick(value) {
        if (p.onChange) {
          var r = p.onChange(value);
          if (r === false) return;
        }
        if (ctrl) { api.rerender(); return; }
        api.set('sel', String(value));
        api.rerender();
      }
      return items;
    },

    'segmented-control-option': function (p, c, api) {
      return null;
    },

    select: function (p, c, api) {
      var ctrl = p.value !== undefined;
      var val = ctrl ? String(p.value) : null;
      api.attr('data-size', p.size ? String(p.size) : 'md');
      var kids = [];
      if (isArray(p.options)) {
        var os = optsFromProps(p.options);
        for (var i = 0; i < os.length; i++) {
          kids.push(h('$option', {
            value: String(os[i].value),
            selected: ctrl && String(os[i].value) === val ? '' : null,
          }, String(os[i].label)));
        }
      } else {
        for (var j = 0; j < c.length; j++) {
          var o = c[j];
          if (o && !o.t && o.tag === 'option' && ctrl) o.props.selected = String(o.props.value) === val ? '' : null;
          kids.push(o);
        }
      }
      api.on('onChange', function (ev) {
        if (!ctrl) api.set('sel', ev.target.value);
        if (p.onChange) p.onChange(ev.target.value);
      });
      return kids;
    },

    slider: function (p, c, api) {
      api.attr('type', 'range');
      api.attr('min', p.min === undefined ? null : String(p.min));
      api.attr('max', p.max === undefined ? null : String(p.max));
      api.attr('step', p.step === undefined ? null : String(p.step));
      api.attr('disabled', p.disabled ? '' : null);
      api.on('onInput', function (ev) { if (p.onChange) p.onChange(Number(ev.target.value)); });
      api.on('onChange', function (ev) { if (p.onChange) p.onChange(Number(ev.target.value)); });
      return null;
    },

    'shimmer-text': function (p, c, api) {
      return null;
    },

    spacer: function (p, c, api) {
      if (p.size) api.el.style.flex = '0 0 ' + gapValue(p.size);
      return null;
    },

    switch: function (p, c, api) {
      api.attr('data-checked', p.checked ? '1' : '0');
      api.attr('data-size', p.size ? String(p.size) : 'md');
      api.on('onChange', function (ev) {
        api.attr('data-checked', ev.target.checked ? '1' : '0');
        if (p.onChange) p.onChange(ev.target.checked);
      });
      return F(
        h('$input', { type: 'checkbox', class: 'dil-switch-input', checked: !!p.checked, disabled: p.disabled }),
        h('span', { class: 'dil-switch-track' }, h('span', { class: 'dil-switch-knob' })),
        p.label ? h('span', { class: 'dil-ctl-text' }, p.label) : null
      );
    },

    tab: function (p, c, api) {
      return null;
    },

    tabs: function (p, c, api) {
      var tabs = [];
      for (var i = 0; i < c.length; i++) {
        var t = c[i];
        if (!t || t.tag !== 'tab') continue;
        tabs.push({
          node: t,
          value: String(t.props.value === undefined ? String(i) : t.props.value),
          label: t.props.label || t.props.title || joinText([t]) || String(i + 1),
        });
      }
      var ctrl = p.value !== undefined;
      var sel = String(ctrl ? p.value : api.get('sel', tabs.length ? tabs[0].value : ''));
      var nav = [];
      var panel = null;
      for (var j = 0; j < tabs.length; j++) {
        var tb = tabs[j];
        var on = tb.value === sel;
        if (on) panel = tb.node.children;
        nav.push(h('div', {
          class: 'dil-tab', role: 'tab', 'data-selected': on ? '1' : '0',
          onClick: (function (v) {
            return function () { choose(v); };
          })(tb.value)
        }, tb.label));
      }
      function choose(v) {
        if (p.onChange) p.onChange(v);
        if (!ctrl) api.set('sel', String(v));
        api.rerender();
      }
      return F(
        h('div', { class: 'dil-tabs-nav' }, nav),
        h('div', { class: 'dil-tab-panel' }, panel)
      );
    },

    table: function (p, c, api) {
      api.attr('data-cols', p.columns === undefined ? '' : String(p.columns));
      if (isArray(p.head)) {
        var cells = [];
        for (var i = 0; i < p.head.length; i++) {
          var hd = p.head[i];
          cells.push(h('div', { class: 'dil-th' }, typeof hd === 'string' ? hd : (hd && hd.label !== undefined ? hd.label : String(hd))));
        }
        return F(h('div', { class: 'dil-thead' }, h('div', { class: 'dil-tr' }, cells)),
          h('div', { class: 'dil-tbody' }, c));
      }
      return null;
    },

    'table-cell': function (p, c, api) {
      api.attr('data-align', p.align ? String(p.align) : '');
      if (p.colSpan) api.el.style.gridColumn = 'span ' + p.colSpan;
      return null;
    },

    'table-row': function (p, c, api) {
      api.attr('data-cols', p.columns === undefined ? '' : String(p.columns));
      api.attr('data-selected', p.selected ? '1' : '0');
      return null;
    },

    'table-section': function (p, c, api) {
      if (!p.title) return null;
      return F(h('div', { class: 'dil-section-label' }, p.title), c);
    },

    textarea: function (p, c, api) {
      api.attr('placeholder', p.placeholder || null);
      api.attr('rows', p.rows ? String(p.rows) : null);
      api.attr('disabled', p.disabled ? '' : null);
      return null;
    },

    text: function (p, c, api) {
      api.attr('data-size', p.size ? String(p.size) : 'md');
      api.attr('data-tone', p.tone || p.color || '');
      api.attr('data-block', p.block ? '1' : '0');
      // 保留原始空白与换行：沙箱默认按 inline 折叠空白，会把多行文本合并成一行。
      if (p.preserveWhitespace) api.el.style.whiteSpace = 'pre-wrap';
      if (p.align) api.el.style.textAlign = String(p.align);
      if (p.strong) api.attr('data-strong', '1');
      if (p.muted) api.attr('data-muted', '1');
      return null;
    },

    title: function (p, c, api) {
      api.attr('data-level', String(p.level || 1));
      if (p.align) api.el.style.textAlign = String(p.align);
      return null;
    },

    tooltip: function (p, c, api) {
      var tip = p.content !== undefined ? p.content : (p.tooltip !== undefined ? p.tooltip : (p.label || p.text));
      api.attr('data-tip', tip === undefined || tip === null ? '' : String(tip));
      api.attr('data-placement', String(p.placement || 'top'));
      return null;
    },

    checkbox: function (p, c, api) {
      api.attr('data-checked', p.checked ? '1' : '0');
      api.on('onChange', function (ev) {
        api.attr('data-checked', ev.target.checked ? '1' : '0');
        if (p.onChange) p.onChange(ev.target.checked);
      });
      return F(
        h('$input', { type: 'checkbox', checked: !!p.checked, disabled: p.disabled }),
        h('span', { class: 'dil-ctl-box' }, h('span', { class: 'dil-ctl-tick', html: iconOf('check') })),
        p.label ? h('span', { class: 'dil-ctl-text' }, p.label) : c
      );
    },
  };

  var groupSeq = 0;

  function menuRenderer(p, c, api) {
    var ctrl = p.value !== undefined;
    var sel = String(ctrl ? p.value : api.get('sel', ''));
    var items = [];
    if (isArray(p.options)) {
      var os = optsFromProps(p.options);
      for (var i = 0; i < os.length; i++) {
        items.push(h('div', {
          class: 'dil-menu-item', role: 'menuitem',
          'data-selected': String(os[i].value) === sel ? '1' : '0',
          onClick: (function (v) { return function () { choose(v); }; })(os[i].value)
        }, String(os[i].label)));
      }
    } else {
      for (var j = 0; j < c.length; j++) {
        items.push(h('div', { class: 'dil-menu-item', role: 'menuitem' }, c[j]));
      }
    }
    function choose(v) {
      if (p.onSelect) p.onSelect(v);
      if (p.onChange) p.onChange(v);
      if (!ctrl) { api.set('sel', String(v)); }
      api.rerender();
    }
    return items;
  }

  /* ===================== 渲染核心 ===================== */

  function compatible(a, b) {
    if (!!a.t !== !!b.t) return false;
    if (a.t) return true;
    return a.tag === b.tag;
  }

  /** 是否是需要「组件包装」的节点（未知标签也算，按普通容器退化）。 */
  function isComp(v) {
    if (v.t || v.ns || v.nat) return false;
    if (v.tag === 'svg') return false;
    if (v.tag === '#frag') return true;
    if (HOST[v.tag] || MAP[v.tag]) return true;
    return !NATIVE_HTML[v.tag];
  }

  function create(v, ns) {
    if (!v) return null;
    if (v.t) {
      var t = document.createTextNode(v.text);
      v.dom = t;
      return t;
    }
    var el;
    var comp = isComp(v);
    v.comp = comp;
    if (v.tag === '#frag') {
      el = document.createElement('span');
      el.setAttribute('class', 'dil-frag');
      el.__ns = null;
    } else if (v.nat) {
      el = document.createElement(v.tag);
      el.__ns = null;
    } else if (ns || v.tag === 'svg') {
      var useNs = ns || SVG_NS;
      el = document.createElementNS(useNs, v.tag);
      v.ns = useNs;
      el.__ns = v.tag === 'foreignObject' ? null : useNs;
      if (!ns && v.tag === 'svg') el.setAttribute('data-dil', 'svg');
    } else if (comp) {
      el = document.createElement(hostOf(v.tag));
      el.setAttribute('data-dil', v.tag);
      el.__ns = null;
    } else {
      el = document.createElement(v.tag);
      el.__ns = null;
    }
    v.dom = el;
    applyProps(el, v.ns || null, EMPTY, v.props);
    if (comp) setMapped(el, v);
    else patchChildren(el, [], v.children || []);
    return el;
  }

  var EMPTY = {};

  function update(o, w) {
    var el = o.dom;
    if (!el || el.nodeType !== 1) { w.dom = create(w, o.ns || null); return; }
    w.dom = el;
    w.ns = o.ns;
    applyProps(el, o.ns || null, o.props, w.props);
    var comp = isComp(o) || isComp(w);
    w.comp = isComp(w);
    if (comp) {
      if (isComp(o) && isComp(w)) setMapped(el, w);
      else { clearInside(el); if (isComp(w)) setMapped(el, w); else patchChildren(el, [], w.children || []); }
    } else {
      patchChildren(el, o.children || [], w.children || []);
    }
  }

  /** 组件宿主元素的内容：映射函数决定是「直接铺子节点」还是「自定义结构」。 */
  function setMapped(el, v) {
    var api = {
      el: el,
      get: function (key, init) {
        var st = el.__st;
        if (!st) st = el.__st = {};
        if (!(key in st)) st[key] = typeof init === 'function' ? init() : init;
        return st[key];
      },
      set: function (key, val) {
        var st = el.__st;
        if (!st) st = el.__st = {};
        st[key] = val;
      },
      attr: function (name, val) {
        if (val === undefined || val === null || val === false) el.removeAttribute(name);
        else el.setAttribute(name, val === true ? '' : String(val));
      },
      rerender: schedule,
      on: function (key, fn) { applyOne(el, v.ns || null, key, fn); },
    };
    var content = null;
    var list = null;
    var m = MAP[v.tag];
    if (m) {
      try {
        var r = m(v.props, v.children || [], api);
        if (isArray(r)) list = r;
        else content = r || null;
      } catch (e) {
        reportError(e);
        content = null;
      }
    }
    if (list) {
      // 映射函数直接给出子节点列表：直接铺在宿主元素里，不多余包裹一层。
      if (el.__mode !== 0) clearInside(el);
      el.__mode = 0;
      el.__content = null;
      patchChildren(el, el.__ch || [], list);
      el.__ch = list;
    } else if (content) {
      if (el.__mode !== 1) clearInside(el);
      el.__mode = 1;
      el.__ch = null;
      patchOne(el, el.__content, content);
      el.__content = content;
    } else {
      if (el.__mode !== 0) clearInside(el);
      el.__mode = 0;
      el.__content = null;
      patchChildren(el, el.__ch || [], v.children || []);
      el.__ch = v.children || [];
    }
  }

  function clearInside(el) {
    purgeV(el.__content);
    el.__content = null;
    el.__ch = null;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function purgeV(v) {
    if (!v) return;
    if (v.__st) v.__st = null;
    if (v.children) purgeList(v.children);
    if (v.__ch) purgeList(v.__ch);
    if (v.__content) purgeV(v.__content);
  }

  function purgeList(list) {
    for (var i = 0; i < list.length; i++) purgeV(list[i]);
  }

  function patchOne(parent, oldV, newV) {
    var ns = parent.__ns || null;
    if (!oldV) { if (newV) parent.appendChild(create(newV, ns)); return; }
    if (!newV) { removeNode(parent, oldV); return; }
    if (compatible(oldV, newV)) { updateNode(oldV, newV); return; }
    var fresh = create(newV, ns);
    if (oldV.dom && oldV.dom.parentNode === parent) parent.replaceChild(fresh, oldV.dom);
    else parent.appendChild(fresh);
    purgeV(oldV);
  }

  function updateNode(o, w) {
    if (o.t && w.t) {
      if (o.dom) {
        if (o.dom.nodeValue !== w.text) o.dom.nodeValue = w.text;
      }
      w.dom = o.dom;
      return;
    }
    update(o, w);
  }

  function patchChildren(parentEl, oldArr, newArr) {
    var ns = parentEl.__ns || null;
    var n = oldArr.length > newArr.length ? oldArr.length : newArr.length;
    for (var i = 0; i < n; i++) {
      var o = oldArr[i];
      var w = newArr[i];
      if (!o && !w) continue;
      if (o && !w) { removeNode(parentEl, o); continue; }
      if (!o && w) { parentEl.appendChild(create(w, ns)); continue; }
      if (compatible(o, w)) { updateNode(o, w); continue; }
      var fresh = create(w, ns);
      if (o.dom && o.dom.parentNode === parentEl) parentEl.replaceChild(fresh, o.dom);
      else parentEl.appendChild(fresh);
      purgeV(o);
    }
  }

  function removeNode(parent, v) {
    if (v && v.dom && v.dom.parentNode === parent) parent.removeChild(v.dom);
    purgeV(v);
  }

  /* ===================== 渲染循环与 hooks ===================== */

  var hooks = [];
  var hookPos = 0;
  var idSeq = 0;
  var rootFn = null;
  var tree = null;
  var queued = false;
  var inRender = false;
  var dirty = false;
  var effectJobs = [];

  function schedule() {
    if (inRender) { dirty = true; return; }
    if (!rootFn || queued) return;
    queued = true;
    Promise.resolve().then(function () {
      if (!queued) return;
      queued = false;
      renderNow();
    });
  }

  function renderNow() {
    if (!rootFn) return;
    var root = document.getElementById('root') || document.body;
    if (!root) return;
    inRender = true;
    hookPos = 0;
    effectJobs = [];
    dirty = false;
    var next = null;
    try {
      next = rootFn();
    } catch (e) {
      inRender = false;
      reportError(e);
      return;
    }
    if (!next) { inRender = false; return; }
    patchChildren(root, tree ? [tree] : [], [next]);
    tree = next;
    inRender = false;
    var jobs = effectJobs;
    effectJobs = [];
    setTimeout(function () {
      for (var i = 0; i < jobs.length; i++) {
        try { runEffectJob(jobs[i]); } catch (e) { reportError(e); }
      }
    }, 0);
    afterRender();
    if (dirty) schedule();
  }

  function afterRender() {
    var f = globalThis.__dilAfterRender;
    if (typeof f === 'function') {
      try { f(); } catch (e) { /* 高度上报失败不影响渲染 */ }
    }
  }

  function hookSlot(kind, init) {
    var slot = hooks[hookPos];
    if (!slot || slot.kind !== kind) {
      slot = hooks[hookPos] = { kind: kind };
      if (init) {
        var v = init();
        if (v) { for (var k in v) { if (Object.prototype.hasOwnProperty.call(v, k)) slot[k] = v[k]; } }
      }
    }
    hookPos++;
    return slot;
  }

  function depsChanged(prev, deps) {
    if (deps === undefined) return true;
    if (prev === undefined) return true;
    if (!(prev instanceof Array) || prev.length !== deps.length) return true;
    for (var i = 0; i < deps.length; i++) {
      if (!Object.is(prev[i], deps[i])) return true;
    }
    return false;
  }

  function runEffectJob(job) {
    if (!depsChanged(job.prev, job.deps)) return;
    job.prev = job.deps ? job.deps.slice(0) : undefined;
    if (job.cleanup) {
      var c = job.cleanup;
      job.cleanup = null;
      try { c(); } catch (e) { reportError(e); }
    }
    try {
      var r = job.fn ? job.fn() : null;
      if (typeof r === 'function') job.cleanup = r;
    } catch (e) {
      reportError(e);
    }
  }

  function hostValue(name) {
    var v = globalThis[name];
    return v && typeof v === 'object' ? v : null;
  }

  /* ===================== 对外 API ===================== */

  var DIL = {};

  DIL.render = function (fn) {
    if (typeof fn !== 'function') {
      reportError(new Error('DIL.render 需要一个根渲染函数'));
      return;
    }
    rootFn = fn;
    hooks = [];
    idSeq = 0;
    renderNow();
  };

  DIL.useState = function (init) {
    var slot = hookSlot('state', function () { return { v: undefined, has: false }; });
    if (!slot.has) {
      slot.v = typeof init === 'function' ? init() : init;
      slot.has = true;
    }
    var idx = hookPos - 1;
    var setter = function (next) {
      var cur = hooks[idx] ? hooks[idx].v : undefined;
      var nv = typeof next === 'function' ? next(cur) : next;
      if (Object.is(nv, cur)) return;
      hooks[idx].v = nv;
      schedule();
    };
    return [slot.v, setter];
  };

  DIL.useEffect = function (fn, deps) {
    var slot = hookSlot('effect', function () { return { fn: null, deps: undefined, prev: undefined, cleanup: null }; });
    slot.fn = fn;
    slot.deps = deps;
    effectJobs.push(slot);
  };

  DIL.useMemo = function (fn, deps) {
    var slot = hookSlot('memo', function () { return { v: undefined, prev: undefined }; });
    if (depsChanged(slot.prev, deps)) {
      var v = null;
      try { v = fn(); } catch (e) { reportError(e); v = slot.v; }
      slot.v = v;
      slot.prev = deps ? deps.slice(0) : undefined;
    }
    return slot.v;
  };

  DIL.useRef = function (init) {
    var slot = hookSlot('ref', function () { return { o: { current: init } }; });
    return slot.o;
  };

  DIL.useCallback = function (fn, deps) {
    var slot = hookSlot('cb', function () { return { f: fn, prev: undefined }; });
    if (depsChanged(slot.prev, deps)) {
      slot.f = fn;
      slot.prev = deps ? deps.slice(0) : undefined;
    }
    return slot.f;
  };

  DIL.useConstants = function () {
    return hostValue('__dilConstants') || {};
  };

  DIL.useAppData = function (selector) {
    var data = hostValue('__dilAppData') || {};
    return typeof selector === 'function' ? selector(data) : data;
  };

  DIL.useNow = function (intervalMs) {
    DIL.useEffect(function () {
      if (!(intervalMs > 0)) return null;
      var id = setInterval(function () { schedule(); }, intervalMs);
      return function () { clearInterval(id); };
    }, [intervalMs > 0 ? intervalMs : 0]);
    return Date.now();
  };

  DIL.useId = function () {
    var slot = hookSlot('id', function () { return { id: ID_PREFIX + '-' + (++idSeq) }; });
    return slot.id;
  };

  var __dil = {
    h: h,
    Fragment: Fragment,
    safe: safe,
    each: each,
    mdInline: mdInline,
    mdBlock: mdBlock,
    SVG_NS: SVG_NS,
  };

  /* ===================== 与宿主通信 ===================== */

  var SELF_ID = (globalThis.__dilId) || '';

  function post(msg) {
    msg.id = SELF_ID;
    try {
      if (globalThis.parent && globalThis.parent !== globalThis) globalThis.parent.postMessage(msg, '*');
    } catch (e) { /* 沙箱外不可达就忽略 */ }
    if (typeof globalThis.__dilPost === 'function') {
      try { globalThis.__dilPost(msg); } catch (e) { /* 观察器错误不影响渲染 */ }
    }
  }

  function reportError(e) {
    var msg = String(e && e.message ? e.message : e);
    if (e && e.stack) {
      var lines = String(e.stack).split('\n');
      msg = lines.slice(0, 3).join(' / ');
    }
    post({ type: 'dil:error', message: msg });
  }

  /* ===================== 挂载入口 ===================== */

  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'dil:theme') {
      document.documentElement.setAttribute('data-theme', d.theme === 'dark' ? 'dark' : 'light');
      return;
    }
    if (d.type === 'dil:constants' && d.constants) {
      globalThis.__dilConstants = d.constants;
      schedule();
      return;
    }
    if (d.type === 'dil:appData' && d.appData) {
      globalThis.__dilAppData = d.appData;
      schedule();
    }
  });

  globalThis.DIL = DIL;
  globalThis.__dil = __dil;
  if (document.getElementById('root') === null && document.body) {
    var holder = document.createElement('div');
    holder.id = 'root';
    document.body.appendChild(holder);
  }
  afterRender();
})();
`;

/** 沙箱内联脚本用的完整运行时源码（自包含、纯离线）。 */
export const SANDBOX_RUNTIME_JS: string =
  '(function () {\n  \'use strict\';\n\n  var SVG_NS = \'http:\' + \'//www.w3.org/2000/svg\';\n  var ID_PREFIX = \'dil\';\n\n' +
  injectIcons() +
  RUNTIME_BODY;
