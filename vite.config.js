import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Tauri expects a fixed port and no screen clearing so Rust errors stay visible.
export default defineConfig({
  // Tests that start several of these at once give each a folder of its own.
  cacheDir: process.env.FORGEPAD_VITE_CACHE || 'node_modules/.vite',
  clearScreen: false,
  define: { __APP_VERSION__: JSON.stringify(pkg.version.replace(/\.0$/, '')) },
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500
  }
});
