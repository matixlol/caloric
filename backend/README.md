# backend

The original Bun + Hono + Postgres server. Production runs the Worker port in `worker/`; this package is kept for local development and is where the web client (`web/`, React, built with Bun) lives. The Worker bundles it via `worker/scripts/build-web.ts`.

```bash
cp .env.example .env   # DATABASE_URL, BETTER_AUTH_SECRET, MFP/2Captcha/OpenRouter keys
pnpm install && PLAYWRIGHT_BROWSERS_PATH=0 pnpm run mfp:install-browser
pnpm run db:migrate && pnpm run dev
```

Web preview with an isolated local Postgres and a seeded account (`preview@caloric.local` / `CaloricPreview123!`): `env -u DATABASE_URL backend/web-preview.sh` (`WEB_PREVIEW_RESET=1` to reset). Checks: `web:test`, `web:check`, `web:e2e` (needs `CALORIC_WEB_URL` pointing at the preview, never production).
