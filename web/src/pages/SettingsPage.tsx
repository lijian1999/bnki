// 系统设置页：照原型 settingsHTML，数据来自 GET/PUT /api/settings，改动即时保存。
import { useEffect, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  chainPreview,
  resolveStudyCfg,
  schedCfgFor,
  type FontSize,
  type PlanMode,
  type Settings,
  type Theme,
} from '@bnki/shared';
import { api } from '../api';
import { useBackups, useSaveSettings, useSettings } from '../queries';
import { Modal, DialogHead } from '../ui/Modal';
import { confirmDialog } from '../ui/dialogs';
import { toast } from '../ui/toast';
import { fmtMDHM } from '../format';
import { TtsPrefsRows } from '../dialogs/TtsPrefsDialog';
import { Row, Seg } from '../ui/settingRows';
import '../styles/pages.css';

function errText(e: unknown): string {
  return typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' && e.message ? e.message : '操作失败';
}


/** 分段选择；值用字符串比较，数字型也能对上。 */

function Switch(props: { on: boolean; onToggle: () => void }): JSX.Element {
  return <button className={'switch' + (props.on ? ' on' : '')} onClick={props.onToggle} />;
}

/** 数字输入：失焦或回车时保存，最小 1。 */
function NumInput(props: { value: number; onCommit: (v: number) => void }): JSX.Element {
  const [txt, setTxt] = useState(String(props.value));
  useEffect(() => {
    setTxt(String(props.value));
  }, [props.value]);
  const commit = (): void => props.onCommit(Math.max(1, parseInt(txt, 10) || 1));
  return (
    <input
      type="number"
      className="num-input"
      value={txt}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** 文本输入：失焦或回车时保存；提交后记住已提交值，避免回车又失焦时重复提交。 */
function TextInput(props: {
  value: string;
  placeholder?: string;
  type?: 'text' | 'password';
  onCommit: (v: string) => void;
}): JSX.Element {
  const [txt, setTxt] = useState(props.value);
  const committed = useRef(props.value);
  useEffect(() => {
    setTxt(props.value);
    committed.current = props.value;
  }, [props.value]);
  const commit = (): void => {
    if (txt === committed.current) return;
    committed.current = txt;
    props.onCommit(txt);
  };
  return (
    <input
      type={props.type ?? 'text'}
      className="text-input"
      value={txt}
      placeholder={props.placeholder}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

function backupSize(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

/** 从备份恢复：列表 + 二次确认，确认后整库覆盖并刷新所有数据。 */
function RestoreDialog(props: { onClose: () => void }): JSX.Element {
  const qc = useQueryClient();
  const { data: backups = [], isFetching } = useBackups();
  const [busy, setBusy] = useState(false);

  const pick = async (name: string): Promise<void> => {
    const ok = await confirmDialog('从备份恢复', `当前数据会先自动备份一次，然后用「${name}」覆盖。`, '恢复', true);
    if (!ok || busy) return;
    setBusy(true);
    try {
      await api.backups.restore(name);
      props.onClose();
      void qc.invalidateQueries();
      toast('已恢复');
    } catch (e) {
      setBusy(false);
      toast(errText(e));
    }
  };

  return (
    <Modal light onClose={props.onClose}>
      <DialogHead title="从备份恢复" onClose={props.onClose} />
      <div className="dialog-body">
        {backups.length ? (
          backups.map((b) => (
            <div className="backup-row" key={b.name}>
              <div className="l">
                <b>{b.name}</b>
                <span>
                  {fmtMDHM(b.createdAt)} · {backupSize(b.size)}
                </span>
              </div>
              <button className="btn sm" disabled={busy} onClick={() => void pick(b.name)}>
                恢复
              </button>
            </div>
          ))
        ) : (
          <div className="hint-text">{isFetching ? '' : '还没有备份'}</div>
        )}
      </div>
    </Modal>
  );
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const saveSettings = useSaveSettings();
  const [ret, setRet] = useState<number | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [llmResult, setLlmResult] = useState<string | null>(null);

  if (!settings) return <div className="page settings-wrap" />;
  const live = ret === null ? settings : { ...settings, retention: ret };
  const preview = chainPreview(schedCfgFor(live, resolveStudyCfg(null, live)), Date.now()).join(' → ');

  const save = (patch: Partial<Settings>): void => void saveSettings(patch).catch(() => {});
  const backupNow = async (): Promise<void> => {
    try {
      const r = await api.backups.create();
      toast(`已备份：${r.name}`);
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      toast(errText(e));
    }
  };
  const testLlm = async (): Promise<void> => {
    if (testing) return;
    setTesting(true);
    try {
      const r = await api.settings.testLlm();
      if (r.ok) {
        const text = `连接成功（${r.latencyMs} ms）`;
        setLlmResult(text);
        toast(text);
      } else {
        const text = `连接失败：${r.error || '未知错误'}`;
        setLlmResult(text);
        toast(text);
      }
    } catch (e) {
      const text = `连接失败：${errText(e)}`;
      setLlmResult(text);
      toast(errText(e));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="page settings-wrap">
      <div className="page-head">
        <h1 className="page-title">系统设置</h1>
      </div>

      <div className="set-group">
        <h3>学习偏好</h3>
        <Row title="默认复习模式" desc="新卡片集默认使用；每个卡片集可以在学习设置里单独改">
          <Seg
            value={settings.defaultMode}
            options={[['daily', '按天'], ['flexible', '灵活']]}
            onPick={(v: PlanMode) => save({ defaultMode: v })}
          />
        </Row>
        <Row title="每日新学上限">
          <NumInput value={settings.newPerDay} onCommit={(v) => save({ newPerDay: v })} />
        </Row>
        <Row title="每日复习上限">
          <NumInput value={settings.reviewPerDay} onCommit={(v) => save({ reviewPerDay: v })} />
        </Row>
        <Row title="点击卡片空白处，显示下一个挖空">
          <Switch on={settings.clickBlankRevealNext} onToggle={() => save({ clickBlankRevealNext: !settings.clickBlankRevealNext })} />
        </Row>
        <Row title="卡片文字大小" desc="学习时卡片的默认字号">
          <Seg
            value={settings.fontSize}
            options={[['small', '小'], ['default', '默认'], ['large', '大'], ['xlarge', '特大']]}
            onPick={(v: FontSize) => save({ fontSize: v })}
          />
        </Row>
      </div>

      <div className="set-group">
        <h3>记忆算法（FSRS）</h3>
        <Row
          title={
            <>
              目标记忆保持率　<span style={{ color: 'var(--accent)' }}>{Math.round((ret ?? settings.retention) * 100)}%</span>
            </>
          }
          desc="复习时预计能想起来的概率。越高复习越频繁；0.90 是 Anki 推荐值"
        >
          <input
            className="range-input"
            type="range"
            min="0.80"
            max="0.97"
            step="0.01"
            value={ret ?? settings.retention}
            onChange={(e) => setRet(Number(e.target.value))}
            onPointerUp={() => {
              if (ret !== null) {
                save({ retention: ret });
                setRet(null);
              }
            }}
            onBlur={() => {
              if (ret !== null) {
                save({ retention: ret });
                setRet(null);
              }
            }}
          />
        </Row>
        <div className="set-row" style={{ borderTop: 0, paddingTop: 0 }}>
          <span className="hint-text">
            新卡一直点“记住了”时的间隔：<b style={{ color: 'var(--text)' }}>{preview}</b>
          </span>
        </div>
        <Row title="最大间隔" desc="天">
          <NumInput value={settings.maxIvl} onCommit={(v) => save({ maxIvl: v })} />
        </Row>
        <Row title="灵活模式的短间隔" desc="只在灵活模式下生效">
          <Seg value={settings.steps} options={[[1, '1分钟'], [5, '5分钟'], [10, '10分钟'], [30, '30分钟']]} onPick={(v) => save({ steps: v })} />
        </Row>
        <Row title="新的一天开始于" desc="凌晨学到很晚也算前一天">
          <Seg value={settings.dayHour} options={[[0, '0:00'], [2, '2:00'], [4, '4:00'], [6, '6:00']]} onPick={(v) => save({ dayHour: v })} />
        </Row>
        <Row title="间隔随机抖动" desc="避免同一天到期的卡片扎堆">
          <Switch on={settings.fuzz} onToggle={() => save({ fuzz: !settings.fuzz })} />
        </Row>
        <Row title="显示第 4 个评分键“很简单”" desc="对应 FSRS 的 Easy，间隔更长">
          <Switch on={settings.easyButton} onToggle={() => save({ easyButton: !settings.easyButton })} />
        </Row>
        <Row title="“本轮再练”不改变记忆状态" desc="忘记后本轮再出现时，评分只算练习，不重复惩罚">
          <Switch on={settings.requeueNoReschedule} onToggle={() => save({ requeueNoReschedule: !settings.requeueNoReschedule })} />
        </Row>
      </div>

      <div className="set-group">
        <h3>朗读偏好</h3>
        <TtsPrefsRows />
      </div>

      <div className="set-group">
        <h3>本地模型（智能切分）</h3>
        <Row
          title="启用本地模型智能切分"
          desc="导入 ChatGPT 对话时，用本地 OpenAI 兼容模型判定问答归属与评价切分点；未启用或连不上时自动使用规则切分"
        >
          <Switch on={settings.llmEnabled} onToggle={() => save({ llmEnabled: !settings.llmEnabled })} />
        </Row>
        <Row title="接口地址（Base URL）">
          <TextInput
            value={settings.llmBaseUrl}
            placeholder="http://127.0.0.1:12345/v1"
            onCommit={(v) => save({ llmBaseUrl: v.trim() })}
          />
        </Row>
        <Row title="模型名称（Model）">
          <TextInput
            value={settings.llmModel}
            placeholder="如 DeepSeek / Qwen 模型 ID"
            onCommit={(v) => save({ llmModel: v.trim() })}
          />
        </Row>
        <Row title="API Key（可选）">
          <TextInput
            type="password"
            value={settings.llmApiKey}
            placeholder="本地模型通常可留空"
            onCommit={(v) => save({ llmApiKey: v })}
          />
        </Row>
        <Row title="连接测试" desc={llmResult ?? '仅发送一条极简测试消息，不会修改任何卡片'}>
          <button className="btn sm" disabled={testing} onClick={() => void testLlm()}>
            测试连接
          </button>
        </Row>
      </div>

      <div className="set-group">
        <h3>通用</h3>
        <Row title="连续新建卡片" desc="点“完成”后保存并继续新建下一张">
          <Switch on={settings.continuousNew} onToggle={() => save({ continuousNew: !settings.continuousNew })} />
        </Row>
        <Row title="外观">
          <Seg
            value={settings.theme}
            options={[['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']]}
            onPick={(v: Theme) => save({ theme: v })}
          />
        </Row>
      </div>

      <div className="set-group">
        <h3>数据</h3>
        <Row title="数据目录" desc="数据库和图片都存在这里">
          <code className="dir-code">{settings.dataDir}</code>
        </Row>
        <Row title="自动备份" desc="每天第一次启动时备份，保留最近 14 份">
          <button className="btn sm" onClick={() => void backupNow()}>
            立即备份
          </button>
        </Row>
        <Row title="从备份恢复">
          <button className="btn sm" onClick={() => setRestoreOpen(true)}>
            选择备份…
          </button>
        </Row>
      </div>

      {restoreOpen && <RestoreDialog onClose={() => setRestoreOpen(false)} />}
    </div>
  );
}
