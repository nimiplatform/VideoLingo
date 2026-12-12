import React from 'react';
import { createRoot } from 'react-dom/client';
import { ensureNimiShellMounted, listenShell } from '@nimiplatform/app-shell/runtime';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { Workspace } from './component.js';
import { createNativeVideoLingoPlatform } from './native-platform.js';
import { VideoLingoPlatformProvider } from './platform.js';

function ensureDesktopShell() {
  if (
    typeof document !== 'undefined' &&
    !document.getElementById('nimi-shell-bootstrap') &&
    typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== 'undefined'
  ) {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
    document.head.appendChild(script);
  }
  const shell = ensureNimiShellMounted(document);
  const unlistenMenuPromise = listenShell?.('nimi.chrome.command', (event) => {
    const commandId = (event?.payload as { commandId?: string } | undefined)?.commandId;
    if (commandId === 'app.nimi-account' && shell?.session?.account?.kind === 'home-managed') {
      void shell.session.account.openAccountOwner();
    }
  });
  return () => {
    void unlistenMenuPromise?.then((unlisten) => unlisten()).catch(() => {});
  };
}

export default function component({ parentElement, data }: { parentElement: HTMLElement | ShadowRoot; data: { locale?: string } }) {
  document.documentElement.lang = data?.locale || 'en';
  const disposeShellListener = ensureDesktopShell();
  const container = document.createElement('div');
  parentElement.appendChild(container);
  const root = createRoot(container);
  root.render(
    <NimiThemeProvider>
      <TooltipProvider>
        <VideoLingoPlatformProvider platform={createNativeVideoLingoPlatform()}>
          <Workspace locale={data?.locale || 'en'} />
        </VideoLingoPlatformProvider>
      </TooltipProvider>
    </NimiThemeProvider>,
  );
  return () => {
    disposeShellListener();
    root.unmount();
    container.remove();
  };
}
