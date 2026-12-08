// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
import { mountRemoteVideoLingo } from './remote-shell.js';

const dispose = mountRemoteVideoLingo('web');
if (import.meta.hot) import.meta.hot.dispose(dispose);
