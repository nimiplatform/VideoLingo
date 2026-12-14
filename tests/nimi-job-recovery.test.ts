import test from 'node:test';
import { mkdir, mkdtemp, symlink, writeFile, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNimiError } from '@nimiplatform/sdk/types';
import { ModelOperations } from '../src-electron/model-operations.ts';

for (const reason of ['NOT_FOUND', 'AI_MEDIA_JOB_NOT_FOUND', 'ai-media-job-not-found', 'SESSION_INVALID', 'APP_AUTHORIZATION_DENIED', 'AI_MODEL_NOT_FOUND']) {
  test(`only explicit missing Job permits a new submission: ${reason}`, async () => {
    const spec = { type: 'text-annotate', language: 'en', texts: ['Source'] };
    const key = createHash('sha256').update(JSON.stringify(spec)).digest('hex');
    const jobs = { [key]: 'expired-job' };
    let submitted = 0, invalidated = 0;
    const model = new ModelOperations({ aiConfig: {} as never, storage: {} as never, ai: { text: {} as never, artifacts: {} as never, scenarioJobs: {
      get: async () => { throw createNimiError({ message: reason, reasonCode: reason, retryable: false }); },
      submit: async (_spec: unknown, options: unknown) => { assert.deepEqual(options, { selection: { slotId: 'annotate' } }); submitted++; throw createNimiError({ message: 'New submission denied', reasonCode: 'APP_AUTHORIZATION_DENIED', retryable: false }); },
    } as never } }, { workspace: '.', assetPrefix: '', signal: new AbortController().signal, guard: () => {}, onVoice: async () => {}, onJob: async () => {},
      onMissingJob: async id => { assert.equal(id, 'expired-job'); invalidated++; } });
    await assert.rejects(model.annotationHandler(jobs, async () => {}).annotate!({ language: spec.language, texts: spec.texts }));
    const missing = ['NOT_FOUND', 'AI_MEDIA_JOB_NOT_FOUND', 'ai-media-job-not-found'].includes(reason);
    assert.equal(submitted, missing ? 1 : 0);
    assert.equal(invalidated, submitted);
    assert.equal(jobs[key], missing ? undefined : 'expired-job');
  });
}

test('only new preset synthesis consults speech options before submitting a scoped job', async () => {
  const calls: unknown[] = [];
  const create = () => new ModelOperations({
    storage: {} as never,
    aiConfig: { listOptions: async (query: unknown) => {
      calls.push(query);
      return { kind: 'preset-voices', options: [{ voiceId: 'current' }] };
    } } as never,
    ai: { artifacts: {} as never, text: {} as never, scenarioJobs: {
      submit: async (_spec: unknown, options: unknown) => { calls.push(options); throw new Error('Reached submit'); },
    } as never },
  }, { workspace: '.', assetPrefix: '', signal: new AbortController().signal, guard: () => {}, onVoice: async () => {}, onJob: async () => {} });
  const speech = (voiceKind: string, voiceId: string) => create().handlers([], true).speech!({
    voiceKind, voiceId, text: 'A line', outputPath: 'unused.wav',
  });
  await assert.rejects(speech('preset', 'old'), /unavailable/);
  assert.deepEqual(calls, [{ kind: 'preset-voices', slotId: 'speech' }]);
  calls.length = 0;
  await assert.rejects(speech('preset', 'current'), /Reached submit/);
  assert.deepEqual(calls, [{ kind: 'preset-voices', slotId: 'speech' }, { selection: { slotId: 'speech' } }]);
  calls.length = 0;
  await assert.rejects(speech('asset', 'retained'), /Reached submit/);
  assert.deepEqual(calls, [{ selection: { slotId: 'speech' } }]);
});

test('a supplied reference addresses voice creation separately from speech', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'videolingo-voice-'));
  const actual = path.join(root, 'workspace');
  const workspace = path.join(root, 'alias');
  await mkdir(actual);
  await symlink(actual, workspace, 'junction');
  const referencePath = path.join(workspace, 'reference.wav');
  const outside = path.join(root, 'outside.wav');
  await writeFile(referencePath, Buffer.from('RIFF'));
  await writeFile(outside, Buffer.from('RIFF'));
  t.after(async () => {
    await unlink(referencePath);
    await unlink(outside);
    await unlink(workspace);
    await rmdir(actual);
    await rmdir(root);
  });
  const calls: unknown[] = [];
  const create = () => new ModelOperations({
    storage: {} as never, aiConfig: {} as never,
    ai: { artifacts: { uploadStream: async () => ({ artifactId: 'ref' }) } as never, text: {} as never, scenarioJobs: {
      submit: async (spec: { type: string }, options: unknown) => {
        calls.push([spec.type, options]);
        if (spec.type !== 'voice-create') throw new Error('Reached speech');
        return { job: { status: 'completed', jobId: 'voice-job' } };
      },
      get: async () => ({ job: { status: 'completed' }, asset: { status: 'active', voiceAssetId: 'asset' }, voiceReference: { voiceAssetId: 'asset' } }),
    } as never },
  }, { workspace, assetPrefix: '', signal: new AbortController().signal, guard: () => {}, onVoice: async () => {}, onJob: async () => {} });
  const synthesize = (referencePath: string) => create().handlers([], true).speech!({
    text: 'Test', referencePath, outputPath: path.join(workspace, 'out.wav'),
  });
  await assert.rejects(synthesize(outside), /Voice reference escaped/);
  await assert.rejects(synthesize(referencePath), /Reached speech/);
  assert.deepEqual(calls, [
    ['voice-create', { selection: { slotId: 'voice' } }],
    ['speech-synthesize', { selection: { slotId: 'speech' } }],
  ]);
});
