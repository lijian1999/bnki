// 卡片来源图标：站外打开（外链箭头）与卡片集顶部的关联对话入口，均为 currentColor 纯 SVG。
import type { CardSource } from '@bnki/shared';
import { buildSourceJumpUrl } from '@bnki/shared';
import type { JSX } from 'react';

/** 打开原对话 / 来源链接：方框带右上外跳箭头。 */
export function ExternalSourceIcon(): JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9 3h4v4" />
      <path d="M13 3 7.5 8.5" />
      <path d="M12.5 9.5v3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3" />
    </svg>
  );
}

/** 关联对话列表入口：对话气泡图标。 */
export function SourcesListIcon(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H2.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" />
    </svg>
  );
}

/** 来源按钮的悬停提示：ChatGPT 来源叫“打开原对话”，其他叫“打开来源”。 */
export function sourceTooltip(source: CardSource): string {
  if (source.kind === 'chatgpt') return source.title ? `打开原对话：${source.title}` : '打开原对话';
  return source.title ? `打开来源：${source.title}` : `打开来源：${source.url}`;
}

/** 在新标签页打开来源（ChatGPT 来源带锚点时由扩展自动定位）。 */
export function openCardSource(source: CardSource): void {
  window.open(buildSourceJumpUrl(source), '_blank', 'noopener,noreferrer');
}
