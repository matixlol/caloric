# Performance

Measure with `PerformanceLog` marks (`xcrun simctl spawn booted log show --predicate 'subsystem == "lol.mati.caloric.swift" AND category == "performance"'`), `-perf-hitches` for main-thread gaps over 1.5 frames, and `testHomeScrollPerformance`. Simulator numbers are workload evidence only; check frame delivery on a device with Instruments' Animation Hitches.

Rules that came out of past fixes:

- Launch never waits on the network: a cached account opens straight to its local diary and revalidates the session in the background.
- Syncs write and publish only changed rows; JSON decodes off the main thread; foreground/reachability refreshes skip work in flight or under 10 s old.
- Don't publish scroll offsets or row frames into SwiftUI state. `DiaryGeometry` reads native view geometry only while dragging.
- Audio recorder start/stop run on the audio queue; the category and encoder are pre-warmed after launch.
- Continuous gestures (the macro slider) keep state in `@GestureState` and write the binding once on release.
