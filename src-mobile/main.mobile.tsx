import {
  createMobileNimiAppSession,
  ensureNimiShellMounted,
  installNimiShellPreload,
  type NimiRemoteAppConfig,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/mobile';
import { mountRemoteVideoLingo } from '../src-web/remote-shell.js';

declare const __NIMI_APP_MOBILE_CONFIG__: Omit<NimiRemoteAppConfig, 'fetch' | 'credentialMode'>;
declare const __VIDEOLINGO_MOBILE_BOOTSTRAP__: NimiShellBootstrap;

if (typeof document !== 'undefined' && !document.getElementById('nimi-shell-bootstrap')) {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(__VIDEOLINGO_MOBILE_BOOTSTRAP__);
  document.head.appendChild(script);
}

const preload = installNimiShellPreload(window, { bootstrap: __VIDEOLINGO_MOBILE_BOOTSTRAP__ });
const shell = ensureNimiShellMounted(document);
const session = createMobileNimiAppSession({
  ...__NIMI_APP_MOBILE_CONFIG__,
  enableTunnel: true,
  remoteAccess: __VIDEOLINGO_MOBILE_BOOTSTRAP__.remoteAccess,
});
shell?.attachSession(session, { autoStart: true });

const unmount = mountRemoteVideoLingo('android');
const dispose = () => {
  unmount();
  session.dispose();
  preload.uninstall();
};
if (import.meta.hot) import.meta.hot.dispose(dispose);
