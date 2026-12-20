import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const rootDir = import.meta.dirname;
function envPort(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : fallback;
}
// Dedicated ports for isolated E2E/capture stacks; defaults keep the regular dev/preview setup.
const devPort = envPort('EASYTEX_DEV_PORT', 5173);
const webPort = envPort('EASYTEX_WEB_PORT', 4173);
const servicePort = envPort('EASYTEX_SERVICE_PORT', 4317);
const apiProxy = {
  '/api': {
    target: 'http://127.0.0.1:' + servicePort,
    changeOrigin: false,
    xfwd: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // y-monaco 0.1.6 imports the legacy deep monaco-editor ESM path; monaco 0.58's exports map double-maps it.
      // Point it at the package root so it uses the same singleton as monacoSetup.
      'monaco-editor/esm/vs/editor/editor.api.js': 'monaco-editor',
      '@': path.resolve(rootDir, 'src'),
      '@shared': path.resolve(rootDir, 'shared'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: devPort,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    proxy: apiProxy,
  },
  build: {
    // Monaco + PDF.js are bundled locally and make the lazy Editor chunk large;
    // keep this above the chunk size so production builds stay clean.
    chunkSizeWarningLimit: 6000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'shared/**/*.test.ts', 'server/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
  },
});
