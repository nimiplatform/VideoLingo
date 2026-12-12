import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SubtitleIssue } from '../src-component/workflow-status.tsx';
import { modelSetupMessage } from '../src-electron/ai-slots.ts';
import { voiceSelection } from '../src-component/voice-selection.ts';
import assert from 'node:assert/strict';
import { Projects } from '../src-electron/projects.ts';
import { processingSettings, translationInput, DEFAULT_BUSINESS_SETTINGS, SUBTITLE_LENGTH_DEFAULTS, pythonBusinessSettings, translationSettings } from '../src-electron/business-settings.ts';
import type { VideoLingoProject } from '../src-electron/project-types.ts';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function fixture() {
  const prefix = `projects/${id}/`;
  const records = new Map<string, unknown>();
  const project: VideoLingoProject = { id, title: 'Lifecycle fixture', createdAt: '', updatedAt: '', state: 'transcribed', languageHint: 'en',
    source: { assetPath: prefix + 'input/source.mp4', name: 'source.mp4', mediaType: 'video/mp4', sizeBytes: 4, sha256: 'fixture' },
    chunks: [{ assetPath: prefix + 'chunks/0.wav', offsetSeconds: 0, durationSeconds: 1, resultPath: prefix + 'chunks/0.transcription.json' }],
    currentChunk: 1, transcript: 'Retained original text', wordCount: 3, outputPaths: [prefix + 'results/words.csv'],
    dubbing: { state: 'completed', key: 'old', input: { voiceKind: 'preset', voiceId: 'chosen', burnSubtitles: true }, jobs: {}, voices: {}, audio: {}, files: {} } };
  records.set(prefix + 'project.json', structuredClone(project)); records.set(prefix + 'chunks/0.transcription.json', { text: 'Original' });
  const assets = new Map([prefix + 'input/source.mp4', prefix + 'chunks/0.wav', prefix + 'results/words.csv', prefix + 'dubbing/run/speech.wav',
    prefix + 'voice-reference/reference.wav', `projects/${other}/input/other.mp4`].map(path => [path, Buffer.from(path)]));
  let failRemoval = false, modelCalls = 0;
  const slots: string[] = [];
  const app = new Projects({ storage: {
    readJson: async (path: string) => ({ value: structuredClone(records.get(path)) }),
    writeJson: async (path: string, value: unknown) => { records.set(path, structuredClone(value)); },
    removeJson: async (path: string) => ({ removed: records.delete(path) }),
    assets: {
      list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => { const all = [...assets].filter(([path]) => path.startsWith(prefix)); const offset = Number(cursor || 0);
        return { assets: all.slice(offset, offset + 2).map(([relativePath, data]) => ({ relativePath, sizeBytes: data.length })), nextCursor: offset + 2 < all.length ? String(offset + 2) : '' }; },
      remove: async (path: string) => { if (failRemoval) { failRemoval = false; throw new Error('Storage interrupted'); } return { removed: assets.delete(path) }; },
      stat: async (path: string) => ({ sizeBytes: assets.get(path)!.length }),
    },
  } as never, aiConfig: { get: async ({ slotId }: { slotId: string }) => { slots.push(slotId); return { effectiveSelections: [] }; } } as never, ai: { text: {}, scenarioJobs: { get: async () => { modelCalls++; throw new Error('Unexpected model access'); } } } as never }, process.cwd());
  return { app, assets, records, project, prefix, slots, failNextRemoval: () => { failRemoval = true; }, modelCalls: () => modelCalls };
}

test('archiving keeps readable files and blocks mutation until explicitly restored', async () => {
  const f = fixture(), before = [...f.assets];
  assert.ok((await f.app.archive(id, true)).archivedAt);
  assert.ok((await f.app.exportInfo(id, f.project.source!.assetPath)).sizeBytes);
  await assert.rejects(f.app.updateSettings(id, { ...DEFAULT_BUSINESS_SETTINGS }), /Restore the archived/);
  assert.deepEqual([...f.assets], before);
  assert.equal((await f.app.archive(id, false)).archivedAt, undefined);
  assert.equal(f.modelCalls(), 0);
});

test('voice preferences can be saved for future single and batch work without changing completed media', async () => {
  const f = fixture(), before = structuredClone(f.project), assets = [...f.assets];
  const saved = await f.app.updateDubbingSettings(id, { voiceKind: 'preset', voiceId: 'chosen-voice', burnSubtitles: false });
  assert.deepEqual(saved.dubbingSettings, { voiceKind: 'preset', voiceId: 'chosen-voice', burnSubtitles: false });
  assert.deepEqual(saved.dubbing, before.dubbing);
  assert.deepEqual(saved.source, before.source);
  assert.deepEqual([...f.assets], assets);
  assert.equal(f.modelCalls(), 0);
});

test('deleting dubbing keeps the source, subtitles and supplied reference', async () => {
  const f = fixture(), result = await f.app.clear(id, 'dubbing');
  assert.equal(result.dubbing, undefined); assert.equal(result.transcript, f.project.transcript);
  assert.ok(f.assets.has(f.project.source!.assetPath)); assert.ok(f.assets.has(f.prefix + 'voice-reference/reference.wav'));
  assert.ok(![...f.assets.keys()].some(path => path.startsWith(f.prefix + 'dubbing/')));
  assert.equal(f.modelCalls(), 0);
});

test('interrupted media cleanup is retryable and cannot remove another project', async () => {
  const f = fixture(); f.failNextRemoval();
  await assert.rejects(f.app.clear(id, 'media'), /Storage interrupted/);
  assert.equal((await f.app.get(id)).cleanupPending, 'media');
  await assert.rejects(f.app.updateSettings(id, { ...DEFAULT_BUSINESS_SETTINGS }), /pending media cleanup/);
  const result = await f.app.clear(id, 'media');
  assert.equal(result.state, 'empty'); assert.equal(result.cleanupPending, undefined);
  assert.equal(result.source, undefined); assert.equal(result.chunks.length, 0);
  assert.ok(![...f.assets.keys()].some(path => path.startsWith(f.prefix)));
  assert.ok(f.assets.has(`projects/${other}/input/other.mp4`));
  assert.ok(!f.records.has(f.prefix + 'chunks/0.transcription.json'));
  assert.equal(f.modelCalls(), 0);
});

test('business settings are saved without deleting existing results or invoking AI', async () => {
  const f = fixture();
  const saved = await f.app.updateSettings(id, { ...DEFAULT_BUSINESS_SETTINGS, maxSplitLength: 40, subtitleMaxLength: 120, minSubtitleDuration: .5 });
  assert.equal(saved.settings?.maxSplitLength, 40); assert.equal(saved.transcript, f.project.transcript);
  assert.deepEqual(saved.outputPaths, f.project.outputPaths);
  await assert.rejects(f.app.updateSettings(id, { ...DEFAULT_BUSINESS_SETTINGS, rawSampleRate: 17000 }), /supported MP3/);
  await assert.rejects(f.app.updateSettings(id, { ...DEFAULT_BUSINESS_SETTINGS, customTermsAssetPath: `projects/${other}/terms/file.xlsx` }), /this project/);
  assert.equal(f.modelCalls(), 0);
});

test('a failed workflow opens the model for its own step and preserves the reason for other errors', () => {
  const render = (message: string) => renderToStaticMarkup(createElement(SubtitleIssue, {
    message, t: (text: string) => text,
  }));
  for (const [task, slot] of [
    ['sentence splitting', 'annotate'], ['subtitle translation', 'translate'],
    ['transcription', 'transcribe'], ['vocal separation', 'separate'],
    ['narration', 'speech'], ['voice creation', 'voice'],
  ] as const) {
    assert.ok(render(modelSetupMessage(task)).includes(`<nimi-model-pill slot-id="${slot}">`));
  }
  assert.match(render('Unable to read the video'), /Unable to read the video/);
  assert.doesNotMatch(render('Unable to read the video'), /nimi-model-pill/);
});

test('an unavailable preview stops at the selected slot and leaves the project untouched', async () => {
  const f = fixture();
  await assert.rejects(f.app.preview(id, { kind: 'translation', text: 'One', targetLanguage: 'French' }), /subtitle translation/);
  await assert.rejects(f.app.preview(id, { kind: 'voice', text: 'One' }), /narration/);
  assert.deepEqual(f.slots, ['translate', 'speech']);
  assert.equal(f.modelCalls(), 0);
  assert.deepEqual(f.records.get(f.prefix + 'project.json'), f.project);
});

test('restoring subtitle lengths keeps the requested style and sends the current settings to the worker', async () => {
  const f = fixture();
  const old = { ...DEFAULT_BUSINESS_SETTINGS, maxSplitLength: 25, subtitleMaxLength: 75, subtitleTargetMultiplier: 1.2, translationStyle: 'Short sentences' };
  await f.app.updateSettings(id, old);
  const saved = await f.app.updateSettings(id, { ...old, ...SUBTITLE_LENGTH_DEFAULTS });
  const settings = (await f.app.get(id)).settings!;
  assert.deepEqual(settings, saved.settings);
  const worker = pythonBusinessSettings(settings);
  assert.equal(worker.max_split_length, 20);
  assert.deepEqual(worker.subtitle, { max_length: 80, target_multiplier: 1 });
  assert.equal(worker.translation_style, 'Short sentences');
  assert.notDeepEqual(translationSettings(settings), translationSettings(DEFAULT_BUSINESS_SETTINGS));
  assert.deepEqual(translationSettings({ ...settings, translationStyle: '  ' }), translationSettings(DEFAULT_BUSINESS_SETTINGS));
  assert.equal(f.modelCalls(), 0);
});

test('preset changes pause affected dubbing entries only, without erasing the saved voice', () => {
  const preset = { voiceKind: 'preset' as const, voiceId: 'original', burnSubtitles: true };
  assert.equal(voiceSelection(preset, {}), 'loading');
  assert.equal(voiceSelection(preset, { error: 'not connected' }), 'error');
  assert.equal(voiceSelection(preset, { voices: [] }), 'unavailable');
  const updated = { voices: [{ id: 'replacement', label: 'New choice' }] };
  const batch = [preset, { ...preset, voiceKind: 'asset' as const }, { ...preset, voiceKind: 'reference' as const, referenceMode: 'first' as const }];
  assert.deepEqual(batch.map(item => voiceSelection(item, updated)), ['unavailable', 'ready', 'ready']);
  assert.equal(preset.voiceId, 'original');
  assert.equal(voiceSelection({ ...preset, voiceId: 'replacement' }, updated), 'ready');
});

test('the processing form and task use the same dirty project settings after a PC refresh', async () => {
  const f = fixture();
  const drafts = { [id]: { ...DEFAULT_BUSINESS_SETTINGS, targetLanguage: 'Japanese', translationStyle: 'Brief' } };
  const pc = { ...f.project, settings: { ...DEFAULT_BUSINESS_SETTINGS, targetLanguage: 'French' } };
  const edited = processingSettings(pc, drafts);
  assert.equal(edited.targetLanguage, 'Japanese');
  assert.equal(processingSettings({ ...pc, id: other }, drafts).targetLanguage, 'French');
  const saved = await f.app.updateSettings(id, edited);
  assert.equal(translationInput(saved.settings!).targetLanguage, 'Japanese');
  assert.equal(saved.settings?.translationStyle, 'Brief');
  assert.equal(processingSettings(pc, {}).targetLanguage, 'French');
});
