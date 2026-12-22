import { subtitleIssue, translator } from './localization.js';
import { modelSetupMessage, projectModels } from '../src-electron/ai-slots.js';
import React, { useEffect, useState } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import type { Batch } from '../src-electron/batches.js';
import { errorText } from '../src-electron/project-types.js';

export function SubtitleIssue({ message, t }: { message: string; t: ReturnType<typeof translator> }) {
  const model = Object.values(projectModels).find(({ task }) => message === modelSetupMessage(task));
  if (!model) return <p className="vl-error" role="alert">{subtitleIssue(message, t)}</p>;
  return <div className="vl-error" role="alert">
    <p>{model.slotId === 'annotate'
      ? t('Your transcript is saved. For local analysis, enable a model for the source language in Nimi Home → AI Capabilities → Language analysis. Then resume, or import a timed source SRT instead.', '转写已保存。使用本机自动分句时，请在 Nimi Home 的「AI 能力 → 语言分析」中启用与原文语种匹配的模型，再继续处理。也可以导入已有的原文 SRT。')
      : t('Choose a model for this step, then resume.', '选择这一步所需的模型后再继续。')}</p>
    {React.createElement('nimi-model-pill', { 'slot-id': model.slotId })}
  </div>;
}

export function WorkflowStatus({ workflowId, locale, read, control, onRunning, audioOnly = false, connected = true, disabled = false }: {
  audioOnly?: boolean; connected?: boolean; disabled?: boolean; workflowId?: string; locale: string; read: (id: string) => Promise<Batch>; control: (id: string, action: 'resume' | 'pause' | 'stop') => Promise<Batch>;
  onRunning: (running: boolean) => void;
}) {
  const t = translator(locale);
  const [flow, setFlow] = useState<Batch>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { onRunning(flow?.state === 'running'); }, [flow?.state, workflowId]);
  useEffect(() => {
    setFlow(undefined); setError('');
  }, [workflowId]);
  useEffect(() => {
    if (!workflowId || !connected) return;
    let active = true;
    const update = () => {
      void read(workflowId).then(value => {
        if (active) { setFlow(value); setError(''); }
      }).catch(error => {
        if (active && !(error instanceof DOMException && error.name === 'AbortError')) setError(errorText(error));
      });
    };
    update(); const timer = setInterval(update, 1800);
    return () => { active = false; clearInterval(timer); };
  }, [workflowId, connected]);
  if (!workflowId) return null;
  const item = flow?.items[0];
  const message = error || item?.error;
  const steps: Record<string, string> = { transcribe: t('Recognize speech', '识别语音'), nlp: t('Split sentences', '分句'), translate: t('Translate and align subtitles', '翻译并对齐字幕'),
    'subtitle-video': t('Burn subtitles', '烧录字幕'), separate: t('Separate vocals and background', '分离人声与背景'), dub: t('Generate and merge dubbing', '生成配音并合成') };
  const states: Record<string, string> = { ready: t('Ready', '待开始'), running: t('Running', '进行中'), paused: t('Paused', '已暂停'), canceled: t('Stopped', '已停止'),
    interrupted: t('Interrupted; resume explicitly', '已中断，请明确恢复'), completed: t('Completed', '完成'), 'completed-with-errors': t('Needs attention', '需要处理错误') };
  const order = flow?.purpose === 'dubbing' ? ['separate', 'dub'] : [
    ...(item?.sourceSubtitleId ? [] : [...(item?.vocalEnhancement ? ['separate'] : []), 'transcribe', 'nlp']), 'translate', ...(item?.burnSubtitles && !audioOnly ? ['subtitle-video'] : [])];
  const finished = flow?.state === 'completed', current = Math.max(0, order.indexOf(item?.step || 'transcribe'));
  const act = (action: 'resume' | 'pause' | 'stop') => { setBusy(true); setError(''); void control(workflowId, action).then(setFlow).catch(error => setError(errorText(error))).finally(() => setBusy(false)); };
  return <section className="vl-section"><h3>{flow?.purpose === 'dubbing' ? t('Dubbing progress', '配音进度') : t('Subtitle progress', '字幕进度')}</h3>
    <p role="status">{states[flow?.state || 'ready']} · {finished ? order.length : current + 1}/{order.length} · {steps[item?.step || 'transcribe']}</p>
    <progress aria-label={t('Processing steps', '处理步骤')} value={finished ? order.length : current} max={order.length} style={{ width: '100%' }} />
    {message && <SubtitleIssue message={message} t={t} />}
    {item?.noSpeech && <p>{t('No speech was detected.', '未识别到语音。')}</p>}
    <div className="vl-row"><Button disabled={disabled || !connected || busy || !flow || flow.state === 'running' || flow.state === 'completed'} onClick={() => act('resume')}>{t('Resume with saved settings', '按原设置继续')}</Button>
      <Button tone="secondary" disabled={disabled || !connected || busy || flow?.state !== 'running'} onClick={() => act('pause')}>{t('Pause and retain progress', '暂停并保留进度')}</Button>
      <Button tone="secondary" disabled={disabled || !connected || busy || flow?.state === 'completed'} onClick={() => act('stop')}>{t('Stop', '停止')}</Button></div>
  </section>;
}
