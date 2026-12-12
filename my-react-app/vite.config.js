import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { rm } from 'node:fs/promises'
import process from 'node:process'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "")
  const backendEnv = loadEnv(mode, resolve(process.cwd(), "../backend"), "PORT")
  const backendPort = process.env.PORT || backendEnv.PORT || "5000"
  const apiTarget = env.VITE_DEV_API_PROXY_TARGET || `http://127.0.0.1:${backendPort}`
  const targetUrl = new URL(apiTarget)
  if (!["http:", "https:"].includes(targetUrl.protocol)
    || targetUrl.username
    || targetUrl.password
    || targetUrl.pathname !== "/"
    || targetUrl.search
    || targetUrl.hash) {
    throw new Error("VITE_DEV_API_PROXY_TARGET must be an HTTP(S) backend origin")
  }

  const cloudflareBuildPlugin = mode === 'cloudflare'
    ? {
        name: 'startupflash-cloudflare-static-assets',
        apply: 'build',
        async closeBundle() {
          const legacyRuntimeFiles = [
            '.htaccess',
            'article-meta.php',
            'sitemap.php',
            'startupflash-api.php'
          ]
          await Promise.all(legacyRuntimeFiles.map((name) =>
            rm(resolve(process.cwd(), 'dist', name), { force: true })
          ))
        }
      }
    : null

  return {
    plugins: [react(), cloudflareBuildPlugin].filter(Boolean),
    define: mode === 'cloudflare' && !env.VITE_API_BASE_URL
      ? {
          'import.meta.env.VITE_API_BASE_URL': JSON.stringify('https://api.startupflash.in')
        }
      : undefined,
    server: {
      proxy: {
        "/api": { target: targetUrl.origin, changeOrigin: true },
        "/sitemap.xml": {
          target: targetUrl.origin,
          changeOrigin: true,
          rewrite: () => "/api/v1/sitemap.xml"
        }
      }
    }
  }
})
