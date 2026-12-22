import type { NimiAppScope, NimiAppSessionSnapshot } from '@nimiplatform/app-shell';

export function isRevocationSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  return snapshot?.revoked === true;
}

export function isExplicitSignedOutSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  return (
    snapshot.identity.status === 'signed-out'
    && !snapshot.revoked
    && snapshot.runtime.status === 'disconnected'
    && snapshot.runtime.reason === 'signed-out'
  );
}

export function workspaceAccess(snapshot: NimiAppSessionSnapshot | null, kind: 'web' | 'android') {
  if (!snapshot || isRevocationSnapshot(snapshot) || snapshot.identity.status !== 'signed-in' || snapshot.identity.signal.aborted) {
    return null;
  }
  const { identity, view, runtime, issue } = snapshot;
  if (kind === 'web') {
    if (!view || runtime.status === 'unavailable' || (runtime.status === 'disconnected' && Boolean(runtime.reason))) {
      return null;
    }
  } else {
    const mobileActiveOrSuspended = runtime.status === 'connected'
      || runtime.status === 'connecting'
      || runtime.status === 'recovering'
      || (runtime.status === 'disconnected' && !runtime.reason);
    if (issue != null || !mobileActiveOrSuspended) {
      return null;
    }
  }
  const scope = view?.scope && !view.scope.signal.aborted ? view.scope : null;
  return {
    key: kind === 'web' ? JSON.stringify([identity.user?.accountId, view!.viewKey]) : identity.viewKey,
    signal: identity.signal,
    scope,
  };
}

export type RemoteShellEventSource = {
  readonly scope: NimiAppScope | null;
  readonly snapshot: NimiAppSessionSnapshot | null;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
};

export function subscribeRemoteShellSession(
  shell: RemoteShellEventSource,
  onSnapshot: (snapshot: NimiAppSessionSnapshot | null) => void,
) {
  let revoked = false;
  const activeScopeFor = (snapshot: NimiAppSessionSnapshot | null): NimiAppScope | null => {
    if (!snapshot || snapshot.identity.status !== 'signed-in' || snapshot.identity.signal.aborted) return null;
    const scope = snapshot.view?.scope;
    return scope && !scope.signal?.aborted ? scope : null;
  };
  const sync = (nextSnapshot: NimiAppSessionSnapshot | null = shell.snapshot) => {
    if (isRevocationSnapshot(nextSnapshot)) {
      revoked = true;
      onSnapshot(null);
      return;
    }
    if (isExplicitSignedOutSnapshot(nextSnapshot)) {
      revoked = false;
      onSnapshot(nextSnapshot);
      return;
    }
    if (activeScopeFor(nextSnapshot)) {
      revoked = false;
    }
    onSnapshot(revoked ? null : nextSnapshot);
  };
  const revoke = () => {
    revoked = true;
    onSnapshot(null);
  };
  const onStateChange = (event: Event) => {
    const detail = (event as CustomEvent<{ snapshot?: NimiAppSessionSnapshot }>).detail;
    sync(detail?.snapshot ?? shell.snapshot);
  };
  const onScopeChange = (event: Event) => {
    const detail = (event as CustomEvent<{ reason?: string }>).detail;
    if (detail?.reason === 'revoked' || isRevocationSnapshot(shell.snapshot)) {
      revoke();
      return;
    }
    if (detail?.reason === 'manual-disconnect' || detail?.reason === 'signed-out') {
      revoked = false;
      onSnapshot(null);
      return;
    }
    sync();
  };
  sync();
  shell.addEventListener('nimi:state-change', onStateChange);
  shell.addEventListener('nimi:scope-change', onScopeChange);
  shell.addEventListener('nimi:revoked', revoke);
  return {
    isRevoked: () => revoked,
    dispose: () => {
      shell.removeEventListener('nimi:state-change', onStateChange);
      shell.removeEventListener('nimi:scope-change', onScopeChange);
      shell.removeEventListener('nimi:revoked', revoke);
    },
  };
}

export function remoteLocale(url: URL, language: string): 'zh' | 'en' {
  const requested = url.searchParams.get('lang');
  const selected = requested && /^(zh|en)([-_]|$)/i.test(requested) ? requested : language;
  return selected.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
