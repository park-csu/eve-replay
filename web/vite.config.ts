import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const target = 'http://127.0.0.1:8794'
export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', reportCompressedSize: false },
  server: {
    host: '127.0.0.1',
    cors: false,
    proxy: {
      '/api/': {
        target,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (outgoing, incoming) => {
            const { host, origin } = incoming.headers
            if (host && /^127\.0\.0\.1:\d+$/.test(host) && origin === 'http://' + host) {
              outgoing.setHeader('origin', target)
            }
          })
        },
      },
    },
  },
})
