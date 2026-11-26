import SwiftUI

enum QuickCalories {
    static let values = stride(from: 50.0, through: 600.0, by: 50).map { $0 }
    static func picked(_ translation: CGFloat, values: [Double] = values) -> Double? {
        let delta = -translation - 54
        guard delta >= 0, !values.isEmpty else { return nil }
        return values[min(values.count - 1, Int((delta / 25).rounded()))]
    }
    static func food(_ calories: Double, split: UserSettings) -> SearchFood {
        SearchFood(id: "quick", canonicalKey: "quick", source: "manual", sourceLabel: "", name: QuickAdd.storedName, serving: QuickAdd.storedServing, nutrition: QuickAdd.nutrition(calories: calories, split: split))
    }
}

struct SlideValuePicker: View {
    let values: [Double]
    let selection: Double?
    let calories: Bool
    var body: some View {
        VStack(spacing: 3) {
            Text(selection.map { calories ? "\(Int($0)) kcal" : "\(Portion.mixed($0))×" } ?? "—").font(.headline).foregroundStyle(Theme.tint).padding(.bottom, 5)
            ForEach(values.reversed(), id: \.self) { value in
                HStack { Text(calories ? "\(Int(value))" : Portion.mixed(value)).font(.caption).monospacedDigit().frame(width: 45, alignment: .trailing); RoundedRectangle(cornerRadius: 4).fill(selection == value ? Theme.tint : Theme.input).frame(width: 20, height: !calories && value.rounded() == value ? 35 : 20) }
            }
        }.padding(12).background(Theme.card, in: RoundedRectangle(cornerRadius: 14)).shadow(radius: 12, y: 5)
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct QuickAddFields: View {
    @Binding var calories: String
    @Binding var split: UserSettings
    var body: some View {
        let kcal = QuickAdd.calories(calories) ?? 0
        VStack(alignment: .leading, spacing: 10) {
            Text("Quick add").font(.headline)
            VStack(alignment: .leading, spacing: 5) {
                Text("Calories").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                TextField("250", text: $calories).keyboardType(.decimalPad).font(.title2.bold()).padding(10).background(Theme.input, in: RoundedRectangle(cornerRadius: 10)).accessibilityLabel("Quick add calories")
            }
            MacroRatioSlider(settings: $split, spacing: 10) { split in
                HStack(spacing: 10) {
                    legend("Protein", id: "protein", QuickAdd.grams(kcal, percent: split.macroProteinPct, kcalPerGram: 4), Theme.protein)
                    Spacer(minLength: 0)
                    legend("Carbs", id: "carbs", QuickAdd.grams(kcal, percent: split.macroCarbsPct, kcalPerGram: 4), Theme.carbs)
                    Spacer(minLength: 0)
                    legend("Fat", id: "fat", QuickAdd.grams(kcal, percent: split.macroFatPct, kcalPerGram: 9), Theme.fat)
                }.minimumScaleFactor(0.75).lineLimit(1).padding(.top, 4)
            }
        }
    }
    private func legend(_ title: LocalizedStringKey, id: String, _ grams: Double, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            (Text(title) + Text(verbatim: " \(Int(grams.rounded()))g")).font(.system(size: 13, weight: .semibold)).monospacedDigit().foregroundStyle(.secondary)
        }.accessibilityElement(children: .combine).accessibilityIdentifier("Quick add \(id)")
    }
}

struct HoldSlideButton: View {
    let title: Text
    let enabled: Bool
    var secondary = false
    let values: [Double]
    @Binding var selection: Double?
    let tapped: () -> Void
    let committed: (Double) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var picking = false
    @State private var endedAt = -Double.infinity
    private var calories: Bool { (values.first ?? 0) >= 50 }
    var body: some View {
        Button {
            guard enabled, ProcessInfo.processInfo.systemUptime - endedAt > 0.4 else { return }; tapped()
        } label: {
            title.font(.headline).lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity).padding(.vertical, 6)
        }.nativeActionStyle(prominent: !secondary).controlSize(.large).tint(Theme.tint).foregroundStyle(secondary ? Theme.tint : Theme.onTint).disabled(!enabled)
            .simultaneousGesture(LongPressGesture(minimumDuration: 0.26, maximumDistance: 30).sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
                .onChanged { value in
                    guard enabled else { return }
                    switch value {
                    case let .second(true, drag):
                        start(); guard let drag else { return }
                        let next = picked(drag.translation.height)
                        if next != selection { selection = next; if next != nil { UISelectionFeedbackGenerator().selectionChanged() } }
                    default: break
                    }
                }.onEnded { value in
                    guard picking else { return }
                    if case let .second(true, drag?) = value { selection = picked(drag.translation.height) }
                    let selected = selection; picking = false; selection = nil; endedAt = ProcessInfo.processInfo.systemUptime
                    if let selected { committed(selected) }
                })
            .overlay(alignment: secondary ? .bottomTrailing : .bottomLeading) {
                if picking {
                    SlideValuePicker(values: values, selection: selection, calories: calories).holdFocus().offset(y: -60)
                }
            }.holdFocus(picking, cornerRadius: 24).accessibilityValue(picking ? (calories ? String(localized: "Choosing calories") : String(localized: "Choosing portion")) : "")
            .onChange(of: scenePhase) { _, phase in if phase != .active { picking = false; selection = nil } }
            .onChange(of: enabled) { _, enabled in if !enabled { picking = false; selection = nil } }
            .onDisappear { picking = false; selection = nil }
    }
    private func start() {
        guard !picking else { return }; picking = true; selection = nil
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
    private func picked(_ translation: CGFloat) -> Double? {
        let delta = -translation - 54
        guard delta >= 0, !values.isEmpty else { return nil }
        if calories { return QuickCalories.picked(translation, values: values) }
        var offsets = [0.0]
        for i in 1..<values.count { offsets.append(offsets[i - 1] + 25 * ((values[i - 1].rounded() == values[i - 1] ? 2.0 : 1.0) + (values[i].rounded() == values[i] ? 2.0 : 1.0)) / 2) }
        let index = offsets.indices.min { abs(offsets[$0] - delta) < abs(offsets[$1] - delta) } ?? 0
        return values[index]
    }
}
