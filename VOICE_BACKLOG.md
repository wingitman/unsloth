# Studio voice backlog

Issue drafts for `wingitman/unsloth` only. Work branch: [feat/studio-hands-free-voice](https://github.com/wingitman/unsloth/tree/feat/studio-hands-free-voice). Keep this planning file out of upstream PRs. Each section is one issue. Check for an existing issue before filing.

## Studio voice: detect the end of a spoken turn

In progress. Provide opt-in turn detection independent of the recorder's shorter transcription chunk boundaries. No new audio stream or model dependency.

- [ ] Use raw microphone levels and elapsed time. Start at 1.5 seconds of silence after sustained speech. Ignore initial silence and isolated noise.
- [ ] Reset on pause, missing samples, Stop and session changes. A turn ends only once.
- [ ] Test timing boundaries and lifecycle with deterministic frames.

## Studio voice: send one local dictation turn after silence

Depends on turn detection. Keep manual dictation the default. Start with a Talk once action.

- [ ] Add accessible, localized opt-in controls for model dictation and silence duration. Persist preferences but never microphone activation.
- [ ] Finalize STT before sending through the active Studio composer. Preserve agent tools, confirmation prompts and history. No browser automation, API key or separate chat client.
- [ ] Reject empty, failed, stale and edited turns. Never auto-send drafts, attachments or queued prompts. Test Stop, thread switches, model unload and permission denial.

## Studio voice: speak the reply and resume listening

Depends on single-turn sending. Review [upstream voice mode](https://github.com/unslothai/unsloth/pull/12384) before integrating; avoid a competing loop.

- [ ] Add opt-in Continuous mode. Use Studio's selected STT/TTS engines and existing speed settings; don't set shared voice defaults.
- [ ] Read the corresponding assistant reply exactly once. Suppress microphone feedback during playback. Resume only after playback completes, not during tool calls or approvals.
- [ ] Verify two complete turns, cancellation, playback failure and a text-only response. Never fall back to remote processing in a local-only session.

## Studio voice: add configurable wake phrases and Hybrid mode

Depends on the conversation loop. Revisit the prototype policy on `feat/studio-voice-conversation`. Do not hard-code personal phrases.

- [ ] Match whole leading phrases and strip only the matched prefix. Wake only requires a phrase every turn. Hybrid accepts a standalone wake without sending and allows follow-ups for an adjustable window (initially 30 s after playback).
- [ ] Restrict standby transcription to verified local processing. Explain the microphone is active; discard rejected audio and transcripts before logging, display, history or submission.
- [ ] Test overlapping phrases, punctuation, non-English input, timeout, stale callbacks and cross-thread isolation.

## Studio voice: keep listening controls visible when the panel is hidden

Depends on the conversation loop. Hide must not mean Stop.

- [ ] Show an accessible microphone indicator, status and Stop action in the active chat even with the panel collapsed.
- [ ] Stop releases media tracks, cancels playback and invalidates pending callbacks. Leaving the active chat must not send into a different thread.
- [ ] Verify keyboard use and microphone release on Linux desktop, including denial and device removal.

## Studio voice: support multilingual local conversations

Follow-up. Reuse Studio language settings and discover model capabilities instead of maintaining a personal list of voices.

- [ ] Allow compatible local STT and TTS language selection. Warn about incompatible or English-only models rather than silently switching providers.
- [ ] Check English, Japanese (including kana) and Italian with compatible installed models. Ensure wake matching does not corrupt script or punctuation.

## Studio voice: optional provider-supported voice blends

Deferred. Not required for hands-free chat. Separate change only after verifying engine support.

- [ ] Discover blend support and compatible voices from the provider. Hide unavailable controls and leave ordinary voice selection unchanged.
- [ ] Let users preview, adjust normalized weights and save personal presets. No hard-coded Kokoro voices, user presets or global speed overrides.
- [ ] Test unsupported engines, model changes, unavailable voices and single-voice compatibility.
