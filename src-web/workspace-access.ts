import type { NimiAppSessionSnapshot } from '@nimiplatform/app-shell';

export function workspaceAccess(snapshot: NimiAppSessionSnapshot | null, kind: 'web' | 'android') {
  if (!snapshot || snapshot.pendingRevocation || snapshot.identity.status !== 'signed-in' || snapshot.identity.signal.aborted) return null;
  const { identity, webView, runtime } = snapshot;
  if (kind === 'web' && !webView) return null;
  const scope = runtime.status === 'connected' ? runtime.scope : webView?.scope ?? null;
  return {
    key: kind === 'web' ? JSON.stringify([identity.user?.accountId, webView!.viewKey]) : identity.viewKey,
    signal: identity.signal,
    scope,
  };
}

export function remoteLocale(url: URL, language: string): 'zh' | 'en' {
  const requested = url.searchParams.get('lang');
  const selected = requested && /^(zh|en)([-_]|$)/i.test(requested) ? requested : language;
  return selected.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
