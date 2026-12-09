# Caloric

Calorie and macro tracker that gets out of your way.

- `mobile/`: Expo app (op-sqlite, local-first)
- `native-swift/`: standalone SwiftUI app, shipped via TestFlight ([README](native-swift/README.md))
- `worker/`: production API and web app, a Cloudflare Worker on D1 at `backend.caloric.mati.lol` / `caloric.mati.lol` ([README](worker/README.md))
- `backend/`: original Bun + Postgres server; still the source of the web client (`backend/web`) and used for local runs
- `data-model/`: shared schemas

Auth is Better Auth (email code + password), configured server-side; clients only need the backend URL (`EXPO_PUBLIC_BACKEND_URL`, defaults to production).

Canonical repo: `matixlol/caloric`. Run `python3 native-swift/scripts/setup-repository.py` after cloning.

`mobile/scripts/export_myfitnesspal.py` exports a MyFitnessPal account using browser cookies (`uv run mobile/scripts/export_myfitnesspal.py --help`).
