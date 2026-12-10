import SwiftUI

/// Quick Voice & Prompt screen with Digital Crown scroll.
struct VoicePromptView: View {
    @State private var promptText = ""
    @State private var isRecording = false
    @State private var lastTranscript = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Button {
                        toggleRecording()
                    } label: {
                        ZStack {
                            Circle()
                                .fill(isRecording ? Color.red : Color.blue)
                                .frame(width: 72, height: 72)
                            Image(systemName: isRecording ? "stop.fill" : "mic.fill")
                                .font(.title)
                                .foregroundStyle(.white)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRecording ? "Stop recording" : "Start voice input")

                    Text(isRecording ? "Listening…" : "Tap mic to speak")
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    if !lastTranscript.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Last prompt")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text(lastTranscript)
                                .font(.body)
                                .padding(10)
                                .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    TextField("Type a prompt", text: $promptText, axis: .vertical)
                        .textFieldStyle(.plain)
                        .padding(10)
                        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                        .lineLimit(3...6)

                    Button("Send") {
                        sendPrompt()
                    }
                    .disabled(promptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && lastTranscript.isEmpty)
                    .buttonStyle(.borderedProminent)
                }
                .padding(.horizontal)
                .padding(.top, 8)
            }
            .navigationTitle("Voice")
        }
    }

    private func toggleRecording() {
        isRecording.toggle()
        if !isRecording {
            // Placeholder transcript for MVP; real STT wired later.
            lastTranscript = "Run the iOS build and approve the pending PR."
        }
    }

    private func sendPrompt() {
        let text = promptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? lastTranscript
            : promptText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        lastTranscript = text
        promptText = ""
        isRecording = false
    }
}