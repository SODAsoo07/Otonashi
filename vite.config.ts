import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    const isVercel = process.env.VERCEL === '1' || process.env.VERCEL === 'true' || env.VERCEL === '1' || env.VERCEL === 'true';
    return {
      base: isVercel ? '/' : './',
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react()],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      },
      build: {
        rollupOptions: {
          output: {
            manualChunks: {
              'vendor-react': ['react', 'react-dom'],
              'vendor-zip': ['jszip'],
              'vendor-icons': ['lucide-react'],
            },
          },
        },
      },
    };
});
