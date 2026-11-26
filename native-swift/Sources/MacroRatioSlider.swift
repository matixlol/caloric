import SwiftUI

/// Two-handle protein / carbs / fat split bar.
///
/// Drag state lives in this leaf view only: the handle follows the finger continuously, the bar and the
/// `legend` render from the live split, and `settings` (the parent's state) is written once, when the drag ends.
/// Writing the binding on every tick re-rendered the whole Settings form or food search screen and restarted
/// Settings' save task (SQLite write, widget reload and sync on any pause), which made scrubbing lag.
struct MacroRatioSlider<Legend: View>: View {
    @Binding var settings: UserSettings
    var spacing: CGFloat = 14
    @ViewBuilder var legend: (UserSettings) -> Legend
    @GestureState private var drag: Drag?

    private struct Drag: Equatable {
        var first: Bool
        /// Continuous handle position in percent; the split uses its rounded value.
        var position: Double
    }

    var body: some View {
        let live = drag.map { settings.splitting(at: Int($0.position.rounded()), first: $0.first) } ?? settings
        VStack(alignment: .leading, spacing: spacing) {
            legend(live)
            bar(live)
        }
    }

    private func bar(_ live: UserSettings) -> some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let a = handlePosition(first: true, live), b = handlePosition(first: false, live)
            ZStack(alignment: .leading) {
                MacroRatioBarCanvas(first: a, second: b, protein: live.macroProteinPct, carbs: live.macroCarbsPct, fat: live.macroFatPct)
                    .accessibilityHidden(true)
                handle(first: true, split: live.macroProteinPct, position: a, width: width)
                handle(first: false, split: live.macroProteinPct + live.macroCarbsPct, position: b, width: width)
            }.coordinateSpace(name: "macro-ratio")
        }.frame(height: 52)
    }

    /// Where a handle is drawn: the finger's continuous position while it is dragged, clamped like the split.
    private func handlePosition(first: Bool, _ live: UserSettings) -> Double {
        let committed = Double(first ? live.macroProteinPct : live.macroProteinPct + live.macroCarbsPct)
        guard let drag, drag.first == first else { return committed }
        return first ? max(0, min(Double(live.macroProteinPct + live.macroCarbsPct), drag.position))
            : max(Double(live.macroProteinPct), min(100, drag.position))
    }

    private func committedSplit(first: Bool) -> Int {
        first ? settings.macroProteinPct : settings.macroProteinPct + settings.macroCarbsPct
    }

    private func handle(first: Bool, split: Int, position: Double, width: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 7).fill(.white).frame(width: 24, height: 44)
            .overlay(Capsule().fill(Color.gray.opacity(0.6)).frame(width: 3, height: 20))
            .shadow(color: .black.opacity(0.2), radius: 3, y: 1).frame(width: 44, height: 52)
            .contentShape(Rectangle())
            .offset(x: width * position / 100 - 22)
            .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .named("macro-ratio"))
                .updating($drag) { value, state, _ in
                    // `settings` is not written until the drag ends, so it still holds the split the drag started from.
                    state = Drag(first: first, position: Double(committedSplit(first: first)) + value.translation.width / max(1, width) * 100)
                }
                .onEnded { value in
                    let moved = Int((value.translation.width / max(1, width) * 100).rounded())
                    let next = settings.splitting(at: committedSplit(first: first) + moved, first: first)
                    if next != settings { settings = next }
                })
            .accessibilityElement().accessibilityLabel(first ? "Adjust protein and carbs split" : "Adjust carbs and fat split")
            .accessibilityValue("\(split) percent").accessibilityAdjustableAction { direction in
                settings = settings.splitting(at: split + (direction == .increment ? 1 : -1), first: first)
            }
    }
}

extension UserSettings {
    /// Moves the protein / carbs divider (`first`) or the carbs / fat divider to `value` percent, clamped
    /// between its neighbors; the macro percentages keep adding up to 100.
    func splitting(at value: Int, first: Bool) -> UserSettings {
        var settings = self
        let splitB = macroProteinPct + macroCarbsPct
        if first {
            settings.macroProteinPct = max(0, min(splitB, value))
            settings.macroCarbsPct = splitB - settings.macroProteinPct
        } else {
            let next = max(macroProteinPct, min(100, value))
            settings.macroCarbsPct = next - macroProteinPct
            settings.macroFatPct = 100 - next
        }
        return settings
    }
}

/// Segments, grid ticks and percentage labels drawn in one pass, so a drag frame does no view layout.
private struct MacroRatioBarCanvas: View, Equatable {
    let first: Double
    let second: Double
    let protein: Int
    let carbs: Int
    let fat: Int

    var body: some View {
        Canvas { context, size in
            let x1 = size.width * first / 100, x2 = size.width * second / 100
            context.clip(to: Path(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 10))
            let segments = [
                (CGRect(x: 0, y: 0, width: x1, height: size.height), Theme.protein, Color.white, protein),
                (CGRect(x: x1, y: 0, width: x2 - x1, height: size.height), Theme.carbs, BrandPalette.ink, carbs),
                (CGRect(x: x2, y: 0, width: size.width - x2, height: size.height), Theme.fat, Color.white, fat),
            ]
            for (rect, color, _, _) in segments { context.fill(Path(rect), with: .color(color)) }
            var ticks = Path()
            for tick in 1..<10 { ticks.addRect(CGRect(x: size.width * Double(tick) / 10, y: 0, width: 1, height: size.height)) }
            context.fill(ticks, with: .color(.white.opacity(0.18)))
            for (rect, _, textColor, value) in segments where rect.width >= 8 {
                let text = context.resolve(Text(verbatim: "\(value)%").font(.system(size: 16, weight: .bold)).foregroundStyle(textColor))
                let measured = text.measure(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: size.height))
                // Same as the old `minimumScaleFactor(0.5)`: shrink to fit, then clip to the segment.
                let scale = max(0.5, min(1, rect.width / max(1, measured.width)))
                var segment = context
                segment.clip(to: Path(rect))
                segment.translateBy(x: rect.midX, y: rect.midY)
                segment.scaleBy(x: scale, y: scale)
                segment.draw(text, at: .zero, anchor: .center)
            }
        }
    }
}
