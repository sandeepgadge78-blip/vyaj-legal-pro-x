import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/');
          if (id.includes('pdfjs-dist')) return 'lazy-pdfjs';
          if (id.includes('tesseract.js')) return 'lazy-ocr';
          if (normalizedId.includes('/firebase/auth/') || normalizedId.includes('/@firebase/auth/')) return 'lazy-firebase-auth';
          if (normalizedId.includes('/firebase/firestore/') || normalizedId.includes('/@firebase/firestore/')) return 'lazy-firebase-firestore';
          if (normalizedId.includes('/firebase/app/') || normalizedId.includes('/@firebase/app/')) return 'lazy-firebase-app';
          if (normalizedId.includes('/@firebase/')) return 'lazy-firebase-shared';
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
