# React + Vite

## Local StartupFlash development

1. Start the Express API from `backend/` with `npm start`. Its default local port is `5000`; it loads its local `backend/.env` configuration.
2. Start the frontend from `my-react-app/` with `npm run dev`.

Vite proxies `/api/*` and `/sitemap.xml` to the backend port inherited by the frontend process, then `backend/.env` `PORT`, or `5000` when neither is set. Keep `VITE_API_BASE_URL` blank for local development. If the backend runs at a different origin, set `VITE_DEV_API_PROXY_TARGET` to that HTTP(S) origin. The frontend must never contain Neon or Tigris credentials.

## Backend API

For production builds with a separate backend, set `VITE_API_BASE_URL` to the Express backend origin only (without `/wp-json`, `/api`, or `/api/v1`). Local Vite development always uses its same-origin proxy, so a pre-existing production API value in the local environment does not bypass the proxy. Article and category requests use `/api/v1`; newsletter and featured-submission requests use the existing `/api` routes.

Set `VITE_PUBLIC_MEDIA_HOSTS` to the exact comma-separated `host[:port]` values configured in the backend's `PUBLIC_MEDIA_HOSTS`. Both values must match; an empty frontend list fails closed and suppresses article images. This variable is public frontend configuration, not a credential.

PHP hosting and the Vercel sitemap function require the server-side `STARTUPFLASH_API_BASE_URL` environment variable set to the HTTPS Express backend origin only. It must not include an API path and must be configured in each hosting runtime; it is deliberately not exposed through a `VITE_` variable. The PHP crawler metadata and `/sitemap.xml` handlers return a generic unavailable response when the origin is missing or the API cannot provide a complete response.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
