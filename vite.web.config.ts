import { defineConfig, loadEnv } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig(({ mode }) => {
  const root = import.meta.dirname;
  const env = { ...loadEnv(mode, root, ''), ...process.env };
  const release = mode === 'web-release';
  return {
    publicDir: false,
    plugins: [
      nimiAppVitePlugin({
        root,
        env,
        release,
        credentialMode: 'same-origin-cookie',
      }),
      tailwindcss(),
    ],
    resolve: { dedupe: ['react', 'react-dom'] },
    server: {
      watch: {
        ignored: ['**/.nimi/local/**', '**/android/**', '**/dist-*/**'],
      },
    },
    build: {
      emptyOutDir: true,
      outDir: 'dist-web',
      rollupOptions: {
        input: { index: 'index.html' },
      },
    },
  };
});
