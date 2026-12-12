import test from 'node:test';
import type { NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import { workspaceAccess, remoteLocale } from '../src-web/workspace-access.ts';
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
  const snapshot = {
    identity: { status: 'signed-in', signal: controller.signal, user: { accountId: 'a' }, viewKey: 'mobile-identity' },
    runtime: { status: 'connected', scope: { viewKey: 'first' } },
    webView: { viewKey: 'approved-workspace', scope: null },
    pendingRevocation: false,
  } as unknown as NimiAppSessionSnapshot;
  const admitted = workspaceAccess(snapshot, 'web')!;
  assert.equal(admitted.scope?.viewKey, 'first');
  const disconnect = { ...snapshot, runtime: { status: 'recovering' as const } };
  assert.equal(workspaceAccess(disconnect, 'web')?.key, admitted.key);
  assert.equal(workspaceAccess(disconnect, 'web')?.scope, null);
  assert.equal(workspaceAccess({ ...disconnect, webView: null }, 'web'), null);
  assert.equal(workspaceAccess({ ...disconnect, webView: null }, 'android')?.key, 'mobile-identity');
  assert.equal(workspaceAccess({ ...snapshot, pendingRevocation: true }, 'android'), null);
  assert.notEqual(workspaceAccess({ ...snapshot, webView: { viewKey: 'next', scope: null } }, 'web')?.key, admitted.key);
  controller.abort();
  assert.equal(workspaceAccess(snapshot, 'web'), null);
});

test('the remote language honors a supported URL language before the browser preference', () => {
  assert.equal(remoteLocale(new URL('https://example.test/?lang=zh-CN'), 'en'), 'zh');
  assert.equal(remoteLocale(new URL('https://example.test/?lang=en'), 'zh-CN'), 'en');
  assert.equal(remoteLocale(new URL('https://example.test/?lang=other'), 'zh-CN'), 'zh');
});
