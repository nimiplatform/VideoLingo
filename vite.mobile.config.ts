import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { parse as parseYaml } from 'yaml';
import { mobileAccess } from './capacitor.config.ts';

const manifest = parseYaml(
  readFileSync(path.join(import.meta.dirname, 'nimi.app.yaml'), 'utf8'),
) as {
  app_id: string;
  public_slug?: string;
  surface_tone?: 'light' | 'dark' | 'auto';
  access_mode?: string;
  locales?: { en?: { display_name?: string; summary?: string } };
  ai_slots?: Array<{
    slot_id: string;
    capability_contract: string;
    label?: string;
    description?: string;
    required?: boolean;
  }>;
  remote_access?: {
    mode?: 'direct' | 'pc-app-tunnel';
    routes?: Array<{ path: string; methods?: string[]; kind?: 'http' | 'websocket' }>;
  };
};

const mobileBootstrap = {
  appId: manifest.app_id,
  slug: manifest.public_slug,
  displayName: manifest.locales?.en?.display_name ?? 'VideoLingo',
  description: manifest.locales?.en?.summary,
  surfaceTone: manifest.surface_tone ?? 'light',
  accessMode: manifest.access_mode === 'guest-preview' ? 'guest-preview' : 'auth-required',
  carrier: 'mobile',
  aiSlots: (manifest.ai_slots ?? []).map((slot) => ({
    slotId: slot.slot_id,
    capabilityContract: slot.capability_contract,
    ...(slot.label ? { label: slot.label } : {}),
    ...(slot.description ? { description: slot.description } : {}),
    ...(slot.required !== undefined ? { required: slot.required } : {}),
  })),
  remoteAccess: manifest.remote_access
    ? {
      mode: manifest.remote_access.mode,
      routes: (manifest.remote_access.routes ?? []).map((route) => ({
        path: route.path,
        ...(route.methods ? { methods: route.methods } : {}),
        ...(route.kind ? { kind: route.kind } : {}),
      })),
    }
    : undefined,
};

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
    __VIDEOLINGO_MOBILE_BOOTSTRAP__: JSON.stringify(mobileBootstrap),
  },
  build: {
    emptyOutDir: true,
    outDir: 'dist-mobile',
    rollupOptions: {
      input: { index: 'index.html' },
    },
  },
});
