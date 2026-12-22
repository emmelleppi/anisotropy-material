import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const useHttps = process.env.HTTPS === '1' || process.env.HTTPS === 'true';

export default defineConfig({
  plugins: useHttps ? [basicSsl()] : [],
  resolve: {
    alias: {
      '@engine': resolve(rootDir, 'src/engine'),
      '@core': resolve(rootDir, 'src/engine/core'),
      '@math': resolve(rootDir, 'src/engine/math'),
      '@motion': resolve(rootDir, 'src/engine/motion'),
      '@input': resolve(rootDir, 'src/engine/input'),
      '@assets': resolve(rootDir, 'src/engine/assets'),
      '@audio': resolve(rootDir, 'src/engine/audio'),
      '@media': resolve(rootDir, 'src/engine/media'),
      '@backends': resolve(rootDir, 'src/engine/backends'),
      '@debug': resolve(rootDir, 'src/engine/debug'),
      '@scenes': resolve(rootDir, 'src/scenes'),
      '@configurator': resolve(rootDir, 'src/configurator'),
    },
  },
  server: {
    port: 3000,
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three/build/')) return 'three';
        },
      },
    },
  },
});
