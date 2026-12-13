import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type NimiElectronAppBusinessServices,
  type RemoteTunnelRouteRule,
} from '@nimiplatform/kit/shell/electron/main';
import type { Projects } from './projects.js';
import type { Batches, BatchItemInput } from './batches.js';
import {
  projectId,
  type DownloadInput,
  type DubbingInput,
  type PreviewInput,
  type TranslationInput,
} from './project-types.js';
import type { SubtitleSaveInput } from './subtitles.js';
import type { BusinessSettings } from './business-settings.js';

export const MAX_SOURCE_BYTES = 4 * 1024 ** 3;
export const MAX_COMMAND_JSON_BYTES = 64 * 1024 ** 2;

export type ManifestTunnelRouteEntry = Readonly<{
  path: string;
  methods?: readonly string[];
  kind: 'http' | 'websocket';
}>;

/**
 * Canonical pc-app-tunnel route allowlist for VideoLingo.
 * Must stay 1:1 with `remote_access.routes` in `nimi.app.yaml`.
 */
export const VIDEOLINGO_MANIFEST_TUNNEL_ROUTES: readonly ManifestTunnelRouteEntry[] = Object.freeze([
  { path: '/api/videolingo/health', methods: ['GET'], kind: 'http' },
  { path: '/api/videolingo/commands/:command', methods: ['POST'], kind: 'http' },
  { path: '/api/videolingo/voices/:kind', methods: ['GET'], kind: 'http' },
  { path: '/api/videolingo/assets', methods: ['PUT', 'DELETE'], kind: 'http' },
  { path: '/api/videolingo/media/open', methods: ['POST'], kind: 'http' },
  { path: '/api/videolingo/media/:id', methods: ['GET', 'HEAD', 'DELETE'], kind: 'http' },
]);

export const VIDEOLINGO_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze(
  VIDEOLINGO_MANIFEST_TUNNEL_ROUTES.map((entry) => Object.freeze({
    path: entry.path,
    methods: Object.freeze(entry.kind === 'websocket' ? [] : [...(entry.methods ?? [])]),
    websocket: entry.kind === 'websocket',
  })),
);

const ALLOWED_COMMANDS = new Set([
  'projects.list',
  'project.get',
  'project.subtitles',
  'batches.list',
  'batch.get',
  'project.create',
  'project.update-dubbing-settings',
  'project.update-settings',
  'project.archive',
  'project.clear',
  'project.run-subtitles',
  'project.run-dubbing',
  'project.attach-media',
  'batch.read-task-sheet',
  'project.transcribe',
  'project.separate',
  'project.source-subtitles',
  'project.split-nlp',
  'project.translate',
  'project.save-subtitles',
  'project.dub',
  'project.render-subtitles',
  'project.prepare-preview',
  'batch.create',
  'batch.resume',
  'batch.pause',
  'batch.stop',
  'project.preview',
  'project.pause',
  'project.cancel',
  'project.export-subtitles',
]);

const REJECTED_BROWSER_HEADERS = new Set(['origin', 'referer', 'cookie', 'authorization']);

type MediaRecord = {
  lastActivity: number;
  relativePath: string;
  size: number;
  sha256: string;
  mediaType: string;
  name: string;
};

export type VideoLingoTunnelServer = Readonly<{
  baseUrl: string;
  close: () => Promise<void>;
}>;

class TunnelHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function uploadLimit(relativePath: string): number {
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  if (new RegExp(`^projects/${uuid}/input/${uuid}\\.(mp4|mov|avi|mkv|flv|wmv|webm|wav|mp3|flac|m4a)$`).test(relativePath)) {
    return MAX_SOURCE_BYTES;
  }
  if (new RegExp(`^projects/${uuid}/voice-reference/${uuid}\\.(wav|mp3)$`).test(relativePath)) {
    return 20 * 1024 ** 2;
  }
  if (new RegExp(`^(projects/${uuid}/terms|batch-imports)/${uuid}\\.xlsx$`).test(relativePath)) {
    return 5 * 1024 ** 2;
  }
  if (new RegExp(`^projects/${uuid}/download-cookies/${uuid}\\.txt$`).test(relativePath)) {
    return 1024 ** 2;
  }
  throw new TunnelHttpError(400, 'Choose a VideoLingo project input or task sheet');
}

function referencesAsset(value: unknown, assetPath: string): boolean {
  return value === assetPath
    || (Boolean(value) && typeof value === 'object' && Object.values(value as Record<string, unknown>).some((item) => referencesAsset(item, assetPath)));
}

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1';
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      return true;
    }
  }
  return false;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.headersSent) return;
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(bytes.byteLength),
    'cache-control': 'no-store',
  });
  res.end(bytes);
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const declared = req.headers['content-length'];
  if (declared !== undefined) {
    const parsedLength = Number(declared);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      throw new TunnelHttpError(400, 'Invalid Content-Length header');
    }
    if (parsedLength > maxBytes) {
      throw new TunnelHttpError(413, 'Request body exceeds maximum size');
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new TunnelHttpError(413, 'Request body exceeds maximum size');
    }
    chunks.push(buf);
  }
  if (total === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new TunnelHttpError(400, 'Request body must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TunnelHttpError(400, 'Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Localhost-only HTTP server exposed exclusively through Kit's `startLocalAppTunnel()`.
 * Enforces the exact VideoLingo manifest route allowlist, rejects browser CSRF headers,
 * streams media uploads/downloads directly against Nimi storage, and keeps PC Projects/Batches
 * as the single workflow and storage authority.
 */
export async function createVideoLingoTunnelServer(options: {
  readonly services: Pick<NimiElectronAppBusinessServices, 'ai' | 'aiConfig' | 'storage'>;
  readonly projects: Projects;
  readonly batches: Batches;
  readonly routes?: readonly RemoteTunnelRouteRule[];
}): Promise<VideoLingoTunnelServer> {
  const routes = options.routes ?? VIDEOLINGO_TUNNEL_ROUTES;
  const mediaHandles = new Map<string, MediaRecord>();
  const uploadedAssets = new Set<string>();
  const exportPermits = new Map<string, number>();
  const activeControllers = new Set<AbortController>();
  let boundHost = '';
  let closed = false;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, item] of mediaHandles) {
      if (now - item.lastActivity > 300_000) mediaHandles.delete(id);
    }
    for (const [relativePath, lastActivity] of exportPermits) {
      if (now - lastActivity > 300_000) exportPermits.delete(relativePath);
    }
  }, 15_000);
  sweep.unref();

  async function executeCommand(name: string, payload: Record<string, unknown>): Promise<unknown> {
    const id = () => projectId(payload.projectId);
    const batch = () => projectId(payload.batchId);
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    switch (name) {
      case 'projects.list': return options.projects.list();
      case 'project.get': return options.projects.get(id());
      case 'project.create': return options.projects.create(text(payload.title));
      case 'project.update-settings': return options.projects.updateSettings(id(), payload.settings as BusinessSettings);
      case 'project.update-dubbing-settings': return options.projects.updateDubbingSettings(id(), payload.input as DubbingInput);
      case 'project.archive': return options.projects.archive(id(), payload.archived === true);
      case 'project.clear': return options.projects.clear(id(), text(payload.kind) as 'media' | 'dubbing');
      case 'project.run-subtitles': return options.batches.runProject(id(), 'subtitles');
      case 'project.run-dubbing': return options.batches.runProject(id(), 'dubbing', payload.input as DubbingInput);
      case 'project.attach-media': return options.projects.attach(id(), text(payload.name), text(payload.uploadId));
      case 'batch.read-task-sheet': return options.projects.readTaskSheet(text(payload.assetPath));
      case 'project.transcribe': return options.projects.start(id(), text(payload.languageHint));
      case 'project.separate': return options.projects.separate(id());
      case 'project.source-subtitles': return options.projects.setSourceSubtitles(id(), payload.sourceHash, payload.srt, payload.expectedId);
      case 'project.split-nlp': return options.projects.splitNlp(id());
      case 'project.translate': return options.projects.translate(id(), payload.input as TranslationInput);
      case 'project.subtitles': return options.projects.subtitles(id());
      case 'project.save-subtitles': return options.projects.saveSubtitles(id(), payload.input as SubtitleSaveInput);
      case 'project.dub': return options.projects.dub(id(), payload.input as DubbingInput);
      case 'project.render-subtitles': return options.projects.renderSubtitles(id());
      case 'project.prepare-preview': return options.projects.prepareMediaPreview(id());
      case 'batches.list': return options.batches.list();
      case 'batch.get': return options.batches.get(batch());
      case 'batch.create': return options.batches.create(text(payload.title), payload.items as BatchItemInput[]);
      case 'batch.resume': return options.batches.resume(batch());
      case 'batch.pause': return options.batches.pause(batch());
      case 'batch.stop': return options.batches.stop(batch());
      case 'project.preview': return options.projects.preview(id(), payload.input as PreviewInput);
      case 'project.pause': return options.projects.control(id(), 'pause');
      case 'project.cancel': return options.projects.control(id(), 'cancel');
      case 'project.export-subtitles': {
        const relativePath = await options.projects.exportSubtitleZip(id(), payload.draft === true);
        exportPermits.set(relativePath, Date.now());
        return { relativePath };
      }
      default:
        throw new TunnelHttpError(404, 'Unknown VideoLingo business command');
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (
      closed
      || !isLoopbackAddress(req.socket.remoteAddress)
      || !boundHost
      || req.headers.host !== boundHost
      || hasForbiddenBrowserHeader(req.headers)
    ) {
      sendJson(res, 403, { error: 'Route forbidden by Nimi tunnel allowlist.' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    if (!matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, rawUrl)) {
      sendJson(res, 403, { error: 'Route forbidden by Nimi tunnel allowlist.' });
      return;
    }

    const controller = new AbortController();
    activeControllers.add(controller);
    const onAbort = () => controller.abort(new Error('Client disconnected'));
    req.once('aborted', onAbort);
    res.once('close', () => {
      if (!res.writableFinished) onAbort();
    });

    try {
      const url = new URL(rawUrl, `http://${boundHost}`);
      const pathname = url.pathname;

      if (method === 'GET' && pathname === '/api/videolingo/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && pathname.startsWith('/api/videolingo/commands/')) {
        const commandName = decodeURIComponent(pathname.slice('/api/videolingo/commands/'.length));
        if (!ALLOWED_COMMANDS.has(commandName)) {
          throw new TunnelHttpError(403, 'Unsupported VideoLingo command');
        }
        const payload = await readJsonBody(req, MAX_COMMAND_JSON_BYTES);
        const result = await executeCommand(commandName, payload);
        sendJson(res, 200, result ?? null);
        return;
      }

      if (method === 'GET' && pathname.startsWith('/api/videolingo/voices/')) {
        const kind = decodeURIComponent(pathname.slice('/api/videolingo/voices/'.length));
        if (kind === 'preset') {
          const result = await options.services.aiConfig.listOptions({ kind: 'preset-voices', slotId: 'speech' });
          const voices = result.kind === 'preset-voices'
            ? result.options.map((item) => ({ id: item.voiceId, label: item.name }))
            : [];
          sendJson(res, 200, { voices });
          return;
        }
        if (kind === 'asset') {
          const voices = (await options.services.ai.voiceAssets.list({ pageSize: 100 })).assets
            .filter((item) => item.status === 'active')
            .map((item) => ({ id: item.voiceAssetId, label: item.voiceAssetId }));
          sendJson(res, 200, { voices });
          return;
        }
        throw new TunnelHttpError(400, 'Unknown voice list');
      }

      if (pathname === '/api/videolingo/assets') {
        const relativePath = url.searchParams.get('path') || '';
        if (method === 'PUT') {
          const limit = uploadLimit(relativePath);
          const contentLengthHeader = req.headers['content-length'];
          if (contentLengthHeader !== undefined) {
            const declared = Number(contentLengthHeader);
            if (!Number.isSafeInteger(declared) || declared < 1) {
              throw new TunnelHttpError(400, 'Media upload must be non-empty');
            }
            if (declared > limit) {
              throw new TunnelHttpError(413, 'Media exceeds the original input limit');
            }
          }
          if (relativePath.startsWith('projects/')) {
            await options.projects.get(projectId(relativePath.split('/')[1]));
          }
          const mediaTypeHeader = typeof req.headers['content-type'] === 'string' && req.headers['content-type'].trim()
            ? req.headers['content-type'].split(';')[0]!.trim()
            : 'application/octet-stream';

          let received = 0;
          async function* boundedBody(): AsyncGenerator<Uint8Array> {
            for await (const chunk of req) {
              if (closed || controller.signal.aborted) {
                throw new TunnelHttpError(499, 'VideoLingo upload aborted');
              }
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              received += buf.byteLength;
              if (received > limit) {
                throw new TunnelHttpError(413, 'Media exceeds the original input limit');
              }
              yield buf;
            }
            if (received < 1) {
              throw new TunnelHttpError(400, 'Media upload must be non-empty');
            }
          }

          await options.services.storage.assets.write({
            relativePath,
            body: boundedBody(),
            mediaType: mediaTypeHeader,
          });
          uploadedAssets.add(relativePath);
          sendJson(res, 200, { uploaded: true, relativePath, bytes: received });
          return;
        }

        if (method === 'DELETE') {
          if (!uploadedAssets.has(relativePath)) {
            throw new TunnelHttpError(404, 'No newly uploaded unbound asset at that path');
          }
          if (relativePath.startsWith('projects/')) {
            const project = await options.projects.get(projectId(relativePath.split('/')[1]));
            if (referencesAsset(project, relativePath)) {
              throw new TunnelHttpError(409, 'The project already owns this input; preserve it and refresh the project');
            }
          }
          await options.services.storage.assets.remove(relativePath);
          uploadedAssets.delete(relativePath);
          sendJson(res, 200, { removed: true });
          return;
        }
      }

      if (method === 'POST' && pathname === '/api/videolingo/media/open') {
        if (mediaHandles.size >= 64) {
          throw new TunnelHttpError(429, 'Close old media previews first');
        }
        const input = await readJsonBody(req, 64 * 1024);
        const relativePath = typeof input.relativePath === 'string' ? input.relativePath : '';
        if (!relativePath || relativePath.length > 1000) {
          throw new TunnelHttpError(400, 'Invalid media relativePath');
        }
        const project = await options.projects.get(projectId(input.projectId));
        const visible = [
          project.source?.assetPath,
          project.mediaPreview?.assetPath,
          project.preview?.audioPath,
          project.preview?.resultPath,
          project.separation?.vocalsPath,
          project.separation?.backgroundPath,
          project.subtitleVideo?.assetPath,
          project.dubbingSettings?.referenceAssetPath,
          ...project.outputPaths,
          ...Object.values(project.translation?.files || {}),
          ...Object.values(project.dubbing?.files || {}),
          ...Object.values(project.subtitleRevision?.files || {}),
        ];
        const isUploadedMedia = uploadedAssets.has(relativePath) && /\/(input|voice-reference)\//.test(relativePath);
        if (!visible.includes(relativePath) && !isUploadedMedia && !exportPermits.has(relativePath)) {
          throw new TunnelHttpError(403, 'Choose this project’s visible media or exported result. Cookie and internal settings files are not media.');
        }
        const asset = await options.projects.exportInfo(project.id, relativePath, input.draft === true);
        const id = randomUUID();
        const record: MediaRecord = {
          lastActivity: Date.now(),
          relativePath,
          size: asset.sizeBytes,
          sha256: asset.sha256,
          mediaType: asset.mediaType || 'application/octet-stream',
          name: path.posix.basename(relativePath),
        };
        mediaHandles.set(id, record);
        sendJson(res, 200, {
          id,
          size: record.size,
          sha256: record.sha256,
          mediaType: record.mediaType,
          name: record.name,
        });
        return;
      }

      if (pathname.startsWith('/api/videolingo/media/')) {
        const id = decodeURIComponent(pathname.slice('/api/videolingo/media/'.length));
        const media = mediaHandles.get(id);
        if (!media) {
          throw new TunnelHttpError(404, 'Unknown VideoLingo media handle');
        }
        media.lastActivity = Date.now();

        if (method === 'DELETE') {
          mediaHandles.delete(id);
          sendJson(res, 200, { closed: true });
          return;
        }

        if (method === 'GET' || method === 'HEAD') {
          let offset = 0;
          let end = media.size - 1;
          let status = 200;
          const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
          if (rangeHeader) {
            const matched = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader);
            if (!matched || (!matched[1] && !matched[2])) {
              res.writeHead(416, { 'content-range': `bytes */${media.size}`, 'cache-control': 'no-store' });
              res.end();
              return;
            }
            if (!matched[1]) {
              offset = Math.max(0, media.size - Number(matched[2]));
            } else {
              offset = Number(matched[1]);
              if (matched[2]) end = Math.min(end, Number(matched[2]));
            }
            if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 || offset > end || offset >= media.size) {
              res.writeHead(416, { 'content-range': `bytes */${media.size}`, 'cache-control': 'no-store' });
              res.end();
              return;
            }
            status = 206;
          }
          const length = media.size === 0 ? 0 : end - offset + 1;
          const responseHeaders: Record<string, string> = {
            'content-type': media.mediaType,
            'content-length': String(length),
            'accept-ranges': 'bytes',
            'cache-control': 'no-store',
            'x-videolingo-sha256': media.sha256,
            ...(status === 206 ? { 'content-range': `bytes ${offset}-${end}/${media.size}` } : {}),
          };
          if (method === 'HEAD' || length === 0) {
            res.writeHead(status, responseHeaders);
            res.end();
            return;
          }
          const read = await options.services.storage.assets.read({
            relativePath: media.relativePath,
            offset,
            length,
          });
          if (
            read.asset.sha256 !== media.sha256
            || read.range.offset !== offset
            || read.range.totalSize !== media.size
            || read.range.length !== length
          ) {
            throw new TunnelHttpError(409, 'The original media changed; reopen its current project result');
          }
          res.writeHead(status, responseHeaders);
          let sent = 0;
          for await (const chunk of read.body) {
            if (closed || controller.signal.aborted || res.destroyed) break;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            sent += buf.byteLength;
            if (sent > length) {
              res.destroy(new Error('Media stream exceeded expected length'));
              return;
            }
            if (!res.write(buf)) {
              await new Promise<void>((resolve) => res.once('drain', resolve));
            }
          }
          if (!res.destroyed) res.end();
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined);
        return;
      }
      const status = error instanceof TunnelHttpError ? error.status : 400;
      sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
    } finally {
      activeControllers.delete(controller);
      req.off('aborted', onAbort);
    }
  }

  const server: Server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      if (!addr || addr.port < 1) {
        reject(new Error('Failed to bind VideoLingo tunnel server'));
        return;
      }
      boundHost = `127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  return Object.freeze({
    baseUrl: `http://${boundHost}`,
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      for (const controller of [...activeControllers]) {
        controller.abort(new Error('VideoLingo tunnel server closed'));
      }
      activeControllers.clear();
      mediaHandles.clear();
      uploadedAssets.clear();
      exportPermits.clear();
      try {
        server.closeAllConnections();
      } catch {
        // ignore if already closed
      }
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },
  });
}
