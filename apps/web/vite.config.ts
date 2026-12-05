import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('/node_modules/')) return undefined;
          const reactPackages = ['react', 'react-dom', 'react-router-dom', '@tanstack/react-query'];
          if (reactPackages.some((packageName) => id.includes(`/node_modules/${packageName}/`))) {
            return 'vendor-react';
          }
          if (id.includes('/node_modules/@radix-ui/')) return 'vendor-radix';
          if (id.includes('/node_modules/lucide-react/')) return 'vendor-icons';
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4100',
      '/healthz': 'http://127.0.0.1:4100',
    },
  },
});
