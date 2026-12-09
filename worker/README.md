# worker

Production API and web app: an Effect `HttpApi` Cloudflare Worker deployed with Alchemy v2, on D1. The prod stage serves `backend.caloric.mati.lol` (API) and `caloric.mati.lol` (web app, alias).

- `bun run test`, `bun run typecheck`
- `bun run deploy:dev` / `bun run deploy:prod` (need `.env.dev` / `.env.prod`, gitignored, and the `caloric` Alchemy profile). Never keep a plain `.env`: Alchemy reads it for every stage.
- Schema changes: edit `src/db/schema.ts`, `bun run db:generate`; deploys apply migrations.
- Logs: `ALCHEMY_STAGE=prod bun alchemy logs --profile caloric --since 10m`
- Container images (MFP login browser + ffmpeg) build with the local Docker CLI.

## Things the code doesn't tell you

- **Keep `BETTER_AUTH_SECRET` and the `__Secure-better-auth.session_token` cookie name.** The iOS app replays the stored cookie verbatim; changing either signs everyone out.
- **One D1 round trip per request.** D1's primary is in Miami, ~145 ms from Buenos Aires where users are, and placement can't help. Run independent reads concurrently, batch writes with the reads that show them (`DbBatch`), push cache writes to `Background`. A `yield*` on a query that depends on another query costs ~145 ms.
- Better Auth's `validateSchema` is off: Alchemy builds a client per request, so the check cost ~500 ms on every auth call. Its tables use camelCase columns; deploys migrate them.
- Env-only changes (removing a secret) can plan as "no changes" in Alchemy; use Cloudflare's Worker secrets API.
- The container (standard-1) handles both MFP logins and voice-note transcoding and sleeps after 10 idle minutes.
- AI turn ids embed the session id (`ai_turn_<turn>_<session>`) so the stream route can find the session's Durable Object.
