import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from '@nimiplatform/app-tools/vite';
import { mobileAccess } from './capacitor.config.ts';

const manifest = parseAppManifestV2(
  readFileSync(path.join(import.meta.dirname, 'nimi.app.yaml'), 'utf8'),
);
const mobileBootstrap = projectShellBootstrapFromManifest(manifest, { carrier: 'mobile' });

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [
    tailwindcss(),
    {
      name: 'videolingo-mobile',
      transformIndexHtml: {
        order: 'pre',
        handler: (html: string) => html.replace('/src-web/main.web.tsx', '/src-mobile/main.mobile.tsx'),
      },
    },
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  cacheDir: '.nimi/local/vite-mobile',
  define: {
    __NIMI_APP_MOBILE_CONFIG__: JSON.stringify(mobileAccess),
    __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(mobileBootstrap),
  },
  build: {
    emptyOutDir: true,
    outDir: 'dist-mobile',
    rollupOptions: {
      input: { index: 'index.html' },
    },
  },
});
