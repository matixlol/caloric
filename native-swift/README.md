# caloric (Swift)

Standalone SwiftUI port of `mobile/`. iOS 17+, Xcode 26.6, no external packages. Bundle `lol.mati.caloric.swift`, team `BQ7842UUHJ`, App Store Connect app `6820093147`. Target names, bundle IDs, URL schemes, App Group (`group.lol.mati.caloric.swift`) and iCloud container (`iCloud.lol.mati.caloric.swift`) must not change: they hold installed users' data. Feature status: [FEATURE_PARITY.md](FEATURE_PARITY.md).

## Build and test

```sh
cd native-swift
python3 scripts/configure.py        # writes Config/Local.xcconfig (CALORIC_BACKEND_URL, APPLE_TEAM_ID override)
ruby scripts/generate-project.rb    # after adding files
xcodebuild -project CaloricSwift.xcodeproj -scheme CaloricSwift \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -parallel-testing-enabled NO test
```

Production integration tests are opt-in (`CALORIC_LIVE_AUTH_FILE`, `CALORIC_LIVE_SOCIAL_FILE`) and only mutate temporary `caloric-swift-check-…@verification.invalid` accounts. Camera, microphone, widgets and iCloud need a device.

After adding UI text, build and run `python3 scripts/check-localization.py --build-dir <derivedData> --sync`, then translate the new keys (`es-AR` and `es`; the check fails until both exist).

## TestFlight

```sh
BUILD_NUMBER=<n> bash scripts/testflight.sh
```

Credentials live outside the repo in `~/.config/caloric/` (`apple.json`, `signing.json`). Without `signing.json` the script signs automatically with the API key from `ASC_KEY_PATH` / `ASC_KEY_ID` / `ASC_ISSUER_ID` (in 1Password, Personal Infra, "App Store Connect API key (96U7D338NT)"). To finish an already uploaded build: `node scripts/finish-testflight.mjs <n>`.
