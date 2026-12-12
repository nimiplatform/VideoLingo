import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { waitForNimiShell, type NimiAppScope, type NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import { NimiThemeProvider, TooltipProvider, Button } from '@nimiplatform/kit/ui';
import appIcon from '../docs/public/web-app-manifest-512x512.png';
import { Workspace } from '../src-component/component.js';
import { VideoLingoPlatformProvider } from '../src-component/platform.js';
import type { FileChoiceIntent, WorkspaceDrafts, WorkspaceFiles } from '../src-component/workspace-files.js';
import { workspaceAccess, remoteLocale } from './workspace-access.js';
import { IdentityFiles } from './identity-files.js';
import { createTunnelVideoLingoPlatform } from './tunnel-platform.js';
import '../src-component/styles.css';
import './remote.css';

function IdentityWorkspace({
  kind,
  locale,
  identityKey,
  identitySignal,
  scope,
}: {
  kind: 'web' | 'android';
  locale: 'zh' | 'en';
  identityKey: string;
  identitySignal: AbortSignal;
  scope: NimiAppScope | null;
}) {
  const [view] = useState(() => new AbortController());
  const signal = useMemo(() => AbortSignal.any([identitySignal, view.signal]), [identitySignal, view]);
  useEffect(() => () => view.abort(), [view]);
  const input = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState('');
  const [mountedOnce, setMountedOnce] = useState(Boolean(scope));
  const listeners = useRef(new Map<string, (files: File[]) => void>());
  const activeBindingKey = useRef('');
  const scopeSignalRef = useRef<AbortSignal | null>(scope?.signal ?? null);
  scopeSignalRef.current = scope?.signal ?? null;

  useEffect(() => {
    if (scope) setMountedOnce(true);
  }, [scope]);

  const reportSave = useMemo(
    () => (message: string) => {
      if (!signal.aborted) setSaved(message);
    },
    [signal],
  );

  const files = useMemo(
    () =>
      new IdentityFiles(signal, (intent: FileChoiceIntent) => {
        const element = input.current;
        if (!element) throw new Error('File selection is unavailable');
        element.accept = intent.accept;
        element.multiple = intent.multiple;
        element.click();
      }),
    [signal],
  );

  useSyncExternalStore(files.subscribe, files.getRevision);
  const selection = files.getSnapshot();

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const cancel = () => files.canceled();
    element.addEventListener('cancel', cancel);
    return () => element.removeEventListener('cancel', cancel);
  }, [files]);

  useEffect(() => {
    if (!scope || scope.signal.aborted) {
      activeBindingKey.current = '';
      return;
    }
    const bindingKey = `${scope.viewKey}:${crypto.randomUUID()}`;
    activeBindingKey.current = bindingKey;
    files.setBinding({
      targetRef: identityKey,
      viewKey: bindingKey,
      signal: scope.signal,
      send: (value) => {
        const message = value as { type?: string; id?: string; key?: string; files?: File[] };
        if (message.type !== 'selected-files' || !message.id || !message.key || !message.files) return;
        const receiver = listeners.current.get(message.key);
        if (!receiver) {
          files.acknowledged(message.id, bindingKey, 'The original file input is no longer active.');
          return;
        }
        try {
          receiver(message.files);
          files.acknowledged(message.id, bindingKey);
        } catch (error) {
          files.acknowledged(message.id, bindingKey, error instanceof Error ? error.message : String(error));
        }
      },
    });
    for (const key of listeners.current.keys()) {
      files.inputReady(key, true, bindingKey);
    }
  }, [files, identityKey, scope]);

  const drafts = useMemo<WorkspaceDrafts>(
    () => ({
      read: (key) => files.snapshot(identityKey)[key],
      write: (key, value) => files.saveDraft(identityKey, key, value),
    }),
    [files, identityKey],
  );

  const workspaceFiles = useMemo<WorkspaceFiles | undefined>(() => {
    if (kind !== 'android') return undefined;
    return {
      choose: (intent) => {
        files.choose(intent, identityKey, activeBindingKey.current, files.snapshot(identityKey));
      },
      subscribe: (key, enabled, receive) => {
        if (enabled) listeners.current.set(key, receive);
        else listeners.current.delete(key);
        if (activeBindingKey.current) {
          files.inputReady(key, enabled, activeBindingKey.current);
        }
        return () => {
          if (listeners.current.get(key) === receive) {
            listeners.current.delete(key);
          }
          if (activeBindingKey.current) {
            files.inputReady(key, false, activeBindingKey.current);
          }
        };
      },
    };
  }, [files, identityKey, kind]);

  const platform = useMemo(
    () =>
      createTunnelVideoLingoPlatform({
        kind,
        locale,
        getSignal: () => scopeSignalRef.current,
        drafts,
        files: workspaceFiles,
        reportSave,
      }),
    [kind, locale, drafts, workspaceFiles, reportSave],
  );

  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Android file selection"
        onChange={(event) => {
          const chosen = Array.from(event.currentTarget.files || []);
          event.currentTarget.value = '';
          files.selected(chosen);
        }}
      />
      {selection && (
        <section className="vl-file-selection" aria-live="polite">
          <strong>{selection.files.map((file) => file.name).join(', ')}</strong>
          <p>
            {locale === 'zh'
              ? '已保留所选文件。恢复原 PC 连接后，点击继续上传；不会自动发送或重做任务。'
              : 'The selected files are retained. Reconnect the original PC, then continue upload explicitly. No work is replayed automatically.'}
          </p>
          {selection.error && <p role="alert">{selection.error}</p>}
          <div>
            <Button disabled={!files.canDeliver()} onClick={() => files.deliver()}>
              {locale === 'zh' ? '继续上传' : 'Continue upload'}
            </Button>
            <Button tone="secondary" disabled={selection.state === 'delivering'} onClick={() => files.discard()}>
              {locale === 'zh' ? '取消选择' : 'Discard selection'}
            </Button>
          </div>
        </section>
      )}
      {saved && (
        <p className="vl-file-selection" role="status">
          {saved}
        </p>
      )}
      <p className="vl-remote-note">
        {locale === 'zh'
          ? '保持 PC 上的 VideoLingo 运行。这里通过加密通道直接读取并编辑原 PC 项目；AI、批次和媒体处理仍在 PC 完成，导出保存到当前设备。'
          : 'Keep VideoLingo open on your PC. This device reads and edits those original projects over your encrypted Nimi tunnel; AI, batches, and media processing stay on the PC, and exports save to this device.'}
      </p>
      {!scope && (
        <p role="status" className="vl-remote-note">
          {mountedOnce
            ? (locale === 'zh' ? '正在重新连接 PC 工作区，当前草稿已保留。' : 'Reconnecting to your PC workspace. Your current draft is retained.')
            : (locale === 'zh' ? '正在等待连接主电脑上的 VideoLingo…' : 'Waiting to connect to VideoLingo on your primary PC…')}
        </p>
      )}
      <div className="vl-remote-body">
        {mountedOnce && (
          <VideoLingoPlatformProvider platform={platform}>
            <Workspace locale={locale} connected={Boolean(scope)} />
          </VideoLingoPlatformProvider>
        )}
      </div>
    </>
  );
}

function RemoteShell({ kind }: { kind: 'web' | 'android' }) {
  const [locale, setLocale] = useState(() => remoteLocale(new URL(location.href), navigator.language));
  const [snapshot, setSnapshot] = useState<NimiAppSessionSnapshot | null>(null);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has('lang') && url.searchParams.get('lang') !== locale) {
      url.searchParams.set('lang', locale);
      history.replaceState(history.state, '', url);
    }
    document.documentElement.lang = locale;
  }, [locale]);
  const zh = locale === 'zh';

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | undefined;

    void waitForNimiShell({ signal: controller.signal })
      .then((shell) => {
        if (controller.signal.aborted) return;
        let revoked = false;
        const sync = () => {
          if (shell.scope && !shell.scope.signal.aborted) revoked = false;
          setSnapshot(revoked ? null : shell.snapshot);
        };
        const revoke = () => { revoked = true; setSnapshot(null); };
        sync();
        shell.addEventListener('nimi:state-change', sync);
        shell.addEventListener('nimi:scope-change', sync);
        shell.addEventListener('nimi:revoked', revoke);
        cleanup = () => {
          shell.removeEventListener('nimi:state-change', sync);
          shell.removeEventListener('nimi:scope-change', sync);
          shell.removeEventListener('nimi:revoked', revoke);
        };
      })
      .catch(() => undefined);

    return () => {
      controller.abort();
      cleanup?.();
    };
  }, []);

  const access = workspaceAccess(snapshot, kind);

  return (
    <div className="vl-remote-shell">
      <header>
        <strong>
          <img src={appIcon} alt="" width={28} height={28} />
          VideoLingo
        </strong>
        <div>
          <Button tone="secondary" size="sm" onClick={() => setLocale(zh ? 'en' : 'zh')}>
            {zh ? 'English' : '中文'}
          </Button>
        </div>
      </header>
      {access ? (
        <IdentityWorkspace
          key={access.key}
          kind={kind}
          locale={locale}
          identityKey={access.key}
          identitySignal={access.signal}
          scope={access.scope}
        />
      ) : (
        <p role="status" className="vl-remote-note">
          {snapshot?.identity.status === 'signed-in'
            ? (zh ? '请在 Nimi 中连接电脑并允许访问 VideoLingo。' : 'Connect your PC and allow access to VideoLingo in Nimi.')
            : zh ? '请先登录 Nimi 账号以连接你主电脑上的 VideoLingo 工作区。'
            : 'Sign in with your Nimi account to connect to VideoLingo on your primary PC.'}
        </p>
      )}
    </div>
  );
}

export function mountRemoteVideoLingo(kind: 'web' | 'android') {
  const root = createRoot(document.getElementById('root')!);
  root.render(
    <NimiThemeProvider>
      <TooltipProvider>
        <RemoteShell kind={kind} />
      </TooltipProvider>
    </NimiThemeProvider>,
  );
  return () => {
    root.unmount();
  };
}
