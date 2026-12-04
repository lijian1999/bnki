/**
 * DIL 交互组件的宿主容器：拉取 widget.json、编译、生成离线沙箱 HTML，
 * 再用 `<iframe sandbox="allow-scripts">` 渲染；顶部工具栏可切回静态封面图。
 *
 * 沙箱只开了 allow-scripts（无 allow-same-origin），与宿主唯一的通信方式是 postMessage。
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import { compileDilTemplate, type DilWidgetPayload } from '@bnki/shared';
import { buildSandboxHtml } from './sandboxHtml';
import { sampleCoverBackground } from './coverBackground';

export interface DilWidgetFrameProps {
  widgetHash: string;
  coverSrc: string;
  alt?: string;
}

/** 内存级缓存，避免同一卡片来回切换时重复请求同一个 widget.json。 */
const payloadCache = new Map<string, DilWidgetPayload>();

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function newInstance(): string {
  return `dil-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
}

/** 去掉导入时残留的模板表达式，避免工具栏标题显示 {...}。 */
function cleanWidgetTitle(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\{[^}]*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 沙箱上报的高度做钳制，避免异常值把页面撑爆或压扁。 */
function clampHeight(value: number): number {
  if (!Number.isFinite(value)) return MIN_HEIGHT;
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value)));
}

export function DilWidgetFrame(props: DilWidgetFrameProps): JSX.Element {
  const { widgetHash, coverSrc, alt } = props;
  const idRef = useRef<string>(newInstance());
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [payload, setPayload] = useState<DilWidgetPayload | null>(null);
  const [srcDoc, setSrcDoc] = useState('');
  const [failed, setFailed] = useState(false);
  const [sandboxError, setSandboxError] = useState('');
  const [height, setHeight] = useState(0);
  const [live, setLive] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>(currentTheme);
  // 透明封面需要补一层底色，否则深色主题下会变成黑底、看不清内容。
  const [coverBg, setCoverBg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCoverBg(null);
    void sampleCoverBackground(coverSrc).then((bg) => {
      if (!cancelled) setCoverBg(bg);
    });
    return () => {
      cancelled = true;
    };
  }, [coverSrc]);

  // 拉取并编译 widget：编译失败（比如含暂不支持的组件）也算加载失败，直接降级到封面图。
  useEffect(() => {
    let cancelled = false;
    setPayload(null);
    setSrcDoc('');
    setFailed(false);
    setSandboxError('');
    setHeight(0);
    const apply = (data: DilWidgetPayload): void => {
      try {
        const code = compileDilTemplate(data.bodies, data.source);
        if (cancelled) return;
        setSrcDoc(buildSandboxHtml(code, {
          id: idRef.current,
          theme: currentTheme(),
          constants: {},
          appData: {},
        }));
        setPayload(data);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    const cached = payloadCache.get(widgetHash);
    if (cached) {
      apply(cached);
      return;
    }
    fetch(`/media/${widgetHash}.widget.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
        return res.json() as Promise<DilWidgetPayload>;
      })
      .then((data) => {
        payloadCache.set(widgetHash, data);
        apply(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [widgetHash]);

  // 主题：跟随宿主 data-theme 实时切换沙箱配色。
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'dil:theme', theme }, '*');
  }, [theme, srcDoc]);

  // 沙箱消息：只接受本实例 id 的高度与错误上报。
  useEffect(() => {
    const onMessage = (ev: MessageEvent): void => {
      const data = ev.data as { type?: string; id?: string; height?: number; message?: string } | null;
      if (!data || typeof data !== 'object' || data.id !== idRef.current) return;
      if (data.type === 'dil:resize') setHeight(clampHeight(Number(data.height)));
      else if (data.type === 'dil:error') setSandboxError(String(data.message || '组件渲染失败'));
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, []);

  const title = cleanWidgetTitle(payload?.title) || cleanWidgetTitle(alt) || '交互组件';
  const degraded = failed || sandboxError !== '';
  const showLive = live && !degraded && srcDoc !== '';
  const frameHeight = clampHeight(height || MIN_HEIGHT);

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 14, background: 'var(--panel)', overflow: 'hidden' }}>
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
        padding: '7px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel)',
        fontSize: 12, color: 'var(--text-2)',
      }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{
            width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
            background: showLive ? 'var(--green)' : 'var(--text-3)',
          }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        </span>
        <button
          type="button"
          onClick={() => setLive((v) => !v)}
          style={{
            border: '1px solid var(--line-2)', background: 'var(--panel-2)', color: 'var(--text-2)',
            fontSize: 11.5, padding: '3px 9px', borderRadius: 999, cursor: 'pointer', flex: '0 0 auto',
          }}
        >
          {showLive ? '🖼️ 切回静态图' : '⚡ 恢复实时渲染'}
        </button>
      </div>
      {!showLive && (
        <div style={{ position: 'relative', background: coverBg ?? 'var(--panel-2)' }}>
          <img src={coverSrc} alt={alt || ''} style={{ display: 'block', width: '100%' }} />
          {degraded && (
            <div style={{
              position: 'absolute', left: 10, right: 10, bottom: 10, padding: '6px 10px',
              borderRadius: 10, background: 'var(--mask, rgba(0,0,0,.55))', color: '#fff', fontSize: 12,
            }}>
              {failed ? '实时组件加载失败，已回退到静态封面图' : '实时组件运行出错：' + sandboxError}
            </div>
          )}
        </div>
      )}
      {showLive && (
        <iframe
          ref={iframeRef}
          title={title}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ width: '100%', height: frameHeight, border: 0, display: 'block', background: 'var(--bg)' }}
        />
      )}
    </div>
  );
}

export default DilWidgetFrame;
