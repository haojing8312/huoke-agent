import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 构建产物直接给网关（8790）静态托管，所以 base 用相对路径，
// 部署目录前后变化都不会坏。
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // 开发时把接口打到本地网关
      '/api': 'http://127.0.0.1:8790',
      '/health': 'http://127.0.0.1:8790',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
});
