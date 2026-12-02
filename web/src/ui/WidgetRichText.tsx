/**
 * 渲染卡片 Markdown，并把其中的交互组件占位（`.widget-wrap[data-widget]`）
 * 升级成真实可点击的 `<DilWidgetFrame>`；没有交互组件时直接输出原 HTML，零额外开销。
 */
import type { JSX } from 'react';
import { renderMarkdown } from '@bnki/shared/markdown';
import { DilWidgetFrame } from '../dil/DilWidgetFrame';

export interface WidgetRichTextProps {
  markdown: string;
  className?: string;
}

interface WidgetSlot {
  widgetHash: string;
  coverSrc: string;
  alt: string;
}

type Piece = { html: string } | { widget: WidgetSlot };

const WIDGET_SELECTOR = 'span.widget-wrap[data-widget]';

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function hasWidget(el: Element): boolean {
  return el.matches(WIDGET_SELECTOR) || el.querySelector(WIDGET_SELECTOR) !== null;
}

function widgetSlot(el: Element): WidgetSlot {
  return {
    widgetHash: el.getAttribute('data-widget') ?? '',
    coverSrc: el.getAttribute('data-cover') ?? '',
    alt: el.querySelector('img')?.getAttribute('alt') ?? '',
  };
}

/** 元素的浅克隆（保留 class、data-* 等全部属性），用来把组件前后的普通内容重新包回去。 */
function shallowClone(el: Element): Element {
  return el.cloneNode(false) as Element;
}

function nodeHtml(node: Node): string {
  if (node.nodeType === Node.ELEMENT_NODE) return (node as Element).outerHTML;
  return escapeText(node.textContent ?? '');
}

/**
 * 把一个含交互组件的元素拆成两类片段：普通 HTML（保留原有标签与属性）与交互组件。
 * 组件一律提升为块级片段，避免 `<div>` 嵌进 `<p>`。
 */
function splitElement(el: Element): Piece[] {
  if (el.matches(WIDGET_SELECTOR)) return [{ widget: widgetSlot(el) }];

  const parts: Piece[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && hasWidget(child as Element)) {
      parts.push(...splitElement(child as Element));
    } else {
      parts.push({ html: nodeHtml(child) });
    }
  }

  // 只包着一个组件的元素（如 <p><span class="widget-wrap">…</span></p>）整体提升，去掉空壳
  if (parts.every((p) => 'widget' in p)) return parts;

  // 连续的非组件片段用同一个浅克隆元素重新包起来，保证段落/列表项等结构不丢
  const out: Piece[] = [];
  let buffer = '';
  const flush = (): void => {
    if (buffer === '') return;
    const wrap = shallowClone(el);
    wrap.innerHTML = buffer;
    out.push({ html: wrap.outerHTML });
    buffer = '';
  };
  for (const part of parts) {
    if ('widget' in part) {
      flush();
      out.push(part);
    } else {
      buffer += part.html;
    }
  }
  flush();
  return out;
}

/** 把整段渲染结果拆成可直接交给 React 渲染的片段列表。 */
function splitHtml(html: string): Piece[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const pieces: Piece[] = [];
  for (const child of Array.from(doc.body.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      pieces.push(...(hasWidget(el) ? splitElement(el) : [{ html: el.outerHTML }]));
    } else if ((child.textContent ?? '').trim() !== '') {
      pieces.push({ html: escapeText(child.textContent ?? '') });
    }
  }
  return pieces;
}

export function WidgetRichText(props: WidgetRichTextProps): JSX.Element {
  const html = renderMarkdown(props.markdown);

  // 快速路径：没有交互组件时原样输出
  if (!html.includes('data-widget=')) {
    return <div className={props.className} dangerouslySetInnerHTML={{ __html: html }} />;
  }

  return (
    <div className={props.className}>
      {splitHtml(html).map((piece, i) =>
        'widget' in piece ? (
          <div key={i} className="widget-host-block">
            <DilWidgetFrame
              widgetHash={piece.widget.widgetHash}
              coverSrc={piece.widget.coverSrc}
              alt={piece.widget.alt}
            />
          </div>
        ) : (
          <div key={i} style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: piece.html }} />
        ),
      )}
    </div>
  );
}

export default WidgetRichText;
