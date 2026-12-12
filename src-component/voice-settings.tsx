import { WorkspaceFileInput } from './workspace-files.js';
import React, { useEffect, useState } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import type { VideoLingoPlatform } from './platform.js';
import { errorText, type DubbingInput, type VideoLingoProject } from '../src-electron/project-types.js';
import { voiceSelection, type PresetList } from './voice-selection.js';
import { translator } from './localization.js';

export function usePresetVoices(platform: VideoLingoPlatform, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [list, setList] = useState<PresetList>({});
  const reload = () => { setList({}); setRevision(current => current + 1); };
  useEffect(() => {
    if (!enabled) { setList({}); return; }
    const onChange = (event: Event) => {
      if ((event as CustomEvent<{ slotId: string }>).detail.slotId === 'speech') reload();
    };
    document.addEventListener('nimi:slot-change', onChange);
    return () => document.removeEventListener('nimi:slot-change', onChange);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setList({});
    void platform.listVoices('preset').then(voices => {
      if (active) setList({ voices });
    }).catch(error => { if (active) setList({ error: errorText(error) }); });
    return () => { active = false; };
  }, [platform, enabled, revision]);
  return { ...list, reload };
}

export function VoiceSettings({ project, value, change, platform, presets, locale, disabled, onBusy, inputScope = 'project' }: {
  project: VideoLingoProject; value: DubbingInput; change: (value: DubbingInput) => void; platform: VideoLingoPlatform;
  presets: ReturnType<typeof usePresetVoices>; inputScope?: string; locale: string; disabled: boolean; onBusy?: (busy: boolean) => void;
}) {
  const t = translator(locale), patch = (fields: Partial<DubbingInput>) => change({ ...value, ...fields });
  const [assets, setAssets] = useState<{ id: string; label: string }[]>([]);
  const [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [referenceUrl, setReferenceUrl] = useState('');
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);
  const voices = value.voiceKind === 'preset' ? presets.voices ?? [] : assets;
  const selection = voiceSelection(value, presets);
  useEffect(() => {
    let active = true;
    setAssets([]); setError('');
    if (value.voiceKind === 'asset') {
      void platform.listVoices('asset').then(result => { if (active) setAssets(result); })
        .catch(error => { if (active) setError(errorText(error)); });
    }
    return () => { active = false; };
  }, [value.voiceKind, refresh, platform]);
  useEffect(() => {
    let active = true, revoke: (() => Promise<void>) | undefined; setReferenceUrl('');
    if (value.voiceKind === 'reference' && value.referenceMode === 'provided' && value.referenceAssetPath) {
      void platform.openMedia(value.referenceAssetPath).then(handle => {
        revoke = handle.revoke; if (active) setReferenceUrl(handle.url); else void handle.revoke();
      }).catch(error => { if (active) setError(errorText(error)); });
    }
    return () => { active = false; void revoke?.(); };
  }, [value.voiceKind, value.referenceMode, value.referenceAssetPath]);
  return <div className="vl-voice-settings">
    <div className="vl-row"><label>{t('Voice mode', '声音模式')} <select aria-label="voice-mode" value={value.voiceKind} disabled={disabled || busy}
      onChange={event => patch({ voiceKind: event.target.value as DubbingInput['voiceKind'], voiceId: '', referenceMode: value.referenceMode || 'first' })}>
      <option value="preset">{t('Preset voice', '预置声音')}</option><option value="asset">{t('Saved voice', '已有音色')}</option>
      <option value="reference">{t('Create from reference', '从参考音频创建')}</option></select></label>
      {value.voiceKind !== 'reference' && <><select aria-label="dubbing-voice" aria-invalid={selection === 'unavailable'} value={value.voiceId || ''} disabled={disabled || busy || selection === 'loading'} onChange={event => patch({ voiceId: event.target.value })}>
        <option value="">{t('Choose a voice', '选择音色')}</option>
        {value.voiceId && !voices.some(voice => voice.id === value.voiceId) && <option disabled value={value.voiceId}>{value.voiceId}</option>}
        {voices.map(voice => <option key={voice.id} value={voice.id}>{voice.label}</option>)}</select>
        <Button tone="secondary" disabled={busy || disabled || selection === 'loading'} onClick={() => value.voiceKind === 'preset' ? presets.reload() : setRefresh(x => x + 1)}>{t('Refresh voices', '刷新音色')}</Button></>}
    </div>
    {selection === 'loading' && <p role="status">{t('Checking preset voices…', '正在检查预置音色…')}</p>}
    {selection === 'error' && <p role="alert" className="vl-error">{t('Unable to check voices. Refresh to try again.', '无法核对音色，请刷新重试。')} {presets.error}</p>}
    {selection === 'unavailable' && <p role="alert" className="vl-error">{t('This model does not offer the selected voice. Choose another preset or voice mode.', '当前模型不提供所选音色，请重新选择音色或切换声音模式。')}</p>}
    {value.voiceKind === 'reference' && <>
      <div className="vl-row"><label>{t('Reference mode', '参考方式')} <select aria-label="dubbing-reference-mode" value={value.referenceMode || 'first'} disabled={disabled || busy}
        onChange={event => patch({ referenceMode: event.target.value as DubbingInput['referenceMode'] })}>
        <option value="first">{t('First source segment for all lines', '首段人声用于全部台词')}</option><option value="per-segment">{t('Each matching source segment', '逐段匹配人声')}</option>
        <option value="provided">{t('Uploaded reference audio', '上传的参考音频')}</option></select></label>
      </div>
      {value.referenceMode === 'provided' && <>
        <label>{t('Voice reference audio', '声音参考音频')} <WorkspaceFileInput inputKey={`voice-reference/${inputScope}/${project.id}`} pickerLabel={t('Choose voice reference', '选择参考音频')} accept=".wav,.mp3" aria-label="voice-reference-file" disabled={disabled || busy} onFiles={files => {
          const file = files[0]; if (!file) return; setBusy(true); setError('');
          void (async () => {
            const extension = file.name.split('.').pop()?.toLowerCase();
            if (!file.size || file.size > 20 * 1024 ** 2 || !['wav', 'mp3'].includes(extension || '')) throw new Error('Choose a WAV or MP3 reference up to 20 MiB');
            const relativePath = `projects/${project.id}/voice-reference/${crypto.randomUUID()}.${extension}`;
            await platform.storage.assets.write({ relativePath, body: file, size: file.size, mediaType: extension === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
            patch({ referenceAssetPath: relativePath });
          })().catch(error => setError(errorText(error))).finally(() => setBusy(false));
        }} /></label>
        {referenceUrl && <audio controls src={referenceUrl} aria-label="voice-reference-playback" />}
        <label>{t('Reference transcript', '参考音频原文')} <textarea aria-label="voice-reference-transcript" value={value.referenceText || ''} rows={2} disabled={disabled || busy}
          onChange={event => patch({ referenceText: event.target.value })} placeholder={t('Exact spoken reference text', '参考音频中实际说出的文字')} /></label>
      </>}
    </>}
    <details><summary>{t('Dubbing output settings', '配音输出设置')}</summary>
      <label>{t('Speech language (optional)', '配音语言（可选）')} <input value={value.language || ''} disabled={disabled || busy} maxLength={80}
        onChange={event => patch({ language: event.target.value })} placeholder={t('Use the model default', '使用模型默认行为')} /></label>
      <label><input type="checkbox" checked={value.burnSubtitles && !project.source?.mediaType.startsWith('audio/')} disabled={disabled || busy || project.source?.mediaType.startsWith('audio/')}
        onChange={event => patch({ burnSubtitles: event.target.checked })} />{t('Burn translated subtitles into video', '烧录译文字幕')}</label>
    </details>
    {busy && <p role="status">{t('Uploading reference…', '正在上传参考音频…')}</p>}{error && <p role="alert" className="vl-error">{error}</p>}
  </div>;
}
