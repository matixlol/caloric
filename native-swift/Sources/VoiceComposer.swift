import SwiftUI

struct VoiceComposer<Leading: View, Accessory: View>: View {
    @Binding var input: String
    @Bindable var voice: VoiceRecorder
    var focus: FocusState<Bool>.Binding
    let disabled: Bool
    let sendText: () -> Void
    let sendVoice: (URL, String) -> Void
    let glassNamespace: Namespace.ID
    /// Pending attachments allow sending without text (next assistant only).
    var hasAttachments = false
    var sendEnabled = true
    var placeholder: LocalizedStringKey = "Message the food assistant"
    /// When set, the field is a button that opens the full assistant instead of taking text in place.
    var openField: (() -> Void)? = nil
    @ViewBuilder var leading: () -> Leading
    @ViewBuilder var accessory: () -> Accessory
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var holding = false
    @State private var locked = false
    @State private var lockProgress: CGFloat = 0
    @State private var cancelProgress: CGFloat = 0
    @State private var touchHaptic = UIImpactFeedbackGenerator(style: .light)
    @State private var lockHaptic = UINotificationFeedbackGenerator()
    private var active: Bool { holding || voice.recording || voice.starting }
    private var hasText: Bool { !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var cancelling: Bool { cancelProgress >= 1 && !locked }

    var body: some View {
        VStack(spacing: 8) {
            accessory()
            HStack(alignment: .bottom, spacing: 10) {
                if !active { leading().glassMaterializes().transition(.opacity) }
                if active { recordingCard.transition(.opacity) }
                else if let openField { fieldButton(openField) }
                else {
                    TextField(placeholder, text: $input, axis: .vertical)
                        .lineLimit(1...5).font(.body).textFieldStyle(.plain).focused(focus).disabled(disabled)
                        .submitLabel(.send).onSubmit { if !disabled && sendEnabled { sendText() } }
                        .padding(.horizontal, 18).padding(.vertical, 12).frame(minHeight: 48)
                        .caloricGlass(in: RoundedRectangle(cornerRadius: 26), interactive: true)
                        .glassIdentity("composer", in: glassNamespace)
                        .accessibilityIdentifier("ai-composer")
                        .onChange(of: input) { _, value in if value.count > 600 { input = String(value.prefix(600)) } }
                }
                // The microphone keeps one structural position so a hold that changes the layout
                // (photos attached, recording starts) never recreates its touch view mid-gesture.
                if hasText && !active {
                    actionButton("paperplane.fill", label: "Send message", color: Theme.tint, action: sendText).disabled(disabled || !sendEnabled)
                }
                if active || !hasText {
                    if locked && voice.recording {
                        actionButton("paperplane.fill", label: "Send voice message", color: Theme.tint) { finish(cancelled: false) }
                    } else { microphone }
                }
                if hasAttachments && !hasText && !active {
                    // Photos can go with a typed note, a voice note, or on their own.
                    actionButton("paperplane.fill", label: "Send message", color: Theme.tint, glassID: "composer-send", action: sendText)
                        .disabled(disabled || !sendEnabled)
                }
            }
            if let error = voice.error {
                Text(error).font(.system(size: 12)).foregroundStyle(.red).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.86), value: active)
            .animation(reduceMotion ? nil : .spring(response: 0.25, dampingFraction: 0.8), value: locked)
            .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: input.isEmpty)
            .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: hasAttachments)
            .onChange(of: voice.recording) { _, recording in
                if !recording && !voice.starting { reset() }
            }
            .onChange(of: voice.starting) { _, starting in if !starting && !voice.recording { reset() } }
            .onChange(of: scenePhase) { _, phase in if phase != .active { finish(cancelled: true) } }
            .onAppear { touchHaptic.prepare() }
            .onDisappear { finish(cancelled: true) }
    }

    private var recordingCard: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 7) {
                if !voice.recording { ProgressView().controlSize(.small) }
                else {
                    TimelineView(.animation(minimumInterval: 0.05, paused: reduceMotion)) { context in
                        Circle().fill(cancelling ? Color.secondary : Color.red).frame(width: 8, height: 8)
                            .opacity(reduceMotion ? 1 : 0.55 + 0.45 * abs(sin(context.date.timeIntervalSinceReferenceDate * 3)))
                    }.frame(width: 8, height: 8).accessibilityHidden(true)
                }
                Text(!voice.recording ? String(localized: "Preparing microphone…") : cancelling ? String(localized: "Cancelling") : locked ? String(localized: "Recording locked") : String(localized: "Recording"))
                    .font(.system(size: 12, weight: .semibold)).lineLimit(1)
                Spacer(minLength: 0)
                RecordingDuration(voice: voice)
            }
            RecordingLevels(voice: voice, cancelling: cancelling)
            if locked {
                HStack {
                    Button { finish(cancelled: true) } label: { Label("Discard", systemImage: "trash") }
                        .buttonStyle(.borderless).font(.subheadline.weight(.semibold)).tint(.red).accessibilityLabel("Cancel voice recording")
                    Spacer()
                }.frame(minHeight: 24)
            } else {
                HStack(spacing: 4) {
                    Image(systemName: cancelling ? "trash" : "chevron.left")
                    Spacer(minLength: 0)
                }.font(.system(size: 12)).foregroundStyle(cancelling ? Color.red : Color.secondary)
                    .offset(x: -min(cancelProgress, 1) * 8).frame(minHeight: 24)
            }
        }.padding(12).frame(maxWidth: .infinity)
            .caloricGlass(in: RoundedRectangle(cornerRadius: 26))
            .glassIdentity("composer", in: glassNamespace)
            .holdFocus(active, cornerRadius: 26)
            .accessibilityIdentifier("voice-recording-card")
    }

    private var microphone: some View {
        Image(systemName: active ? "mic.fill" : "mic").font(.system(size: 22))
            .frame(width: 48, height: 48).foregroundStyle(active ? .white : .primary)
            .caloricGlass(in: Circle(), tint: active ? .red : nil, interactive: true)
            .glassIdentity("composer-action", in: glassNamespace)
            .holdFocus(active, cornerRadius: 24)
            .scaleEffect(active && !reduceMotion ? 1.06 : 1)
            .offset(x: active ? -min(cancelProgress, 1) * 14 : 0, y: active ? -min(lockProgress, 1) * 8 : 0)
            .overlay(alignment: .bottom) {
                if active && !locked {
                    VStack(spacing: 4) {
                        Image(systemName: "lock.open.fill").font(.system(size: 16))
                        ZStack(alignment: .bottom) {
                            Capsule().fill(Color.secondary.opacity(0.15)).frame(width: 4, height: 26)
                            Capsule().fill(.red).frame(width: 4, height: max(3, 26 * lockProgress))
                        }
                        Image(systemName: "chevron.up").font(.system(size: 11, weight: .bold))
                    }.foregroundStyle(.red).frame(width: 54).padding(.vertical, 8)
                        .caloricGlass(in: Capsule()).glassMaterializes()
                        .holdFocus(cornerRadius: 27)
                        .offset(y: -68).allowsHitTesting(false)
                        .transition(.opacity.combined(with: .offset(y: 16))).accessibilityHidden(true)
                }
            }
            .overlay {
                VoiceTouchControl(enabled: !disabled, began: beginRecording, moved: moveRecording) { interrupted in
                    holding = false
                    if !locked { finish(cancelled: interrupted || cancelling) }
                }.accessibilityHidden(true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Record voice message").accessibilityIdentifier("voice-microphone")
            .accessibilityHint("Hold to record. Release to send. Slide up to lock or left to cancel.")
            .accessibilityAddTraits(.isButton).accessibilityAction {
                guard !disabled else { return }
                focus.wrappedValue = false
                Task { await voice.start(); if voice.recording { locked = true } }
            }.opacity(disabled ? 0.5 : 1)
    }

    private func actionButton(_ image: String, label: LocalizedStringKey, color: Color, glassID: String = "composer-action", action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: image).font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.onTint).frame(width: 24, height: 24) }
            .nativeActionStyle(prominent: true, shape: .circle).controlSize(.large).tint(color)
            .glassIdentity(glassID, in: glassNamespace).accessibilityLabel(label)
            .holdFocus(active, cornerRadius: 26)
    }

    private func fieldButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            (hasText ? Text(verbatim: input) : Text(placeholder)).font(.body).lineLimit(1)
                .foregroundStyle(hasText ? Theme.label : Color.secondary.opacity(0.8))
                .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                .padding(.horizontal, 18).padding(.vertical, 12)
                .contentShape(RoundedRectangle(cornerRadius: 26))
        }.buttonStyle(.plain)
            .caloricGlass(in: RoundedRectangle(cornerRadius: 26), interactive: true)
            .glassIdentity("composer", in: glassNamespace)
            .disabled(disabled && !hasText)
            .accessibilityLabel(hasText ? Text("Draft: \(input)") : Text(placeholder)).accessibilityHint("Opens the food assistant")
            .accessibilityIdentifier("ai-composer")
    }

    private func beginRecording() {
        guard !disabled, !locked, !active else { return }
        PerformanceLog.mark("voice touch down")
        voice.resetMeter()
        holding = true; focus.wrappedValue = false; cancelProgress = 0; lockProgress = 0
        touchHaptic.impactOccurred(); touchHaptic.prepare()
        lockHaptic.prepare()
        Task { guard holding || locked else { return }; await voice.start() }
    }
    private func moveRecording(_ translation: CGSize) {
        guard holding, !locked else { return }
        cancelProgress = min(1, max(0, -translation.width / 82))
        lockProgress = min(1, max(0, -translation.height / 54))
        if cancelProgress >= 1 {
            finish(cancelled: true)
        } else if lockProgress >= 1 {
            locked = true; holding = false; cancelProgress = 0
            lockHaptic.notificationOccurred(.success)
        }
    }

    private func finish(cancelled: Bool) {
        let duration = voice.duration
        let send = sendVoice
        voice.stop(cancelled: cancelled) { audio in send(audio, duration) }
        reset()
    }
    private func reset() { holding = false; locked = false; cancelProgress = 0; lockProgress = 0 }
}

extension VoiceComposer where Leading == EmptyView, Accessory == EmptyView {
    init(input: Binding<String>, voice: VoiceRecorder, focus: FocusState<Bool>.Binding, disabled: Bool,
         sendText: @escaping () -> Void, sendVoice: @escaping (URL, String) -> Void, glassNamespace: Namespace.ID) {
        self.init(input: input, voice: voice, focus: focus, disabled: disabled, sendText: sendText, sendVoice: sendVoice,
                  glassNamespace: glassNamespace, leading: { EmptyView() }, accessory: { EmptyView() })
    }
}

/// The meter updates ~15 times a second; only these small views observe it, so the composer,
/// its glass and the screen-wide hold-focus overlay are not re-evaluated on every level change.
private struct RecordingDuration: View {
    let voice: VoiceRecorder
    var body: some View {
        Text(voice.duration).font(.system(size: 14, weight: .semibold)).monospacedDigit()
            .accessibilityLabel("Recording duration \(voice.duration)")
    }
}

private struct RecordingLevels: View {
    let voice: VoiceRecorder
    let cancelling: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        HStack(spacing: 3) {
            ForEach(voice.levels.indices, id: \.self) { index in
                Capsule().fill(cancelling ? Color.secondary : Theme.tint)
                    .frame(maxWidth: .infinity).frame(height: 5 + voice.levels[index] * 27)
            }
        }.frame(height: 32).animation(reduceMotion ? nil : .linear(duration: 0.065), value: voice.levels).accessibilityHidden(true)
    }
}
