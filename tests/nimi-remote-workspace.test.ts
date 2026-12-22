import test from 'node:test';
import type { NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import {
  workspaceAccess,
  remoteLocale,
  subscribeRemoteShellSession,
  type RemoteShellEventSource,
} from '../src-web/workspace-access.ts';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import {
  createVideoLingoTunnelServer,
  MAX_SOURCE_BYTES,
  uploadLimit,
} from '../src-electron/tunnel-server.ts';
import { exportTunnelMedia } from '../src-web/tunnel-platform.ts';

const PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UPLOAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function fixture() {
  const files = new Map<string, Buffer>();
  const project = {
    id: PROJECT,
    source: { assetPath: `projects/${PROJECT}/input/original.mp4` },
    outputPaths: [] as string[],
    downloadInput: { cookiesAssetPath: `projects/${PROJECT}/download-cookies/${UPLOAD}.txt` },
  };
  let saved: unknown;
  const downloadCalls: Array<{ id: string; input: unknown; options: unknown }> = [];
  const stat = (relativePath: string) => {
    const bytes = files.get(relativePath);
    if (!bytes) throw new Error('Missing asset');
    return {
      relativePath,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      mediaType: 'application/octet-stream',
    };
  };
  const services = {
    ai: {
      voiceAssets: { list: async () => ({ assets: [] }) },
    },
    aiConfig: {
      get: async () => ({ revision: 7 }),
      listOptions: async () => ({ kind: 'preset-voices', options: [] }),
    },
    storage: {
      assets: {
        write: async (input: { relativePath: string; body: AsyncIterable<Uint8Array> }) => {
          if (files.has(input.relativePath)) throw new Error('Asset exists');
          const chunks: Buffer[] = [];
          for await (const bytes of input.body) chunks.push(Buffer.from(bytes));
          files.set(input.relativePath, Buffer.concat(chunks));
          return stat(input.relativePath);
        },
        remove: async (relativePath: string) => {
          files.delete(relativePath);
          return { removed: true };
        },
        read: async ({ relativePath, offset, length }: { relativePath: string; offset: number; length: number }) => ({
          asset: stat(relativePath),
          range: { offset, length, totalSize: files.get(relativePath)!.length },
          body: (async function* () {
            yield files.get(relativePath)!.subarray(offset, offset + length);
          })(),
        }),
      },
    },
  };
  const projects = {
    get: async () => project,
    list: async () => [project],
    exportInfo: async (_id: string, relativePath: string) => stat(relativePath),
    saveSubtitles: async (_id: string, value: unknown) => {
      saved = value;
      return { saved: true };
    },
    downloadUrl: async (projectId: string, input: unknown, options: unknown) => {
      downloadCalls.push({ id: projectId, input, options });
      return project;
    },
  };
  const server = await createVideoLingoTunnelServer({
    services: services as never,
    projects: projects as never,
    batches: {} as never,
  });
  return { server, project, files, saved: () => saved, downloadCalls, close: () => server.close() };
}

function rawRequest(
  baseUrl: string,
  pathAndQuery: string,
  options: { method?: string; headers?: Record<string, string>; body?: Buffer | string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const target = new URL(pathAndQuery, baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test('retains the exact four-GiB input boundary and rejects oversized declared uploads without buffering', async () => {
  const f = await fixture();
  try {
    const path = `projects/${PROJECT}/input/${UPLOAD}.mp4`;
    assert.equal(uploadLimit(path), MAX_SOURCE_BYTES);

    const oversized = await rawRequest(f.server.baseUrl, `/api/videolingo/assets?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: {
        'content-type': 'video/mp4',
        'content-length': String(MAX_SOURCE_BYTES + 1),
      },
    });
    assert.equal(oversized.status, 413);
    assert.equal(f.files.size, 0);
    assert.equal(f.project.source.assetPath, `projects/${PROJECT}/input/original.mp4`);
  } finally {
    await f.close();
  }
});

test('streams input bytes, enforces browser header / route allowlist, and keeps a bound original source', async () => {
  const f = await fixture();
  try {
    const forbiddenHeader = await rawRequest(f.server.baseUrl, '/api/videolingo/health', {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(forbiddenHeader.status, 403);

    const forbiddenRoute = await rawRequest(f.server.baseUrl, '/api/internal/secret');
    assert.equal(forbiddenRoute.status, 403);

    const path = `projects/${PROJECT}/input/${UPLOAD}.mp4`;
    const body = Buffer.alloc(200_000, 27);
    const uploaded = await rawRequest(f.server.baseUrl, `/api/videolingo/assets?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4', 'content-length': String(body.length) },
      body,
    });
    assert.equal(uploaded.status, 200);
    assert.deepEqual(f.files.get(path), body);

    f.project.source.assetPath = path;
    const removedBound = await rawRequest(f.server.baseUrl, `/api/videolingo/assets?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    });
    assert.equal(removedBound.status, 409);
    assert.match(removedBound.body.toString('utf8'), /already owns/);
    assert.deepEqual(f.files.get(path), body);
  } finally {
    await f.close();
  }
});

test('accepts a large four-SRT edit over tunnel commands without truncating to 256 KiB', async () => {
  const f = await fixture();
  try {
    const original = {
      projectId: PROJECT,
      input: {
        translationKey: 'original-translation',
        revision: 'original-revision',
        display: { source: '字幕\n'.repeat(50_000), translation: 'translation\n'.repeat(30_000) },
        dubbing: { source: 'spoken\n'.repeat(30_000), translation: 'spoken translation\n'.repeat(20_000) },
      },
    };
    const body = Buffer.from(JSON.stringify(original), 'utf8');
    assert.ok(body.length > 256 * 1024);

    const response = await rawRequest(f.server.baseUrl, '/api/videolingo/commands/project.save-subtitles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(f.saved(), original.input);
  } finally {
    await f.close();
  }
});

test('exposes only visible project media with Range streaming, never cookie contents', async () => {
  const f = await fixture();
  try {
    const secret = f.project.downloadInput.cookiesAssetPath;
    f.files.set(secret, Buffer.from('private website cookies'));
    const denied = await rawRequest(f.server.baseUrl, '/api/videolingo/media/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: PROJECT, relativePath: secret }),
    });
    assert.equal(denied.status, 403);
    assert.match(denied.body.toString('utf8'), /Cookie/);

    const result = `projects/${PROJECT}/output/result.wav`;
    const body = Buffer.alloc(200_000, 9);
    f.files.set(result, body);
    f.project.outputPaths.push(result);

    const opened = await rawRequest(f.server.baseUrl, '/api/videolingo/media/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: PROJECT, relativePath: result }),
    });
    assert.equal(opened.status, 200);
    const { id } = JSON.parse(opened.body.toString('utf8')) as { id: string };

    const partial = await rawRequest(f.server.baseUrl, `/api/videolingo/media/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { range: 'bytes=131072-199999' },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers['content-range'], `bytes 131072-199999/${body.length}`);
    assert.deepEqual(partial.body, body.subarray(131_072));

    const invalidRange = await rawRequest(f.server.baseUrl, `/api/videolingo/media/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { range: `bytes=${body.length + 5}-` },
    });
    assert.equal(invalidRange.status, 416);

    const closed = await rawRequest(f.server.baseUrl, `/api/videolingo/media/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    assert.equal(closed.status, 200);

    const afterClose = await rawRequest(f.server.baseUrl, `/api/videolingo/media/${encodeURIComponent(id)}`);
    assert.equal(afterClose.status, 404);
  } finally {
    await f.close();
  }
});

test('downloads bounded Web subtitles via anchor while keeping showSaveFilePicker streaming and size guards for videos', async () => {
  const srtBytes = Buffer.from('1\n00:00:00,000 --> 00:00:02,000\n双语字幕\nBilingual subtitle\n', 'utf8');
  const srtSha = createHash('sha256').update(srtBytes).digest('hex');
  const closed: string[] = [];
  let clickedDownload = '';
  let pickerCalls = 0;
  let streamedBytes = 0;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  try {
    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).document = {
      createElement: () => ({
        href: '',
        download: '',
        rel: '',
        hidden: false,
        click() {
          clickedDownload = this.download;
        },
        remove() {},
      }),
      body: { appendChild() {} },
    };

    const makeFetch = (size: number, bytes: Buffer) => async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/videolingo/media/open' && method === 'POST') {
        return new Response(
          JSON.stringify({ id: 'm1', size, sha256: srtSha, mediaType: 'text/plain', name: 'src_trans.srt' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/videolingo/media/m1' && method === 'GET') {
        return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      if (url === '/api/videolingo/media/m1' && method === 'DELETE') {
        closed.push('m1');
        return new Response(JSON.stringify({ closed: true }), { status: 200 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    };

    const res = await exportTunnelMedia({
      kind: 'web',
      name: 'project.export',
      payload: { projectId: PROJECT, assetPath: `projects/${PROJECT}/output/src_trans.srt` },
      signal: new AbortController().signal,
      fetchImpl: makeFetch(srtBytes.length, srtBytes),
    });
    assert.deepEqual(res, { canceled: false, bytes: srtBytes.length });
    assert.equal(clickedDownload, 'src_trans.srt');
    assert.deepEqual(closed, ['m1']);

    await assert.rejects(
      exportTunnelMedia({
        kind: 'web',
        name: 'project.export',
        payload: { projectId: PROJECT, assetPath: `projects/${PROJECT}/output/output_sub.mp4` },
        signal: new AbortController().signal,
        fetchImpl: makeFetch(33 * 1024 * 1024, srtBytes),
      }),
      /cannot stream large exports/,
    );

    (globalThis as Record<string, unknown>).window = {
      showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
        pickerCalls++;
        assert.equal(suggestedName, 'output_sub.mp4');
        return {
          createWritable: async () => ({
            write: async (chunk: Uint8Array) => {
              streamedBytes += chunk.byteLength;
            },
            close: async () => {},
            abort: async () => {},
          }),
        };
      },
    };
    const vidRes = await exportTunnelMedia({
      kind: 'web',
      name: 'project.export',
      payload: { projectId: PROJECT, assetPath: `projects/${PROJECT}/output/output_sub.mp4` },
      signal: new AbortController().signal,
      fetchImpl: makeFetch(srtBytes.length, srtBytes),
    });
    assert.deepEqual(vidRes, { canceled: false, bytes: srtBytes.length });
    assert.equal(pickerCalls, 1);
    assert.equal(streamedBytes, srtBytes.length);
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test('rejects project.download-url over the remote tunnel (PC desktop local only)', async () => {
  const f = await fixture();
  try {
    const blocked = await rawRequest(f.server.baseUrl, '/api/videolingo/commands/project.download-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: PROJECT,
        input: { url: 'https://example.com/clip.mp4', resolution: '1080' },
      }),
    });
    assert.equal(blocked.status, 403);
    assert.equal(f.downloadCalls.length, 0);
  } finally {
    await f.close();
  }
});

test('a retained browser view survives a PC disconnect but not source revocation or account change', () => {
  const controller = new AbortController();
  const first = { viewKey: 'first', signal: new AbortController().signal };
  const snapshot = {
    identity: { status: 'signed-in', signal: controller.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
    runtime: { status: 'connected', scope: first },
    view: { viewKey: 'approved-workspace', scope: first },
    revoked: false,
  } as unknown as NimiAppSessionSnapshot;
  const admitted = workspaceAccess(snapshot, 'web')!;
  assert.equal(admitted.scope?.viewKey, 'first');
  const disconnect = { ...snapshot, runtime: { status: 'recovering' as const }, view: { viewKey: 'approved-workspace', scope: null } };
  assert.equal(workspaceAccess(disconnect, 'web')?.key, admitted.key);
  assert.equal(workspaceAccess(disconnect, 'web')?.scope, null);
  assert.equal(workspaceAccess({ ...disconnect, view: null }, 'web'), null);
  assert.equal(workspaceAccess({ ...disconnect, view: null }, 'android')?.key, 'mobile-identity');
  assert.equal(workspaceAccess({ ...snapshot, revoked: true, view: null }, 'android'), null);
  assert.notEqual(workspaceAccess({ ...snapshot, view: { viewKey: 'next', scope: null } }, 'web')?.key, admitted.key);
  controller.abort();
  assert.equal(workspaceAccess(snapshot, 'web'), null);
});

test('the remote language honors a supported URL language before the browser preference', () => {
  assert.equal(remoteLocale(new URL('https://example.test/?lang=zh-CN'), 'en'), 'zh');
  assert.equal(remoteLocale(new URL('https://example.test/?lang=en'), 'zh-CN'), 'en');
  assert.equal(remoteLocale(new URL('https://example.test/?lang=other'), 'zh-CN'), 'zh');
});

class MockRemoteShell extends EventTarget implements RemoteShellEventSource {
  snapshot: NimiAppSessionSnapshot | null;

  constructor(initial: NimiAppSessionSnapshot | null) {
    super();
    this.snapshot = initial;
  }

  get scope() {
    if (!this.snapshot) return null;
    return this.snapshot.runtime.status === 'connected'
      ? this.snapshot.runtime.scope
      : this.snapshot.view?.scope ?? null;
  }

  emitStateChange(next: NimiAppSessionSnapshot) {
    this.snapshot = next;
    this.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: next } }));
  }

  emitScopeChange(reason: string, retained = false) {
    this.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: this.scope, viewKey: this.scope?.viewKey ?? null, retained, reason },
      }),
    );
  }

  emitRevoked(reasonCode?: string) {
    this.dispatchEvent(new CustomEvent('nimi:revoked', { detail: { reasonCode } }));
  }
}

test('mobile workspace retires on manual-disconnect, signed-out, unavailable, and issues while retaining clean background suspend', () => {
  const identityController = new AbortController();
  const scopeController = new AbortController();
  const active = { viewKey: 'conn-1', signal: scopeController.signal };
  const connected = {
    identity: { status: 'signed-in', signal: identityController.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
    runtime: { status: 'connected', scope: active },
    busy: 'none',
    issue: null,
    revoked: false,
    view: { viewKey: active.viewKey, scope: active },
  } as unknown as NimiAppSessionSnapshot;

  assert.equal(workspaceAccess(connected, 'android')?.key, 'mobile-identity');
  assert.equal(workspaceAccess(connected, 'android')?.scope?.viewKey, 'conn-1');

  // (a) Mobile manual-disconnect retires workspace immediately
  const manualDisconnect = {
    ...connected,
    runtime: { status: 'disconnected' as const, reason: 'manual-disconnect' as const },
  } as unknown as NimiAppSessionSnapshot;
  assert.equal(workspaceAccess(manualDisconnect, 'android'), null);

  // Mobile explicit signed-out reason also retires workspace
  const explicitSignedOutReason = {
    ...connected,
    runtime: { status: 'disconnected' as const, reason: 'signed-out' as const },
  } as unknown as NimiAppSessionSnapshot;
  assert.equal(workspaceAccess(explicitSignedOutReason, 'android'), null);

  // (b) Mobile runtime.status === 'unavailable' and snapshot.issue !== null both retire workspace
  const unavailable = {
    ...connected,
    runtime: { status: 'unavailable' as const },
  } as unknown as NimiAppSessionSnapshot;
  assert.equal(workspaceAccess(unavailable, 'android'), null);

  const withIssue = {
    ...connected,
    runtime: { status: 'disconnected' as const },
    issue: {
      area: 'runtime' as const,
      message: 'The primary PC binding or App source changed. Connect again.',
      reasonCode: 'PRIMARY_RUNTIME_BINDING_CHANGED',
    },
  } as unknown as NimiAppSessionSnapshot;
  assert.equal(workspaceAccess(withIssue, 'android'), null);

  const connectedWithIssue = {
    ...connected,
    issue: {
      area: 'runtime' as const,
      message: 'Runtime error',
      reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE',
    },
  } as unknown as NimiAppSessionSnapshot;
  assert.equal(workspaceAccess(connectedWithIssue, 'android'), null);

  // (c) Mobile background suspend (disconnected without reason, no issue, no revoked) retains workspace
  const suspended = {
    ...connected,
    view: null,
    runtime: { status: 'disconnected' as const },
    issue: null,
    revoked: false,
  } as unknown as NimiAppSessionSnapshot;
  const retained = workspaceAccess(suspended, 'android');
  assert.ok(retained);
  assert.equal(retained.key, 'mobile-identity');
  assert.equal(retained.scope, null);

  // Connecting and recovering without issues remain admissible on mobile
  assert.equal(workspaceAccess({ ...connected, runtime: { status: 'connecting' as const } } as unknown as NimiAppSessionSnapshot, 'android')?.key, 'mobile-identity');
  assert.equal(workspaceAccess({ ...connected, runtime: { status: 'recovering' as const } } as unknown as NimiAppSessionSnapshot, 'android')?.key, 'mobile-identity');
});

test('remote shell subscription holds revocation latch across same-tick events and clears on state-change-only explicit signed-out', () => {
  const identityController = new AbortController();
  const scopeController = new AbortController();
  const active = { viewKey: 'conn-1', signal: scopeController.signal };
  const connected = {
    identity: { status: 'signed-in', signal: identityController.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
    runtime: { status: 'connected', scope: active },
    busy: 'none',
    issue: null,
    revoked: false,
    view: { viewKey: active.viewKey, scope: active },
  } as unknown as NimiAppSessionSnapshot;

  const denied = new MockRemoteShell({ ...connected, revoked: true, view: null });
  const first: Array<NimiAppSessionSnapshot | null> = [];
  const deniedSub = subscribeRemoteShellSession(denied, (snap) => first.push(snap));
  assert.deepEqual(first, [null]);
  assert.equal(deniedSub.isRevoked(), true);
  deniedSub.dispose();

  const shell = new MockRemoteShell(connected);
  const snapshots: Array<NimiAppSessionSnapshot | null> = [];
  const sub = subscribeRemoteShellSession(shell, (next) => snapshots.push(next));

  try {
    assert.equal(sub.isRevoked(), false);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android')?.key, 'mobile-identity');

    // (d) Revocation arrives with same-tick revoked: true (even with runtime.reason === 'signed-out')
    const revokedSignedOut = {
      identity: { status: 'signed-out' as const },
      runtime: { status: 'disconnected' as const, reason: 'signed-out' as const },
      busy: 'sign-out' as const,
      issue: null,
      revoked: true,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.snapshot = revokedSignedOut;
    shell.emitRevoked('RUNTIME_CLIENT_SOURCE_PAUSED');
    shell.emitScopeChange('revoked', false);
    shell.emitStateChange(revokedSignedOut);

    assert.equal(sub.isRevoked(), true);
    assert.equal(snapshots.at(-1), null);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android'), null);

    // The decision remains latched after the pending phase ends.
    const pausedIssueSnapshot = {
      identity: { status: 'signed-out' as const },
      runtime: { status: 'disconnected' as const, reason: 'signed-out' as const },
      busy: 'none' as const,
      issue: {
        area: 'runtime' as const,
        message: 'App source paused.',
        reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED',
      },
      revoked: true,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.emitStateChange(pausedIssueSnapshot);
    assert.equal(sub.isRevoked(), true);
    assert.equal(snapshots.at(-1), null);

    // Non-explicit signed-out (missing runtime.reason === 'signed-out') keeps revocation latch
    const unexpectedSignedOut = {
      identity: { status: 'signed-out' as const },
      runtime: { status: 'disconnected' as const },
      busy: 'none' as const,
      issue: null,
      revoked: false,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.emitStateChange(unexpectedSignedOut);
    assert.equal(sub.isRevoked(), true);
    assert.equal(snapshots.at(-1), null);

    // nimi:state-change-only explicit signed-out clears revoked = false cleanly
    const cleanSignedOut = {
      identity: { status: 'signed-out' as const },
      runtime: { status: 'disconnected' as const, reason: 'signed-out' as const },
      busy: 'none' as const,
      issue: null,
      revoked: false,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.emitStateChange(cleanSignedOut);

    assert.equal(sub.isRevoked(), false);
    assert.equal(snapshots.at(-1), cleanSignedOut);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android'), null);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'web'), null);
  } finally {
    sub.dispose();
  }
});

test('remote shell subscription retires immediately on manual-disconnect and converges cleanly on state-change-only explicit signed-out', () => {
  const identityController = new AbortController();
  const scopeController = new AbortController();
  const active = { viewKey: 'conn-1', signal: scopeController.signal };
  const connected = {
    identity: { status: 'signed-in', signal: identityController.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
    runtime: { status: 'connected', scope: active },
    busy: 'none',
    issue: null,
    revoked: false,
    view: { viewKey: active.viewKey, scope: active },
  } as unknown as NimiAppSessionSnapshot;

  const shell = new MockRemoteShell(connected);
  const snapshots: Array<NimiAppSessionSnapshot | null> = [];
  const sub = subscribeRemoteShellSession(shell, (next) => snapshots.push(next));

  try {
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android')?.key, 'mobile-identity');

    // (e) manual-disconnect fires scope-change first (retiring immediately) then state-change
    const manualDisconnect = {
      identity: { status: 'signed-in', signal: identityController.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
      runtime: { status: 'disconnected' as const, reason: 'manual-disconnect' as const },
      busy: 'none' as const,
      issue: null,
      revoked: false,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.snapshot = manualDisconnect;
    shell.emitScopeChange('manual-disconnect', false);
    assert.equal(sub.isRevoked(), false);
    assert.equal(snapshots.at(-1), null);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android'), null);

    shell.emitStateChange(manualDisconnect);
    assert.equal(sub.isRevoked(), false);
    assert.equal(snapshots.at(-1), manualDisconnect);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android'), null);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'web'), null);

    // Subsequent nimi:state-change-only explicit signed-out (no scope-change because scope was already null) converges cleanly
    identityController.abort();
    const cleanSignedOut = {
      identity: { status: 'signed-out' as const },
      runtime: { status: 'disconnected' as const, reason: 'signed-out' as const },
      busy: 'none' as const,
      issue: null,
      revoked: false,
      view: null,
    } as unknown as NimiAppSessionSnapshot;
    shell.emitStateChange(cleanSignedOut);
    assert.equal(sub.isRevoked(), false);
    assert.equal(snapshots.at(-1), cleanSignedOut);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'android'), null);
    assert.equal(workspaceAccess(snapshots.at(-1) ?? null, 'web'), null);
  } finally {
    sub.dispose();
  }
});
