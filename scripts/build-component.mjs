import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { build } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from '@nimiplatform/app-tools/vite';
const production = process.argv.includes('--production');
const outDir = 'dist-component';
await rm(outDir, { recursive: true, force: true });
const manifest = parseAppManifestV2(readFileSync(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
const desktopBootstrap = projectShellBootstrapFromManifest(manifest, { carrier: 'native' });
// Build Streamlit's actual component assets; the renderer server remains Streamlit.
await build({ configFile: false, plugins: [tailwindcss()], define: { 'process.env.NODE_ENV': '"production"', __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(desktopBootstrap) },
  build: { outDir, emptyOutDir: true, target: 'chrome140', minify: production,
    lib: { entry: 'src-component/native-entry.tsx', formats: ['es'], fileName: 'component', cssFileName: 'component' },
    rollupOptions: { output: { inlineDynamicImports: true }, onwarn(warning, warn) {
      if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return;
      warn(warning);
    } } } });
