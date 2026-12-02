import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@demo': resolve(__dirname, 'src'),
      '@core': resolve(__dirname, '../packages/close-enough/src'),
      '@sjha2048/close-enough/transformers': resolve(__dirname, '../packages/close-enough/src/transformers.ts'),
      '@sjha2048/close-enough': resolve(__dirname, '../packages/close-enough/src/index.ts'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
