import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      transformers: 'src/transformers.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    clean: true,
    minify: true,
    treeshake: true,
    target: 'es2022',
    external: ['@huggingface/transformers'],
  },
  {
    entry: {
      'close-enough.umd': 'src/index.ts',
    },
    format: ['iife'],
    globalName: 'CloseEnough',
    minify: true,
    sourcemap: true,
    treeshake: true,
    target: 'es2022',
    outExtension: () => ({ js: '.js' }),
  },
]);
