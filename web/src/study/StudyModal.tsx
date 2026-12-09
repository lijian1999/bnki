// 学习弹窗：队列由服务端生成、评分走接口；界面结构照原型 renderStudy / studyDoneHTML / studyKeys。
// 卡片内容优先取 ['items', deckId] 缓存（在学习中编辑过也能看到新内容），取不到才用 session 返回的卡片。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CARD_TYPE_NAMES, CONTENT_NAMES, HOUR,
  dueCutoff, previews, relTime, resolveStudyCfg, schedCfgFor,
  type CardItem, type CardState, type ID, type Item, type QueueEntry, type Rating, type StudyCfg, type StudyContent,
} from '@bnki/shared';
import { api } from '../api';
import { invalidateDeck, useDeck, useDecks, useItems, useSettings } from '../queries';
import { useUI, type StudyTarget } from '../store';
import { Modal } from '../ui/Modal';
import { openMenu } from '../ui/menu';
import { toast } from '../ui/toast';
import { WidgetRichText } from '../ui/WidgetRichText';
import { fmtMDHM } from '../format';
import { canSpeak, hideClozes, ttsText, utter } from '../tts';
import { copyCardLink } from '../cardLink';
import { ExternalSourceIcon, openCardSource, sourceTooltip } from '../ui/SourceIcon';
import { customTimeMenu, studyMenu, type StudyOps } from './studyMenus';
import { errText } from './util';
import StudyIntro from './StudyIntro';
import type { SchedCfg } from '@bnki/shared';
import type { CSSProperties, JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

interface View {
  revealed: Set<number>; // 已揭示的挖空编号（按内容里出现的顺序，0 起）
  ans: boolean; // 问答卡显示答案
  hint: boolean; // 问答卡显示提示
  hideHint: boolean;
  topic: boolean; // 主题卡显示内容
}

interface Pos {
  queue: QueueEntry[];
  idx: number;
  done: boolean;
}

const freshView = (): View => ({ revealed: new Set(), ans: false, hint: false, hideHint: false, topic: false });
const GRADE_NAMES: Record<number, string> = { 1: '忘记了', 2: '模糊', 3: '记住了', 4: '很简单' };

/** 卡片高度下限：头部 52 + 状态行 44 + 底部 112，再留约 100px 内容。 */
const MIN_STUDY_H = 320;
/** 高度上限留白，和 app.css 里 min(…, calc(100vh - 80px)) 保持一致。 */
const STUDY_VP_GAP = 80;

/** 队列空时按学习内容提示（文案照原型 startStudy）；拿不到 content 时用返回的 label 反推。 */
function emptyText(content: StudyContent | undefined, label: string): string {
  const c = content ?? (Object.keys(CONTENT_NAMES) as StudyContent[]).find((k) => CONTENT_NAMES[k] === label);
  if (c === 'review') return '当前没有需要复习的卡片';
  if (c === 'new') return '今天的新卡已学完（或没有未学卡片）';
  return '当前待学卡片已清空 🎉';
}

export default function StudyModal(): JSX.Element | null {
  const target = useUI((s) => s.study);
  if (!target) return null;
  // key 变化让状态整套重建（同一卡片集换一组重开也一样）
  const key = target.viewer
    ? `v:${target.deckId}:${target.cardIds.join(',')}:${target.cardId}`
    : `s:${target.deckId}:${target.content ?? ''}`;
  // 说明框排在学习弹窗后面挂载，才在浮层栈的最上层
  return (
    <>
      <StudyView key={key} target={target} />
      {!target.viewer && <StudyIntro />}
    </>
  );
}

function StudyView(props: { target: StudyTarget }): JSX.Element | null {
  const target = props.target;
  const deckId = target.deckId;
  const viewer = target.viewer === true;
  const content: StudyContent | undefined = target.viewer ? undefined : target.content;
  const qc = useQueryClient();
  const { data: deck } = useDeck(deckId);
  const { data: items } = useItems(deckId);
  const { data: settings } = useSettings();
  const { data: allDecks } = useDecks({ view: 'all' });
  const openEditor = useUI((s) => s.openEditor);
  const closeStudy = useUI((s) => s.closeStudy);

  const [pos, setPos] = useState<Pos>({ queue: [], idx: 0, done: false });
  const [ready, setReady] = useState(false); // 队列就绪，可以出卡
  const [label, setLabel] = useState('');
  const [sessCards, setSessCards] = useState<CardItem[]>([]);
  const [more, setMore] = useState(0); // 结束页“再学一组”的数量
  const [view, setView] = useState<View>(freshView);

  const contentRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [dragH, setDragH] = useState<number | null>(null); // 拖动中的临时高度，松手后才写库
  const pendingH = useRef<number | null>(null); // 键盘微调后等 keyup 再保存
  const counterRef = useRef<HTMLSpanElement>(null);
  const clozeTotal = useRef(0);
  const startAt = useRef(Date.now()); // 本次学习开始
  const cardStart = useRef(Date.now()); // 这张卡开始显示的时间（评分时长用）
  const results = useRef<Record<number, number>>({ 1: 0, 2: 0, 3: 0, 4: 0 });

  // 朗读状态：递增序号让过期的 onend 失效；active 表示“朗读进行中”（自动续读和按钮 on 都看它）
  const speakSeq = useRef(0);
  const speakActive = useRef(false);
  const speakLoopText = useRef('');
  const posRef = useRef(pos);
  posRef.current = pos;
  const [speaking, setSpeaking] = useState(false);

  const entry = pos.queue[pos.idx];
  const cardId = entry?.cardId;
  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i] as const)), [items]);
  const raw = cardId ? byId.get(cardId) ?? sessCards.find((c) => c.id === cardId) : undefined;
  const card: CardItem | null = raw && raw.kind === 'card' ? raw : null;

  const resolved = deck && settings ? resolveStudyCfg(deck.studyCfg, settings) : null;
  const cfg: SchedCfg | null = resolved && settings ? schedCfgFor(settings, resolved) : null;

  const close = (): void => {
    invalidateDeck(qc, deckId);
    closeStudy();
  };

  // 打开时取队列：学习模式问服务器，查看器直接用 cardIds（不请求 session）
  useEffect(() => {
    if (viewer) {
      const ids = (target as { cardIds: ID[] }).cardIds;
      const from = (target as { cardId: ID }).cardId;
      const queue: QueueEntry[] = ids.map((id) => ({ cardId: id, rep: false, flipped: false }));
      setPos({ queue, idx: Math.max(0, queue.findIndex((q) => q.cardId === from)), done: !queue.length });
      setLabel('全部卡片');
      setSessCards([]);
      setReady(true);
      return;
    }
    let dead = false;
    void api.study
      .session(deckId, content)
      .then((r) => {
        if (dead) return;
        if (!r.queue.length) {
          toast(emptyText(content, r.label));
          closeStudy();
          return;
        }
        startAt.current = Date.now();
        results.current = { 1: 0, 2: 0, 3: 0, 4: 0 };
        setPos({ queue: r.queue, idx: 0, done: false });
        setLabel(r.label);
        setSessCards(r.cards);
        setReady(true);
      })
      .catch((e: unknown) => {
        if (dead) return;
        toast(errText(e));
        closeStudy();
      });
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, viewer, content]);

  // 换卡（含队列插入导致当前位置换了卡）就重置显示状态和计时
  useEffect(() => {
    setView(freshView());
    cardStart.current = Date.now();
  }, [cardId, pos.idx]);

  // 结束页：非查看器再问一次队列，决定要不要显示“再学一组”
  useEffect(() => {
    if (!pos.done || viewer) return;
    let dead = false;
    void api.study
      .session(deckId, content)
      .then((r) => {
        if (!dead) setMore(r.queue.length);
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.done, viewer, deckId]);

  // 挖空按出现顺序编号，按已揭示集合换类名；计数器同步文字
  useEffect(() => {
    const root = contentRef.current;
    const counter = counterRef.current;
    if (!root || !counter) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>('.cloze'));
    clozeTotal.current = els.length;
    els.forEach((el, i) => {
      const shown = view.revealed.has(i);
      el.dataset.ci = String(i);
      el.classList.toggle('shown', shown);
      el.classList.toggle('hidden-c', !shown);
    });
    counter.classList.toggle('hidden', els.length === 0);
    counter.textContent = `挖空 ${els.filter((_, i) => view.revealed.has(i)).length}/${els.length}　V`;
  });

  // 朗读中换卡：连续模式接着读新卡；单卡循环停止；单次不打断当前这条语音。
  // 关闭学习弹窗（组件卸载）时停止朗读。
  useEffect(() => {
    if (!speakActive.current) return;
    const mode = settings?.ttsMode ?? 'once';
    if (mode === 'loop') stopSpeak();
    else if (mode === 'continuous') continueSpeak();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, pos.idx, pos.done]);

  useEffect(() => () => void window.speechSynthesis?.cancel(), []);
  // 拖到一半组件被卸载（Esc / 换卡重开）时，别把整页光标留在拖拽态
  useEffect(() => () => document.body.classList.remove('col-resize'), []);

  if (!ready || !resolved || !settings || !cfg) return <Modal raw onClose={close}>{null}</Modal>;
  // 条目还没加载出来时先不出卡（查看器只有 items 这一个内容来源）
  if (!card && items === undefined && sessCards.length === 0) return <Modal raw onClose={close}>{null}</Modal>;
  const done = pos.done || !card;

  const flip = card !== null && entry?.flipped === true && card.cardType === 'qa';
  const qSrc = card ? (flip ? card.back : card.front) : '';
  const aSrc = card ? (flip ? card.front : card.back) : '';
  const canGrade =
    card !== null && (card.cardType === 'note' || (card.cardType === 'qa' && view.ans) || (card.cardType === 'topic' && view.topic));
  const preview: Record<number, string> | null =
    entry?.rep && settings.requeueNoReschedule ? null : previews(card?.state ?? null, Date.now(), cfg, settings.easyButton ? 4 : 3);

  // ---------- 卡片高度：只动高度，宽度继续由 size-* 预设决定 ----------
  const clampHeight = (h: number): number => {
    const max = Math.max(MIN_STUDY_H, window.innerHeight - STUDY_VP_GAP);
    return Math.min(Math.max(Math.round(h), MIN_STUDY_H), max);
  };

  /** 写回 decks.studyCfg.height（整块替换，所以传 null 就是删掉这个字段）。 */
  const saveHeight = (h: number | null): void => {
    const next: StudyCfg = { ...(deck?.studyCfg ?? {}) };
    if (h == null) delete next.height;
    else next.height = Math.round(h);
    void api.decks
      .update(deckId, { studyCfg: next })
      .then((d) => {
        qc.setQueryData(['deck', deckId], d);
        setDragH(null); // 库里的值已经到了，交回给 resolved.height
      })
      .catch((e: unknown) => {
        setDragH(null); // 保存失败就回到已保存的高度
        toast(errText(e));
      });
  };

  const resetHeight = (): void => {
    if (resolved.height == null) return;
    saveHeight(null);
    toast('已恢复默认高度');
  };

  const gripDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const gripEl = e.currentTarget;
    const y0 = e.clientY;
    const h0 = gripEl.parentElement?.getBoundingClientRect().height ?? 0;
    if (!h0) return;
    let last: number | null = null;
    gripEl.classList.add('active');
    document.body.classList.add('col-resize');
    const onMove = (ev: PointerEvent): void => {
      // 卡片在遮罩里垂直居中，高度变化时上边缘也在动；2× 位移才能让下边缘跟住光标
      const h = clampHeight(h0 + (ev.clientY - y0) * 2);
      if (h === last) return;
      last = h;
      setDragH(h);
    };
    const finish = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      gripEl.classList.remove('active');
      document.body.classList.remove('col-resize');
      if (last != null) saveHeight(last); // 松手只写一次
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const gripKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    const base = dragH ?? resolved.height ?? cardRef.current?.getBoundingClientRect().height ?? MIN_STUDY_H;
    const step = (e.key === 'ArrowUp' ? 16 : -16) * (e.shiftKey ? 3 : 1);
    const h = clampHeight(base + step);
    if (h === Math.round(base)) return;
    setDragH(h);
    pendingH.current = h;
  };

  const gripKeyUp = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const h = pendingH.current;
    pendingH.current = null;
    if (h != null) saveHeight(h);
  };

  const writeState = (c: CardItem, st: CardState | null): void => {
    const id = c.id;
    qc.setQueryData(['items', deckId], (old: Item[] | undefined) => old?.map((i) => (i.id === id ? { ...i, state: st } : i)));
  };

  const advance = (): void => {
    setMore(0);
    setPos((p) => (p.idx + 1 >= p.queue.length ? { ...p, done: true } : { ...p, idx: p.idx + 1 }));
  };

  const go = (step: number): void => {
    setPos((p) => {
      const n = p.idx + step;
      return n < 0 || n >= p.queue.length ? p : { ...p, idx: n, done: false };
    });
  };

  /** 从队列里拿掉当前项：后面还有就显示后面那张，否则进结束页。 */
  const dropCurrent = (): void => {
    setMore(0);
    setPos((p) => {
      const queue = p.queue.filter((_, i) => i !== p.idx);
      return p.idx >= queue.length ? { ...p, queue, done: true } : { ...p, queue };
    });
  };

  const grade = (c: CardItem, rating: Rating): void => {
    const rep = entry && entry.cardId === c.id ? entry : undefined;
    const practice = !!rep?.rep && settings.requeueNoReschedule;
    void api.study
      .review({ cardId: c.id, rating, durationMs: Date.now() - cardStart.current, practice })
      .then((r) => writeState(c, r.state))
      .catch((e: unknown) => toast(errText(e)));
    results.current[rating] += 1;
    if (rating === 1 && !viewer) {
      // 本轮稍后再练一次：插在当前位置后面几张之后
      setPos((p) => {
        const cur = p.queue[p.idx];
        if (!cur) return p;
        const queue = [...p.queue];
        queue.splice(Math.min(queue.length, p.idx + 4), 0, { cardId: cur.cardId, rep: true, flipped: cur.flipped });
        return { ...p, queue };
      });
      toast('已加入本轮稍后再练一次');
    }
    advance();
  };

  const manualDue = (c: CardItem, due: number, text: string): void => {
    void api.study
      .manual({ cardId: c.id, action: 'due', due })
      .then((r) => {
        writeState(c, r.state);
        toast('下次复习：' + text);
        advance();
      })
      .catch((e: unknown) => toast(errText(e)));
  };

  const manual = (c: CardItem, action: 'master' | 'forget', msg: string): void => {
    void api.study
      .manual({ cardId: c.id, action })
      .then((r) => {
        writeState(c, r.state);
        toast(msg);
        advance();
      })
      .catch((e: unknown) => toast(errText(e)));
  };

  const revealNext = (): void => {
    setView((v) => {
      for (let i = 0; i < clozeTotal.current; i++) {
        if (!v.revealed.has(i)) {
          const revealed = new Set(v.revealed);
          revealed.add(i);
          return { ...v, revealed };
        }
      }
      return v;
    });
  };

  const toggleAllCloze = (): void => {
    setView((v) => {
      const all = Array.from({ length: clozeTotal.current }, (_, i) => i);
      const anyHidden = all.some((i) => !v.revealed.has(i));
      return { ...v, revealed: new Set(anyHidden ? all : []) };
    });
  };

  const toggleCloze = (i: number): void => {
    setView((v) => {
      const revealed = new Set(v.revealed);
      if (revealed.has(i)) revealed.delete(i);
      else revealed.add(i);
      return { ...v, revealed };
    });
  };

  const speak = (c: CardItem, answered: boolean, qSide: string): void => {
    if (speakActive.current) {
      stopSpeak(); // 朗读中再按 R / 再点 🔈 = 停止
      return;
    }
    if (!canSpeak()) {
      toast('浏览器不支持朗读');
      return;
    }
    const text = ttsText(speakTextFor(c, answered, qSide), settings);
    if (!text) {
      toast('没有可朗读的内容');
      return;
    }
    readAloud(c, text);
  };

  const stopSpeak = (): void => {
    speakActive.current = false;
    speakSeq.current += 1; // 作废在途的 onend
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  };

  /** 开始一条语音；onend 里按开始时的模式走下一步，序号对不上说明已经被新的朗读/停止取代。 */
  const readAloud = (c: CardItem, text: string): void => {
    const seq = ++speakSeq.current;
    const mode = settings.ttsMode;
    speakLoopText.current = text;
    speakActive.current = true;
    setSpeaking(true);
    window.speechSynthesis?.cancel(); // 每次开始新语音前先清掉队列
    const u = utter(text, settings);
    u.onend = () => {
      if (seq !== speakSeq.current) return;
      if (mode === 'loop') readAloud(c, speakLoopText.current); // 反复读这张直到停止或换卡
      else if (mode === 'continuous') {
        const p = posRef.current;
        if (p.idx + 1 < p.queue.length) go(1); // 换到新卡后由卡片切换的 effect 接着读
        else stopSpeak();
      } else stopSpeak();
    };
    window.speechSynthesis?.speak(u);
  };

  /** 当前卡的朗读文本：按范围取“整张卡”或界面上已显示的部分，挖空按揭示状态处理。 */
  const speakTextFor = (c: CardItem, answered: boolean, qSide: string): string => {
    if (settings.ttsScope === 'card') {
      if (c.cardType === 'qa') return `${c.front}。${c.back}`;
      return c.back ? `${c.front}。${c.back}` : c.front;
    }
    if (c.cardType === 'qa') return answered ? `${qSide}。${aSrc}` : qSide;
    const shown = hideClozes(c.front, view.revealed);
    // 主题卡显示了内容才读背面；笔记卡的背面在学习弹窗里没有显示状态，不读
    if (c.cardType === 'topic' && view.topic) return `${shown}。${c.back}`;
    return shown;
  };

  /** 连续模式换到新卡：立刻读它；没有卡可读就停。 */
  const continueSpeak = (): void => {
    if (!card || done) {
      stopSpeak();
      return;
    }
    const text = ttsText(speakTextFor(card, view.ans, qSrc), settings);
    if (text) readAloud(card, text);
    else stopSpeak();
  };

  const ops = (c: CardItem): StudyOps => ({
    deckId,
    card: c,
    deck: deck ?? null,
    settings,
    writeState: (st) => writeState(c, st),
    advance,
    dropCurrent,
    setColor: (color) => {
      void api.items
        .update(c.id, { color })
        .then((item) => {
          qc.setQueryData(['items', deckId], (old: Item[] | undefined) => old?.map((i) => (i.id === item.id ? item : i)));
        })
        .catch((e: unknown) => toast(errText(e)));
    },
    setCfg: (patch) => {
      void api.decks
        .update(deckId, { studyCfg: { ...(deck?.studyCfg ?? {}), ...patch } })
        .then((d) => qc.setQueryData(['deck', deckId], d))
        .catch((e: unknown) => toast(errText(e)));
    },
    clearHeight: resetHeight,
    due: (due, text) => manualDue(c, due, text),
    mark: (action, msg) => manual(c, action, msg),
    speaking,
    toggleSpeak: () => speak(c, view.ans, qSrc),
  });

  const onKey = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (done) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        close();
      }
      return;
    }
    if (!card) return;
    const k = e.key;
    if (k === '1' || k === '2' || k === '3' || (k === '4' && settings.easyButton)) {
      if (canGrade) grade(card, Number(k) as Rating);
      else toast(card.cardType === 'qa' ? '先按空格显示答案' : '先显示内容');
    } else if (k === ' ') {
      e.preventDefault();
      if (card.cardType === 'qa') setView((v) => ({ ...v, ans: !v.ans }));
      else if (card.cardType === 'topic') setView((v) => ({ ...v, topic: !v.topic }));
      else revealNext();
    } else if (k === 'v' || k === 'V') {
      if (e.shiftKey) toggleAllCloze();
      else revealNext();
    } else if (k === 'h' || k === 'H') {
      if (card.hint) setView((v) => ({ ...v, hint: true, hideHint: false }));
    } else if (k === 'ArrowLeft') go(-1);
    else if (k === 'ArrowRight') go(1);
    else if (k === 'e' || k === 'E') openEditor({ deckId, cardId: card.id });
    else if (k === 'r' || k === 'R') speak(card, view.ans, qSrc);
  };

  const mins = Math.max(1, Math.round((Date.now() - startAt.current) / 60000));
  const r = results.current;
  const graded = r[1] + r[2] + r[3] + r[4];

  // 自定义高度；size-full 是“占满视口”，忽略它。宽度还是由 size-* 决定。
  const customH = resolved.size === 'full' ? null : dragH ?? resolved.height;
  const cardStyle: CSSProperties = done ? { background: 'var(--panel)' } : { backgroundColor: 'var(--panel)' };
  if (customH != null) {
    cardStyle.height = `${customH}px`;
    // 窗口变矮时兜底，和拖动时的上限用同一个留白
    cardStyle.maxHeight = `calc(100vh - ${STUDY_VP_GAP}px)`;
  }
  const canGrip = !done && !!card && resolved.size !== 'full';

  return (
    <Modal raw onClose={close} onKeyDown={onKey}>
      <button className="study-close" onClick={close} title="关闭（Esc）">×</button>
      <div className="study-wrap">
        <button className="study-arrow" onClick={() => go(-1)} title="上一张（←）">‹</button>
        <div
          ref={cardRef}
          className={done || !card ? 'study' : `study col-${card.color || 'default'} size-${resolved.size} fs-${resolved.fontSize}`}
          style={cardStyle}
        >
          {done || !card ? (
            <div className="study-done">
              <div className="big">🎉</div>
              <h2>学习完成</h2>
              <div className="sum">{viewer ? '已浏览到最后一张' : '本次学习已完成，当前待学卡片已清空'}</div>
              <div className="bars">
                <span>共 <b>{graded}</b> 次评分</span>
                <span>用时 <b>{mins}</b> 分钟</span>
              </div>
              <div className="bars">
                <span style={{ color: 'var(--red)' }}>忘记了 {r[1]}</span>
                <span style={{ color: 'var(--orange)' }}>模糊 {r[2]}</span>
                <span style={{ color: 'var(--green)' }}>记住了 {r[3]}</span>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                {more > 0 && !viewer ? (
                  <button
                    className="btn"
                    onClick={() => {
                      void api.study
                        .session(deckId, content)
                        .then((res) => {
                          if (!res.queue.length) {
                            toast(emptyText(content, res.label));
                            return;
                          }
                          startAt.current = Date.now();
                          results.current = { 1: 0, 2: 0, 3: 0, 4: 0 };
                          setMore(0);
                          setPos({ queue: res.queue, idx: 0, done: false });
                          setLabel(res.label);
                          setSessCards(res.cards);
                        })
                        .catch((e: unknown) => toast(errText(e)));
                    }}
                  >
                    {`再学一组（${more}）`}
                  </button>
                ) : null}
                <button className="btn primary" onClick={close}>完成</button>
              </div>
            </div>
          ) : (
            <>
              <div className="study-head">
                <span style={{ width: 100 }} />
                <span className="title">
                  {label}（{pos.idx + 1}/{pos.queue.length}）· {CARD_TYPE_NAMES[card.cardType]}
                </span>
                <span style={{ minWidth: 120, display: 'flex', justifyContent: 'flex-end' }}>
                  {card.source ? (
                    <button
                      className="icon-btn source-jump-btn"
                      onClick={() => openCardSource(card.source!)}
                      title={sourceTooltip(card.source)}
                      aria-label={sourceTooltip(card.source)}
                    >
                      <ExternalSourceIcon />
                    </button>
                  ) : null}
                  <button className="icon-btn" onClick={() => copyCardLink(card.id)} title="复制卡片定位链接">⌖</button>
                  <button className="icon-btn" onClick={() => openEditor({ deckId, cardId: card.id })} title="编辑（E）">✎</button>
                  <button
                    className="icon-btn"
                    onClick={(e) => openMenu(e.currentTarget, studyMenu(ops(card), allDecks ?? []), { alignRight: true })}
                    title="更多"
                  >
                    ⋮
                  </button>
                </span>
              </div>
              <StateLine card={card} cfg={cfg} now={Date.now()} />
              <div
                className="study-content"
                ref={contentRef}
                onClick={(e) => {
                  const el = e.target as HTMLElement;
                  const cz = el.closest<HTMLElement>('.cloze');
                  if (cz) toggleCloze(Number(cz.dataset.ci ?? 0));
                  else if (resolved.clickBlankRevealNext && !el.closest('a, button, pre')) revealNext();
                }}
              >
                {card.cardType === 'topic' ? (
                  <>
                    {/* 主题卡是标题 + 纯文本，不按 Markdown 渲染，原样保留换行 */}
                    <div className="topic-title">{card.front}</div>
                    {view.topic ? (
                      <div style={{ marginTop: 24, whiteSpace: 'pre-wrap' }}>{card.back}</div>
                    ) : (
                      <div className="show-ans">
                        <button className="btn" onClick={() => setView((v) => ({ ...v, topic: true }))}>显示内容（空格）</button>
                      </div>
                    )}
                  </>
                ) : card.cardType === 'qa' ? (
                  <>
                    <WidgetRichText className="q-part md" markdown={qSrc} />
                    {card.hint && !flip ? (
                      <div className="hint-box">
                        {view.hint && !view.hideHint ? (
                          <WidgetRichText className="hint-shown md" markdown={card.hint} />
                        ) : (
                          <button className="hint-btn" onClick={() => setView((v) => ({ ...v, hint: true, hideHint: false }))}>
                            💡 点击显示提示（H）
                          </button>
                        )}
                      </div>
                    ) : null}
                    {view.ans ? (
                      <>
                        <hr className="ans-sep" />
                        <WidgetRichText className="md" markdown={aSrc} />
                      </>
                    ) : (
                      <div className="show-ans">
                        <button className="btn primary" onClick={() => setView((v) => ({ ...v, ans: true }))}>显示答案（空格）</button>
                      </div>
                    )}
                  </>
                ) : (
                  <WidgetRichText className="md" markdown={card.front} />
                )}
              </div>
              <div className="study-foot">
                <div className="study-sub">
                  <span className="toggles">
                    {card.cardType === 'qa' && view.ans ? (
                      <>
                        {card.hint && !flip ? (
                          <button
                            onClick={() => setView((v) => (v.hint && !v.hideHint ? { ...v, hideHint: true } : { ...v, hint: true, hideHint: false }))}
                          >
                            {view.hint && !view.hideHint ? '隐藏提示' : '显示提示'}
                          </button>
                        ) : null}
                        <button onClick={() => setView((v) => ({ ...v, ans: false }))}>隐藏内容</button>
                      </>
                    ) : null}
                  </span>
                  <span
                    className="cloze-counter"
                    ref={counterRef}
                    onClick={revealNext}
                    title="点挖空可直接显示；这里或按 V 显示下一个，⇧V 全部显示 / 隐藏"
                  />
                </div>
                <div className="grade-row">
                  {[1, 2, 3, 4]
                    .filter((n) => n < 4 || settings.easyButton)
                    .map((n) => (
                      <button
                        key={n}
                        className={`grade g${n}`}
                        disabled={!canGrade}
                        title={`快捷键 ${n}`}
                        onClick={() => grade(card, n as Rating)}
                      >
                        <b>{GRADE_NAMES[n]}</b>
                        <small>{preview ? preview[n] : '本轮练习'}</small>
                      </button>
                    ))}
                  <button
                    className="grade more"
                    title="自定义复习时间 / 完成学习 / 彻底忘记"
                    onClick={(e) => openMenu(e.currentTarget, customTimeMenu(ops(card)), { alignRight: true })}
                  >
                    ⋯
                  </button>
                </div>
              </div>
            </>
          )}
          {canGrip ? (
            <div
              className="study-grip"
              role="separator"
              aria-orientation="horizontal"
              aria-label="拖动调整卡片高度，双击恢复默认"
              aria-valuemin={MIN_STUDY_H}
              aria-valuemax={Math.max(MIN_STUDY_H, window.innerHeight - STUDY_VP_GAP)}
              {...(customH != null ? { 'aria-valuenow': Math.round(customH) } : {})}
              tabIndex={0}
              onPointerDown={gripDown}
              onDoubleClick={resetHeight}
              onKeyDown={gripKeyDown}
              onKeyUp={gripKeyUp}
            >
              <i />
            </div>
          ) : null}
        </div>
        <button className="study-arrow" onClick={() => go(1)} title="下一张（→）">›</button>
      </div>
    </Modal>
  );
}

/** 状态行：新卡片，或 到期情况 / 已复习次数 / 上次复习时间。 */
function StateLine(props: { card: CardItem; cfg: SchedCfg; now: number }): JSX.Element {
  const st = props.card.state;
  if (!st || st.state === 0) {
    return (
      <div className="study-state">
        <span>
          <b style={{ color: 'var(--accent)' }}>新卡片</b>第一次学习
        </span>
      </div>
    );
  }
  const cutoff = dueCutoff(props.cfg, props.now);
  const overdue = !st.mastered && st.due != null && st.due < cutoff;
  return (
    <div className="study-state">
      <span className={overdue ? 'due' : ''}>
        {st.mastered ? <b>已掌握</b> : overdue ? (
          <>
            <b>{st.due != null && st.due < props.now - HOUR ? relTime(props.now - st.due) + '前' : '现在'}</b>
            需复习
          </>
        ) : (
          <>
            <b>{st.due != null ? relTime(st.due - props.now) + '后' : '—'}</b>
            下次复习
          </>
        )}
      </span>
      <span>
        <b>{st.reps} 次</b>已复习
      </span>
      <span>
        <b>{fmtMDHM(st.lastReview)}</b>上次复习
      </span>
    </div>
  );
}
