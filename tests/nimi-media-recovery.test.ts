import test from 'node:test';
import assert from 'node:assert/strict';
import { createNimiError } from '@nimiplatform/sdk/types';
import { workerEnvironment } from '../src-electron/media-worker.ts';
import { Projects } from '../src-electron/projects.ts';
import type { VideoLingoProject } from '../src-electron/project-types.ts';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function fixture(kind: 'transcribe' | 'separate', reason: string, channels = 2, supportsLanguageSelection?: boolean) {
  const capabilityContract = kind === 'transcribe' ? 'audio.transcribe' : 'audio.separate';
  const expectedSlotId = kind === 'transcribe' ? 'transcribe' : 'separate';
  const resource = { oneofKind: 'local', local: { loadoutRef: 'selection' } };
  const intent = { capabilityContract, route: { oneofKind: 'local', local: {} } };
  const selectionKey = JSON.stringify({ intent, resource });
  let project: VideoLingoProject = { id, title: 'Recovery fixture', createdAt: '', updatedAt: '', state: 'interrupted', languageHint: 'en',
    source: { name: 'source.wav', assetPath: `projects/${id}/input/source.wav`, mediaType: 'audio/wav', sizeBytes: 1, sha256: 'fixture' },
    chunks: [{ assetPath: 'chunk0', offsetSeconds: 0, durationSeconds: 1, resultPath: 'completed0' }, { assetPath: 'chunk1', offsetSeconds: 1, durationSeconds: 1 }],
    currentChunk: 1, outputPaths: [], selectionKey,
    ...(kind === 'transcribe' ? { runtimeJobId: 'expired' } : { transcript: 'Already transcribed', separation: { state: 'interrupted' as const, selectionKey,
      currentChunk: 1, runtimeJobId: 'expired', pairs: [{ jobId: 'done', vocalsArtifactId: 'v', backgroundArtifactId: 'b', vocalsPath: 'v0', backgroundPath: 'b0', sampleRateHz: 16000, channels: 1 }] } }) };
  if (project.separation) project.separation.chunks = project.chunks.map(({ resultPath: _result, ...chunk }) => chunk);
  let gets = 0, submissions = 0, uploads = 0;
  const requestedLanguages: string[] = [];
  const app = new Projects({ storage: {
    readJson: async (file: string) => {
      if (file === 'completed0') throw new Error('Saved words are missing');
      return { value: structuredClone(project) };
    },
    writeJson: async (_: string, value: VideoLingoProject) => { project = structuredClone(value); },
    assets: { read: async () => ({ body: (async function* () { yield new Uint8Array([1]); })() }) },
  } as never, aiConfig: { get: async (query?: { slotId?: string }) => {
    assert.equal(query?.slotId, expectedSlotId);
    const capabilityProfile = supportsLanguageSelection === undefined ? undefined : {
      detail: { oneofKind: 'speech', speech: { supportsLanguageSelection, supportsTimestamps: true } },
    };
    return { config: { capabilities: [intent] }, effectiveSelections: [{ capabilityContract, state: 'ready', resource, capabilityProfile }] };
  } } as never,
    ai: { text: {} as never, artifacts: {
      uploadStream: async ({ body, mimeType, signal }: { body: Uint8Array; mimeType: string; signal: AbortSignal }) => {
        uploads++;
        assert.equal(kind, 'transcribe');
        assert.equal(mimeType, 'audio/wav');
        assert.equal(signal.aborted, false);
        assert.deepEqual(body, Buffer.from([1]));
        return { artifactId: 'owned-transcribe-input', mimeType, sizeBytes: 1 };
      },
      upload: async (input: unknown) => {
        uploads++;
        assert.deepEqual(input, uploads === 1
          ? { mimeType: 'audio/wav', source: { kind: 'app-asset', relativePath: 'chunk1' }, audioPreparation: { profile: 'canonical-pcm-v1' } }
          : { mimeType: 'audio/wav', source: { kind: 'artifact', artifactId: 'owned-separation-input' },
              audioPreparation: { profile: 'canonical-pcm-v1', targetSampleRateHz: 44100, channelMode: 'MONO_TO_STEREO' } });
        return { artifactId: uploads === 1 ? 'owned-separation-input' : 'stereo-input', mimeType: 'audio/wav', sizeBytes: 1,
          audioInfo: { sampleRateHz: 44100, channels: uploads === 1 ? channels : 2, frameCount: 44100, durationMs: 1000 } };
      },
    } as never, scenarioJobs: {
      get: async () => { gets++; throw createNimiError({ message: reason, reasonCode: reason, retryable: false }); },
      submit: async (spec: unknown, submitOptions?: unknown) => {
        assert.deepEqual(submitOptions, { selection: { slotId: expectedSlotId } });
        if (kind === 'separate') {
          assert.deepEqual(spec, {
            type: 'audio-separate',
            mimeType: 'audio/wav',
            inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: channels === 1 ? 'stereo-input' : 'owned-separation-input' } }],
          });
        } else {
          const { language, ...request } = spec as { language: string };
          requestedLanguages.push(language);
          assert.deepEqual(request, {
            type: 'speech-transcribe',
            mimeType: 'audio/wav',
            timestamps: true,
            prompt: '',
            responseFormat: '',
            inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-transcribe-input' } }],
          });
        }
        submissions++; throw createNimiError({ message: 'Submission deliberately refused', reasonCode: 'APP_AUTHORIZATION_DENIED', retryable: false });
      },
    } as never } }, process.cwd());
  return { app, requestedLanguages, read: () => project, counts: () => ({ gets, submissions }), uploads: () => uploads };
}

test('separation normalizes raw audio before an explicit mono-to-stereo conversion', async () => {
  const f = fixture('separate', 'NOT_FOUND', 1);
  await f.app.separate(id);
  await f.app.settled(id);
  assert.equal(f.uploads(), 2);
  assert.equal(f.counts().submissions, 1);
});

for (const kind of ['transcribe', 'separate'] as const) {
  for (const reason of ['NOT_FOUND', 'AI_MEDIA_JOB_NOT_FOUND', 'ai-media-job-not-found']) test(`${kind} expires only its missing Job and preserves completed blocks: ${reason}`, async () => {
    const f = fixture(kind, reason);
    await (kind === 'transcribe' ? f.app.start(id, 'en') : f.app.separate(id));
    await f.app.settled(id);
    assert.deepEqual(f.counts(), { gets: 1, submissions: 1 });
    assert.deepEqual(f.read().invalidatedJobIds, ['expired']);
    assert.equal(f.read().chunks[0]!.resultPath, 'completed0');
    if (kind === 'separate') assert.equal(f.read().separation!.pairs[0]!.jobId, 'done');
    assert.match(kind === 'transcribe' ? f.read().error! : f.read().separation!.error!, /Submission deliberately refused/);
  });
  for (const reason of ['SESSION_INVALID', 'APP_AUTHORIZATION_DENIED', 'AI_MODEL_NOT_FOUND']) test(`${kind} preserves the Job on ${reason}`, async () => {
    const f = fixture(kind, reason);
    await assert.rejects(kind === 'transcribe' ? f.app.start(id, 'en') : f.app.separate(id));
    assert.deepEqual(f.counts(), { gets: 1, submissions: 0 });
    assert.equal(kind === 'transcribe' ? f.read().runtimeJobId : f.read().separation!.runtimeJobId, 'expired');
  });
  test(`${kind} allows an inactive missing reference to be stopped without inference`, async () => {
    const f = fixture(kind, 'AI_MEDIA_JOB_NOT_FOUND');
    await f.app.control(id, 'cancel');
    assert.equal(kind === 'transcribe' ? f.read().runtimeJobId : f.read().separation!.runtimeJobId, undefined);
    assert.equal(f.read().chunks[0]!.resultPath, 'completed0');
    assert.deepEqual(f.counts(), { gets: 1, submissions: 0 });
  });
}

for (const [supportsLanguageSelection, expected] of [[true, 'en'], [false, '']] as const) {
  test(`transcription keeps the project language when model language selection is ${supportsLanguageSelection ? 'supported' : 'unavailable'}`, async () => {
    const f = fixture('transcribe', 'NOT_FOUND', 2, supportsLanguageSelection);
    const project = f.read();
    delete project.runtimeJobId;
    project.state = 'ready';
    project.languageHint = '';
    await f.app.start(id, 'en');
    await f.app.settled(id);
    assert.deepEqual(f.counts(), { gets: 0, submissions: 1 });
    assert.deepEqual(f.requestedLanguages, [expected]);
    assert.equal(f.read().languageHint, 'en');
    assert.match(f.read().error!, /Submission deliberately refused/);
  });
}

test('choosing a missing language reads saved words without uploading the audio again', async () => {
  const f = fixture('transcribe', 'NOT_FOUND');
  const project = f.read();
  project.state = 'failed';
  project.languageHint = '';
  delete project.runtimeJobId;
  project.chunks[1]!.resultPath = 'completed1';
  project.transcriptionSource = { rawBitrate: '128k', rawSampleRate: 32000 };
  await f.app.start(id, 'en');
  await f.app.settled(id);
  assert.equal(f.uploads(), 0);
  assert.equal(f.counts().submissions, 0);
  assert.equal(f.read().languageHint, 'en');
  assert.match(f.read().error!, /Saved words are missing/);
});

test('a new language request discards incomplete automatic recognition', async () => {
  const f = fixture('transcribe', 'NOT_FOUND');
  const project = f.read();
  project.state = 'failed';
  project.languageHint = '';
  delete project.runtimeJobId;
  await f.app.start(id, 'en');
  await f.app.settled(id);
  assert.equal(f.uploads(), 1);
  assert.equal(f.counts().submissions, 1);
  assert.deepEqual(f.requestedLanguages, ['en']);
  assert.equal(f.read().chunks[0]!.resultPath, undefined);
});

test('overlapping transcription start calls while active deduplicate without a second upload or submission', async () => {
  const f = fixture('transcribe', 'NOT_FOUND');
  const project = f.read();
  delete project.runtimeJobId;
  project.state = 'ready';
  project.chunks[1] = { assetPath: 'chunk1', offsetSeconds: 1, durationSeconds: 1 };
  let releaseUpload!: () => void;
  const uploadBlocked = new Promise<void>(resolve => { releaseUpload = resolve; });
  let uploadCalls = 0;
  let submitCalls = 0;
  const slowApp = new Projects({
    storage: {
      readJson: async () => ({ value: structuredClone(project) }),
      writeJson: async (_: string, value: VideoLingoProject) => { Object.assign(project, structuredClone(value)); },
      assets: { read: async () => ({ body: (async function* () { yield new Uint8Array([1]); })() }) },
    } as never,
    aiConfig: {
      get: async () => ({
        config: { capabilities: [{ capabilityContract: 'audio.transcribe', route: { oneofKind: 'local', local: {} } }] },
        effectiveSelections: [{ capabilityContract: 'audio.transcribe', state: 'ready', resource: { oneofKind: 'local', local: { loadoutRef: 'selection' } } }],
      }),
    } as never,
    ai: {
      text: {} as never,
      artifacts: {
        uploadStream: async () => {
          uploadCalls += 1;
          await uploadBlocked;
          throw createNimiError({ message: 'Stopped after dedup check', reasonCode: 'APP_AUTHORIZATION_DENIED', retryable: false });
        },
      } as never,
      scenarioJobs: {
        submit: async () => { submitCalls += 1; throw new Error('Should not reach submit'); },
      } as never,
    },
  }, process.cwd());

  const firstCall = await slowApp.start(id, 'en');
  const secondCall = await slowApp.start(id, 'en');
  assert.equal(secondCall.runId, firstCall.runId);
  await assert.rejects(slowApp.separate(id), /Wait for the current project task/);
  releaseUpload();
  await slowApp.settled(id);
  assert.equal(uploadCalls, 1);
  assert.equal(submitCalls, 0);
});

test('completed preview transcoding deduplicates reconnect retries without running the worker again', async () => {
  const f = fixture('transcribe', 'NOT_FOUND');
  const project = f.read();
  project.state = 'ready';
  project.mediaPreview = { sourceHash: project.source!.sha256, state: 'completed', assetPath: `projects/${id}/media-preview/fixture.mp4`, durationSeconds: 2, sourceDurationSeconds: 2, videoCopied: true, width: 1280, height: 720 };
  const result = await f.app.prepareMediaPreview(id);
  assert.equal(result.mediaPreview?.state, 'completed');
  assert.equal(result.mediaPreview?.assetPath, `projects/${id}/media-preview/fixture.mp4`);
});

test('workerEnvironment suppresses Python bytecode writes to avoid .pyc leaks', () => {
  const env = workerEnvironment(process.cwd(), true);
  assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(env.PYTHONNOUSERSITE, '1');
  assert.equal(env.PYTHONUTF8, '1');
});
