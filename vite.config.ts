import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('pdfjs-dist')) return 'lazy-pdfjs';
          if (id.includes('tesseract.js')) return 'lazy-ocr';
          if (id.includes('firebase') || id.includes('@firebase')) return 'lazy-firebase';
          return undefined;
        },
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
});
