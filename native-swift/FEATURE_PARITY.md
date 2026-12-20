# Feature parity with `mobile/`

Everything in the Expo app is ported. Swift-only extras and deliberate differences:

| Area | Notes |
| --- | --- |
| Assistant | Native sheet (compact → half → full), photos (library, camera, paste, drag and drop; ≤4, JPEG ≤8 MB, sent as multipart `image`), one card to approve every suggestion. `ai/session` sends only `recentLogs`. Sends hold background time until the server's `turn` frame; unsent messages show Retry |
| Search | MFP-verified foods show a seal (optional `verified` field; Expo ignores it) |
| Quick add | Macro split slider instead of gram fields; hold-and-slide pickers log calories only |
| Meal + button | Hold up for quick calories, hold down for barcode scanning |
| Siri / Shortcuts | App Intents for logging food, quick add and asking for totals; writes go through the live store or the account's SQLite database |
| Localization | `es-AR` with an `es` fallback; synced values (meal names, `Quick add` markers) stay English |
| Platform | Liquid Glass on iOS 26 (material fallback on 17–25), widgets, daily iCloud backups, no pull to refresh, no Settings Updates section |

Not verifiable in the simulator: camera optics and torch, real microphone capture, Siri phrases, installed widgets, iCloud. Check these on TestFlight.
