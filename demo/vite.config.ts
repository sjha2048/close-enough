import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@demo': resolve(__dirname, 'src'),
      '@core': resolve(__dirname, '../packages/close-enough/src'),
      'close-enough/transformers': resolve(__dirname, '../packages/close-enough/src/transformers.ts'),
      'close-enough': resolve(__dirname, '../packages/close-enough/src/index.ts'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
