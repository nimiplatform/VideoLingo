import type { AssetWrite, VideoLingoPlatform } from '../src-component/platform.js';
import type { WorkspaceDrafts, WorkspaceFiles } from '../src-component/workspace-files.js';

export const MAX_BLOB_EXPORT_BYTES = 32 * 1024 * 1024;
const BLOB_EXPORT_EXT = /\.(srt|zip|txt|json|csv|xlsx)$/i;

type MediaDescriptor = {
  id: string;
  size: number;
  sha256: string;
  mediaType: string;
  name: string;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function toRequestBody(body: AssetWrite['body'], signal?: AbortSignal): Blob | ReadableStream<Uint8Array> {
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body;
  const iterable = body as AsyncIterable<Uint8Array>;
  const iterator = iterable[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal?.aborted) {
        controller.error(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }
      const next = await iterator.next();
      if (next.done) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

async function readErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof parsed.message === 'string' && parsed.message) return parsed.message;
      if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
    } catch {
      return text;
    }
  }
  return `VideoLingo PC request failed (${response.status})`;
}

async function requestJson<T>(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
): Promise<T> {
  const response = await fetchImpl(url, init);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function* responseBytes(response: Response, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    signal?.throwIfAborted();
    if (buffer.byteLength > 0) yield buffer;
    return;
  }
  const reader = response.body.getReader();
  try {
    while (true) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      signal?.throwIfAborted();
      if (part.value && part.value.byteLength > 0) yield part.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function exportTunnelMedia(options: {
  kind: 'web' | 'android';
  name: 'project.export' | 'project.export-subtitles';
  payload: Record<string, unknown>;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<{ canceled: boolean; bytes?: number }> {
  const { kind, name, payload, signal } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const filename = name === 'project.export-subtitles'
    ? (payload.draft ? 'subtitle-drafts.zip' : 'subtitles.zip')
    : String(payload.assetPath).split('/').pop()!;
  const web = globalThis.window as unknown as {
    showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<{
      createWritable: () => Promise<{
        write: (bytes: Uint8Array) => Promise<void>;
        close: () => Promise<void>;
        abort: () => Promise<void>;
      }>;
    }>;
  } | undefined;

  let file: Awaited<ReturnType<NonNullable<NonNullable<typeof web>['showSaveFilePicker']>>> | undefined;
  const useBlobDownload = kind === 'web'
    && (name === 'project.export-subtitles' || BLOB_EXPORT_EXT.test(filename) || !web?.showSaveFilePicker);
  if (kind === 'web' && !useBlobDownload) {
    try {
      file = await web!.showSaveFilePicker!({ suggestedName: filename });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return { canceled: true };
      throw error;
    }
  }

  const relativePath = name === 'project.export-subtitles'
    ? (await requestJson<{ relativePath: string }>(fetchImpl, `/api/videolingo/commands/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })).relativePath
    : String(payload.assetPath);

  const media = await requestJson<MediaDescriptor>(fetchImpl, '/api/videolingo/media/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId: payload.projectId,
      relativePath,
      draft: payload.subtitleDraft === true || payload.draft === true,
    }),
    signal,
  });

  const mediaUrl = `/api/videolingo/media/${encodeURIComponent(media.id)}`;
  try {
    if (kind === 'web' && !file && media.size > MAX_BLOB_EXPORT_BYTES) {
      throw new Error('This browser cannot stream large exports to a chosen file. Use a browser with Save File support or export in the PC App.');
    }

    const response = await fetchImpl(mediaUrl, { method: 'GET', signal });
    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }

    if (kind === 'android') {
      const { saveAndroidFile } = await import('./android-save.js');
      return await saveAndroidFile(responseBytes(response, signal), filename, media.mediaType, media.size, signal);
    }

    if (!file) {
      const chunks: BlobPart[] = [];
      let written = 0;
      for await (const bytes of responseBytes(response, signal)) {
        chunks.push(bytes.slice());
        written += bytes.byteLength;
      }
      signal.throwIfAborted();
      if (written !== media.size) throw new Error('Incomplete export');
      const url = URL.createObjectURL(new Blob(chunks, { type: media.mediaType || 'application/octet-stream' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.hidden = true;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return { canceled: false, bytes: written };
    }

    const writer = await file.createWritable();
    let written = 0;
    try {
      for await (const bytes of responseBytes(response, signal)) {
        await writer.write(bytes);
        written += bytes.byteLength;
      }
      signal.throwIfAborted();
      if (written !== media.size) throw new Error('Incomplete export');
      await writer.close();
      return { canceled: false, bytes: written };
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
  } finally {
    await fetchImpl(mediaUrl, { method: 'DELETE' }).catch(() => {});
  }
}

export function createTunnelVideoLingoPlatform(options: {
  kind: 'web' | 'android';
  locale: 'zh' | 'en';
  getSignal: () => AbortSignal | null;
  drafts: WorkspaceDrafts;
  files?: WorkspaceFiles;
  reportSave: (message: string) => void;
}): VideoLingoPlatform {
  const { kind, locale, getSignal, drafts, files, reportSave } = options;
  const combineSignal = (extra?: AbortSignal): AbortSignal => {
    const active = getSignal();
    if (!active) throw new Error('VideoLingo is waiting for your PC connection.');
    active.throwIfAborted();
    if (!extra) return active;
    return AbortSignal.any([active, extra]);
  };

  return {
    kind,
    drafts,
    ...(files ? { files } : {}),
    async checkAccess(signal) {
      await requestJson<{ ok: boolean }>(globalThis.fetch.bind(globalThis), '/api/videolingo/health', {
        method: 'GET',
        signal: combineSignal(signal),
      });
    },
    async command<T>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
      const signal = combineSignal();
      if (name === 'project.export' || name === 'project.export-subtitles') {
        reportSave(locale === 'zh' ? '正在保存文件到此设备…' : 'Saving the file to this device…');
        try {
          const result = await exportTunnelMedia({ kind, name, payload, signal });
          reportSave(
            result.canceled
              ? (locale === 'zh' ? '已取消保存，PC 原文件保留。' : 'File saving was canceled. The original remains on the PC.')
              : (locale === 'zh' ? '文件已保存到所选位置。' : 'The file was saved to the selected destination.'),
          );
          return result as T;
        } catch (error) {
          reportSave(error instanceof Error ? error.message : String(error));
          throw error;
        }
      }
      return requestJson<T>(
        globalThis.fetch.bind(globalThis),
        `/api/videolingo/commands/${encodeURIComponent(name)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal,
        },
      );
    },
    storage: {
      assets: {
        async write({ relativePath, body, mediaType, size, signal }) {
          const merged = combineSignal(signal);
          const requestBody = toRequestBody(body, merged);
          const headers: Record<string, string> = {
            'content-type': mediaType || 'application/octet-stream',
          };
          if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
            headers['x-videolingo-expected-size'] = String(size);
          }
          const init: RequestInit & { duplex?: 'half' } = {
            method: 'PUT',
            headers,
            body: requestBody,
            signal: merged,
            ...(requestBody instanceof ReadableStream ? { duplex: 'half' } : {}),
          };
          return requestJson(
            globalThis.fetch.bind(globalThis),
            `/api/videolingo/assets?path=${encodeURIComponent(relativePath)}`,
            init,
          );
        },
        async remove(relativePath) {
          return requestJson(
            globalThis.fetch.bind(globalThis),
            `/api/videolingo/assets?path=${encodeURIComponent(relativePath)}`,
            {
              method: 'DELETE',
              signal: combineSignal(),
            },
          );
        },
        async reveal() {
          throw new Error('Opening a file folder is available in the PC VideoLingo App.');
        },
      },
    },
    async listVoices(voiceKind) {
      const result = await requestJson<{ voices: { id: string; label: string }[] }>(
        globalThis.fetch.bind(globalThis),
        `/api/videolingo/voices/${encodeURIComponent(voiceKind)}`,
        {
          method: 'GET',
          signal: combineSignal(),
        },
      );
      return result.voices;
    },
    async openMedia(relativePath) {
      const signal = combineSignal();
      const projectId = relativePath.split('/')[1];
      const media = await requestJson<MediaDescriptor>(globalThis.fetch.bind(globalThis), '/api/videolingo/media/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, relativePath }),
        signal,
      });
      const mediaUrl = `/api/videolingo/media/${encodeURIComponent(media.id)}`;
      try {
        const response = await globalThis.fetch(mediaUrl, { method: 'GET', signal });
        if (!response.ok) {
          throw new Error(await readErrorMessage(response));
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        return {
          url,
          revoke: async () => {
            URL.revokeObjectURL(url);
          },
        };
      } finally {
        await globalThis.fetch(mediaUrl, { method: 'DELETE' }).catch(() => {});
      }
    },
  };
}
