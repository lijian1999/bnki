/**
 * DIL 内置 SVG 图标库（离线，全部内联，不加载任何外部资源）。
 *
 * 所有图标统一使用 `viewBox="0 0 24 24"` + `stroke="currentColor"`，
 * 因此能自动跟随所在文字颜色，亮/暗主题切换时无需额外处理。
 */

/** 图标包裹标签：尺寸用 em，跟字号走；垂直微调避免与文字错位。 */
function svg(body: string): string {
  const open =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" width="1em" height="1em" ' +
    'style="vertical-align:-.125em">';
  return open + body + '</svg>';
}

/** 实心图标包裹（用于 *-filled 变体）。 */
function svgFilled(body: string): string {
  const open =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" width="1em" height="1em" ' +
    'style="vertical-align:-.125em">';
  return open + body + '</svg>';
}

/** 图标名 → 内联 SVG 字符串。 */
export const DIL_ICONS: Record<string, string> = {
  // —— 提示 / 状态 ——
  'alert-triangle': svg('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>'),
  'info': svg('<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
  'check': svg('<path d="M20 6 9 17l-5-5"/>'),
  'check-circle': svg('<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>'),
  'check-circle-filled': svgFilled('<circle cx="12" cy="12" r="9"/><path d="M10.6 16.4 6.9 12.7l1.6-1.6 2.1 2.1 4.9-5 1.6 1.6Z" fill="var(--dil-icon-bg, #fff)"/>'),
  'x': svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  'x-circle': svg('<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
  'plus': svg('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  'zap': svg('<path d="M13 2 3 14h8l-1 8 10-12h-8l1-8Z"/>'),
  'sparkles': svg('<path d="M12 3l1.9 4.6L18.5 9l-4.6 1.4L12 15l-1.9-4.6L5.5 9l4.6-1.4Z"/><path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9Z"/>'),
  'clock': svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  'loader': svg('<circle cx="12" cy="12" r="9" opacity=".25"/><path d="M12 3a9 9 0 0 1 9 9"/>'),

  // —— 箭头 ——
  'arrow-up': svg('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'),
  'arrow-down': svg('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>'),
  'arrow-left': svg('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>'),
  'arrow-right': svg('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>'),
  'arrow-down-up': svg('<path d="M8 3v14"/><path d="m4 13 4 4 4-4"/><path d="M16 21V7"/><path d="m20 11-4-4-4 4"/>'),
  'chevron-down': svg('<path d="m6 9 6 6 6-6"/>'),
  'chevron-up': svg('<path d="m18 15-6-6-6 6"/>'),
  'chevron-left': svg('<path d="m15 18-6-6 6-6"/>'),
  'chevron-right': svg('<path d="m9 18 6-6-6-6"/>'),
  'refresh-cw': svg('<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>'),
  'rotate-ccw': svg('<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>'),

  // —— 文件 / 目录 ——
  'file': svg('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>'),
  'file-text': svg('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M8 13h8"/><path d="M8 17h5"/>'),
  'file-code': svg('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="m10 12-2 2 2 2"/><path d="m14 12 2 2-2 2"/>'),
  'file-x': svg('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="m10 12 4 4"/><path d="m14 12-4 4"/>'),
  'folder': svg('<path d="M4 5h5l2 2h9v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/>'),
  'folder-open': svg('<path d="M4 5h5l2 2h8a1 1 0 0 1 1 1v1"/><path d="M2.6 10h18.3l-1.6 7a2 2 0 0 1-2 1.6H6.2a2 2 0 0 1-2-1.6Z"/>'),
  'copy': svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  'trash-2': svg('<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M6 6v14a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/>'),
  'book': svg('<path d="M4 4a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2Z"/><path d="M9 4v16"/>'),
  'book-open': svg('<path d="M12 6c-2-1.5-4.5-2-8-2v14c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V4c-3.5 0-6 .5-8 2Z"/><path d="M12 6v14"/>'),
  'code': svg('<path d="m8 18-6-6 6-6"/><path d="m16 6 6 6-6 6"/>'),
  'terminal': svg('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 9 3 3-3 3"/><path d="M12 15h5"/>'),

  // —— 版本控制 ——
  'git-branch': svg('<circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 9v6"/><path d="M18 9a9 9 0 0 1-9 9"/>'),
  'git-commit': svg('<circle cx="12" cy="12" r="3"/><path d="M3 12h6"/><path d="M15 12h6"/>'),
  'git-merge': svg('<circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M18 9a9 9 0 0 0-9-3"/><path d="M6 9v6"/>'),
  'github': svg('<path d="M12 2a10 10 0 0 0-3.2 19.5c-.5.1-.7-.2-.7-.5v-2c-2.8.6-3.4-1.3-3.4-1.3-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.6 2.4 1.1 3 .9.1-.7.3-1.1.6-1.4-2.2-.3-4.5-1.1-4.5-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .9-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.3 4.7-4.5 5 .3.3.6.9.6 1.9v2.8c0 .3-.2.6-.7.5A10 10 0 0 0 12 2Z"/>'),

  // —— 计算 / 基础设施 ——
  'cpu': svg('<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9.5 3v2M14.5 3v2M9.5 19v2M14.5 19v2M3 9.5h2M3 14.5h2M19 9.5h2M19 14.5h2"/>'),
  'server': svg('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01"/><path d="M7 16.5h.01"/>'),
  'database': svg('<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>'),
  'laptop': svg('<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M2 20h20"/>'),
  'square': svg('<rect x="4" y="4" width="16" height="16" rx="2"/>'),
  'settings': svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
  'lock': svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  'globe': svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18"/>'),
  'link': svg('<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>'),
  'layers': svg('<path d="m12 2 9 5-9 5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'),
  'search': svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  'user': svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  'play': svg('<path d="M7 4.5v15l12-7.5Z"/>'),

  // —— 教学常用 ——
  'graduation-cap': svg('<path d="m12 3 9 4.5-9 4.5-9-4.5Z"/><path d="M7 10v5c0 1.4 2.7 2.5 5 2.5s5-1.1 5-2.5v-5"/><path d="M21 8v6"/>'),
  'lightbulb': svg('<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 2a7 7 0 0 0-4 12c.6.5 1 1.2 1 2h6c0-.8.4-1.5 1-2a7 7 0 0 0-4-12Z"/>'),
  'target': svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>'),
  'flag': svg('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V4s-1 1-4 1-5-2-8-2-4 1-4 1Z"/><path d="M4 22v-7"/>'),
  'star': svg('<path d="m12 3 2.7 5.6 6 .9-4.4 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.3 9.5l6-.9Z"/>'),
  'calendar': svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4"/><path d="M16 3v4"/><path d="M3 11h18"/>'),
  'message-circle': svg('<path d="M21 12a9 9 0 1 1-3.5-7.1L21 4l-.9 3A9 9 0 0 1 21 12Z"/>'),
  'trending-up': svg('<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  'compass': svg('<circle cx="12" cy="12" r="9"/><path d="m15 9-2 5-4 1 2-5Z"/>'),
  'menu': svg('<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>'),
  'external-link': svg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>'),
  'eye': svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>'),
  'image': svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m4 19 5-5 3 3 3-3 5 5"/>'),
};

/** 图标找不到时的兜底图标（一个中性的圆点方框）。 */
export const DEFAULT_DIL_ICON: string = svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v4"/><path d="M12 16h.01"/>');

/** 按名字取图标；未知名字返回兜底图标，保证永不出错。 */
export function dilIcon(name: string): string {
  return DIL_ICONS[name] ?? DEFAULT_DIL_ICON;
}
