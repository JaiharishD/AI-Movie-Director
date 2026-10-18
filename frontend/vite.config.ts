import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Proxy /api to the FastAPI backend so the frontend never depends on a
// hardcoded host. Port 8000 is commonly taken by XAMPP/PHP, so we default
// to 8001: run the backend with
//   uvicorn backend.main:app --port 8001
// (override with BACKEND_PORT=xxxx npm run dev if needed)
const BACKEND_PORT = process.env.BACKEND_PORT || '8001'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: `http://localhost:${BACKEND_PORT}`,
        changeOrigin: true,
      },
    },
  },
})
