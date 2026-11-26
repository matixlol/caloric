import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(NativeAuth.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @State private var goal = "2500"
    @State private var ratios = UserSettings()
    @State private var confirmSignOut = false
    @State private var signingOut = false
    @State private var error: String?
    private var edited: UserSettings { goals(ratios) }
    private func goals(_ split: UserSettings) -> UserSettings {
        var settings = split
        settings.calorieGoal = Int(goal) ?? 0
        return settings
    }
    var body: some View {
      NavigationStack {
        Form {
            Section {
                HStack {
                    Text("Daily Calories")
                    Spacer()
                    TextField("2500", text: $goal).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                        .monospacedDigit().foregroundStyle(.secondary).frame(maxWidth: 120).accessibilityLabel("Daily calorie goal")
                }
            } header: { Text("Goals") } footer: {
                if !edited.isValid { Text("Daily calorie goal must be between 100 and 10000.").foregroundStyle(.red) }
            }
            Section {
                MacroRatioSlider(settings: $ratios) { live in
                    let goals = goals(live)
                    HStack(spacing: 10) {
                        legend("Protein \(goals.proteinGoal)g", Theme.protein)
                        Spacer(minLength: 0)
                        legend("Carbs \(goals.carbsGoal)g", Theme.carbs)
                        Spacer(minLength: 0)
                        legend("Fat \(goals.fatGoal)g", Theme.fat)
                    }.minimumScaleFactor(0.75).lineLimit(1)
                }.padding(.vertical, 6)
            } header: { Text("Macro Ratios") } footer: { Text("Drag the handles to split your daily calories between protein, carbs and fat.") }
            FriendsSettingsView()
            Section {
                LabeledContent("Signed in as") {
                    Text(AppConfiguration.uiTesting ? "preview@caloric.app" : auth.user?.email ?? "").lineLimit(1).truncationMode(.middle)
                }
                LabeledContent("Cloud Sync") {
                    HStack(spacing: 6) {
                        Circle().fill(syncColor).frame(width: 8, height: 8)
                        Text(syncLabel)
                    }.accessibilityElement(children: .combine).accessibilityIdentifier("sync-status")
                }
                LabeledContent("Last Synced") {
                    if let date = store.lastSyncedAt { Text(date, style: .relative) } else { Text("Never") }
                }
                Button { Task { await store.synchronize() } } label: {
                    HStack {
                        Label("Sync Now", systemImage: "arrow.triangle.2.circlepath")
                        Spacer()
                        if store.isSyncing { ProgressView() }
                    }
                }.formAction().disabled(store.isSyncing)
                Button(role: .destructive) { confirmSignOut = true } label: {
                    Text(signingOut ? "Signing Out..." : "Sign Out")
                }.formAction(.red).disabled(signingOut)
            } header: { Text("Account") } footer: {
                if let message = error ?? store.syncError ?? store.error { Text(message).foregroundStyle(error != nil || store.syncError != nil ? .red : .secondary) }
            }
            Section {} footer: {
                Text(versionText).font(.caption2).foregroundStyle(.tertiary)
                    .frame(maxWidth: .infinity)
                    .accessibilityIdentifier("settings-version")
            }
        }
            .formStyle(.grouped).tint(Theme.tint).scrollDismissesKeyboard(.interactively)
            .navigationTitle("Settings").navigationBarTitleDisplayMode(.large)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.accessibilityLabel("Close Settings") } }
            .onAppear { load() }
            .onChange(of: store.settings) { previous, _ in if edited == previous { load() } }
            .task(id: edited) {
                guard edited.isValid, edited != store.settings else { return }
                do { try await Task.sleep(for: .milliseconds(200)); try store.saveSettings(edited) }
                catch is CancellationError { }
                catch { self.error = error.localizedDescription }
            }
            .confirmationDialog("Sign out?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign Out", role: .destructive) {
                    signingOut = true
                    Task {
                        defer { signingOut = false }
                        do { try await auth.signOut() }
                        catch { self.error = String(localized: "Could not sign out. Try again.") }
                    }
                }
            } message: { Text("You will need to sign in again to access your account.") }
      }
    }
    private var versionText: String {
        let info = Bundle.main.infoDictionary
        return "caloric \(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
    }
    private var syncColor: Color { store.isSyncing ? Theme.tint : store.syncError != nil ? .red : store.dirty || store.lastSyncedAt == nil ? Theme.carbs : .green }
    private func load() { goal = "\(store.settings.calorieGoal)"; ratios = store.settings }
    private var syncLabel: String {
        store.isSyncing ? String(localized: "Syncing") : store.syncError != nil ? String(localized: "Sync Failed")
            : store.dirty ? String(localized: "Pending") : store.lastSyncedAt != nil ? String(localized: "Synced") : String(localized: "Not Synced")
    }
    private func legend(_ text: LocalizedStringKey, _ color: Color) -> some View {
        HStack(spacing: 5) { Circle().fill(color).frame(width: 8, height: 8); Text(text).font(.footnote.weight(.semibold)).monospacedDigit().foregroundStyle(.secondary) }
    }
}

private struct FormAction: ViewModifier {
    @Environment(\.isEnabled) private var isEnabled
    let color: Color
    func body(content: Content) -> some View { content.foregroundStyle(isEnabled ? color : Color(uiColor: .tertiaryLabel)) }
}

extension View {
    /// The root view forces a label-colored foreground, so Form buttons need their tint applied explicitly.
    func formAction(_ color: Color = Theme.tint) -> some View { modifier(FormAction(color: color)) }
}
