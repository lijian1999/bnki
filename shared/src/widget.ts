/** ChatGPT DIL 交互与图示组件（widget）的共享类型、组件分级表与引用解析工具。 */

export interface DilWidgetPayload {
  /** 格式版本，当前固定为 1 */
  version: 1;
  /** interactive（含状态/事件/交互控件）或 static（纯静态视觉图示） */
  kind: 'interactive' | 'static';
  /** 简短标题（用于封面、工具栏与编辑器积木头） */
  title: string;
  /** 该块依赖的 {@body ...} 语句列表（已去掉 {@body 和 }） */
  bodies: string[];
  /** 原始 DIL 标签源码（完整保留，便于未来升级渲染引擎时无损生效） */
  source: string;
  /** 该块中出现的 DIL 组件标签名（去重排序） */
  tags: string[];
  /** 原始对话消息 ID（可选） */
  messageId?: string;
}

/** 一档：学习模式核心必备（37 个，100% 离线） */
export const TIER1_DIL_TAGS: readonly string[] = [
  'accordion', 'badge', 'bold', 'box', 'button', 'caption', 'card', 'checkbox',
  'code', 'column', 'divider', 'grid', 'grid-item', 'icon', 'image', 'input',
  'label', 'list', 'list-item', 'math', 'radio', 'radio-group', 'row',
  'segmented-control', 'segmented-control-option', 'select', 'slider', 'spacer',
  'svg', 'switch', 'tab', 'table', 'table-cell', 'table-row', 'tabs', 'text', 'title',
];

/** 二档：进阶可离线组件（30 个，100% 离线） */
export const TIER2_DIL_TAGS: readonly string[] = [
  'alert', 'bento', 'blockquote', 'carousel-item', 'chip-input', 'citation-pill',
  'flashcard-flip', 'flow', 'flow-item', 'heading', 'link', 'list-item-description',
  'loading', 'loading-block', 'loading-indicator', 'markdown', 'menu', 'native-menu',
  'popover-content', 'popover-trigger', 'pressable', 'pulse-indicator', 'shimmer-text',
  'stack', 'stack-item', 'table-row-label', 'table-section', 'textarea', 'toolbar', 'tooltip',
];

/** 全部可离线渲染的 67 个 DIL 组件标签 */
export const OFFLINE_DIL_TAGS: ReadonlySet<string> = new Set([
  ...TIER1_DIL_TAGS,
  ...TIER2_DIL_TAGS,
]);

/** 三档：依赖服务端/外部资源的 12 个组件（走静态截图兜底） */
export const TIER3_FALLBACK_TAGS: ReadonlySet<string> = new Set([
  'celebration', 'chart', 'lottie', 'pie-chart', 'segmented-bar-chart', 'youtube',
  'carousel', 'date-picker', 'html-view', 'read-only-html-view', 'search-image', 'swipe-stack',
]);

/** 常见交互控件标签（用于快速判定 interactive 还是 static） */
export const INTERACTIVE_DIL_TAGS: ReadonlySet<string> = new Set([
  'accordion', 'button', 'checkbox', 'chip-input', 'flashcard-flip', 'input',
  'menu', 'native-menu', 'popover-trigger', 'pressable', 'radio', 'radio-group',
  'segmented-control', 'select', 'slider', 'switch', 'tab', 'tabs', 'textarea',
]);

const WIDGET_FRAG_RE = /#widget=([a-zA-Z0-9_-]{8,64})$/;

/** 从图片 src 中解析封面地址和 widgetHash（若不含 #widget= 则 widgetHash 为 null）。 */
export function parseWidgetSrc(src: string): { coverSrc: string; widgetHash: string | null } {
  const m = WIDGET_FRAG_RE.exec(src);
  if (!m) return { coverSrc: src, widgetHash: null };
  return {
    coverSrc: src.slice(0, m.index),
    widgetHash: m[1],
  };
}

/** 拼装带 #widget=<hash> 的图片引用路径。 */
export function formatWidgetSrc(coverSrc: string, widgetHash: string): string {
  const clean = parseWidgetSrc(coverSrc).coverSrc;
  return `${clean}#widget=${widgetHash}`;
}
