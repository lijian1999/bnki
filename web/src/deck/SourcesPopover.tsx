// 卡片集顶部「关联对话」浮层：列出关联来源，支持按来源筛选、内联改标题/链接与打开原对话。
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { relTime } from '@bnki/shared';
import type { DeckSource, ID } from '@bnki/shared';
import { api } from '../api';
import { invalidateDeck } from '../queries';
import { toast } from '../ui/toast';
import type { JSX } from 'react';

export interface SourcesPopoverProps {
  deckId: ID;
  sources: DeckSource[];
  filterId: ID | null;
  onFilter: (id: ID | null) => void;
  onClose: () => void;
}

/** 来源标题：没有标题时用简化域名，域名解析不出来就退回链接本身。 */
export function sourceLabel(s: DeckSource): string {
  const title = s.title.trim();
  if (title) return title;
  try {
    return new URL(s.url).hostname;
  } catch {
    return s.url;
  }
}

/** 副行：卡片数 + 最近的同步 / 更新时间。 */
function sourceSub(s: DeckSource): string {
  const time = s.lastSyncedAt ?? s.updatedAt;
  const when = time ? ` · ${relTime(Date.now() - time)}前` : '';
  return `${s.cardCount} 张卡${when}`;
}

export default function SourcesPopover(props: SourcesPopoverProps): JSX.Element {
  const { deckId, sources, filterId, onFilter } = props;
  const qc = useQueryClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  const [editing, setEditing] = useState<ID | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');

  // 点击浮层外部或按 Esc 关闭；点顶部入口按钮交给 DeckPage 自己切换，避免刚关又开
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Element | null;
      if (t?.closest('.sources-trigger')) return;
      if (!rootRef.current?.contains(t as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const toggleFilter = (id: ID): void => {
    onFilter(filterId === id ? null : id);
  };

  const startEdit = (s: DeckSource): void => {
    setEditing(s.id);
    setTitleDraft(s.title);
    setUrlDraft(s.url);
  };

  const save = async (s: DeckSource): Promise<void> => {
    const title = titleDraft.trim();
    const url = urlDraft.trim();
    if (!url) {
      toast('来源链接不能为空');
      return;
    }
    try {
      await api.sources.update(s.id, { title, url });
      invalidateDeck(qc, deckId);
      setEditing(null);
    } catch {
      toast('保存失败');
    }
  };

  return (
    <div className="sources-popover" ref={rootRef}>
      <div className="sources-popover-head">
        <b>关联对话</b>
        <span className="hint-text">{sources.length} 个来源</span>
        <button className="icon-btn" title="关闭" onClick={props.onClose}>
          ×
        </button>
      </div>
      <div className="sources-list">
        {sources.map((s) => (
          <div
            key={s.id}
            className={`source-item${filterId === s.id ? ' on' : ''}`}
            onClick={(e) => {
              const t = e.target as HTMLElement;
              if (t.closest('input, button')) return;
              toggleFilter(s.id);
            }}
          >
            {editing === s.id ? (
              <div className="source-edit">
                <input
                  className="text-input"
                  value={titleDraft}
                  placeholder="标题"
                  onChange={(e) => setTitleDraft(e.target.value)}
                />
                <input
                  className="text-input"
                  value={urlDraft}
                  placeholder="链接"
                  onChange={(e) => setUrlDraft(e.target.value)}
                />
                <div className="source-edit-actions">
                  <button className="btn sm primary" onClick={() => void save(s)}>
                    保存
                  </button>
                  <button className="btn sm ghost" onClick={() => setEditing(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="source-main">
                  <div className="source-title">{sourceLabel(s)}</div>
                  <div className="source-sub">{sourceSub(s)}</div>
                </div>
                <div className="source-actions">
                  <button
                    className="source-filter-btn"
                    title={filterId === s.id ? '取消按此对话筛选' : '按此对话筛选'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFilter(s.id);
                    }}
                  >
                    {filterId === s.id ? '取消筛选' : '筛选'}
                  </button>
                  <button
                    className="icon-btn"
                    title="编辑来源"
                    onClick={(e) => {
                      e.stopPropagation();
                      startEdit(s);
                    }}
                  >
                    ✎
                  </button>
                  <button
                    className="icon-btn"
                    title="打开来源"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.open(s.url, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    ↗
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
