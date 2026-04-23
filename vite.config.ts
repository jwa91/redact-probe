import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  // transformers.js ships large wasm/onnx assets that Vite's dev pre-bundler
  // chokes on. Telling Vite to leave it alone fixes the dev server.
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'popup.html'),
        'extension-content': resolve(__dirname, 'src/extension/content.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'extension-content'
            ? 'assets/extension-content.js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
});
