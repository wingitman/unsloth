# Wake phrases for Studio chat — fork integration plan

**Status: design, not an enabled microphone feature.** Baseline: `0503d3948`. The existing dictation send checks and completed-reply reader are not an always-listening loop. [Upstream #12384](https://github.com/unslothai/unsloth/pull/12384) at `7da2ce028` already supplies that loop, including speech detection, submission through the active chat runtime, playback and a collapsible panel. Extend it rather than shipping a second chat client. [#14084](https://github.com/unslothai/unsloth/pull/14084) and [#17069](https://github.com/unslothai/unsloth/pull/17069) are separate, optional changes.

## First change: transcript activation policy

Keep this independent of React, microphones and timers. Use a monotonic clock. The caller owns a single session for one active composer, not a global open-mic flag.

| Mode | First turn | Follow-up |
| --- | --- | --- |
| Continuous | Accept speech | Accept speech |
| Wake only | Require a leading configured phrase | Require it on every turn |
| Hybrid | Require a leading configured phrase | Accept until the idle deadline, initially 30 seconds |

A phrase alone in Hybrid opens a listening window without creating a message. In Wake only, say the phrase and question together. Match whole leading words, tolerate punctuation, prefer the longest match and preserve the original command. Never interpret a missing phrase list as permission to listen continuously. Talk once can reuse explicit dictation, not an always-on session.

## Integration after the upstream loop is available

1. In `studio/frontend/src/features/settings/stores/voice-settings-store.ts`, persist mode, editable phrases and timeout, not live activation. Default microphone off. Make silence duration adjustable (target 1.5 s), independently of the idle timeout. Show standby/listening, microphone use and Stop even with the orb hidden.
2. In `features/chat/voice/voice-engine.tsx`, bind activation to the live voice session. Invalidate the session on Stop, navigation, composer change, provider or policy change and errors. Reject stale async results. Use the existing microphone teardown. Hide is not Stop. Pause capture of turns while generating or playing in gated modes; do not let standby noise trigger the upstream early barge-in path. Start a fresh Hybrid deadline once playback finishes for an accepted turn, not on unrelated typed replies.
3. In `features/chat/adapters/studio-voice-loop-adapter.ts`, qualify local transcripts after stale-result and hallucination checks but **before** emitting text, joining held turns or requesting submission. Gate once per utterance; latch the decision for any held continuation and clear it on reset. Never send or display rejected text. Resume silently after a rejection. Preserve drafts, attachments, pending approvals and ongoing runs; do not queue voice input behind them. Keep Studio's normal composer, tool confirmations, thread and history paths.
4. Restrict standby transcription to verified local processing. This is post-transcription filtering, not acoustic keyword spotting: background speech is still processed. Do not retain rejected recordings, log rejected transcripts or allow network STT fallback. A local-only profile must also verify the chat and playback providers. Keep raw-audio forwarding disabled: stripping a transcript cannot redact its audio. Verify local voice selection, speed and blend support separately.

## Review and release

Keep this branch on the fork. Test integration in an isolated worktree against a reviewed upstream revision before proposing an upstream PR. Recheck the insertion points if the stacked PRs change. Do not submit a standalone unused utility upstream.

- Unit: exact word boundaries, punctuation, overlapping phrases, empty configuration, timeout boundaries, rejected speech and reset.
- Adapter: no text, audio forwarding, run cancellation or submit on a miss; exactly one send on a hit. Exercise held turns, permission denial, stale transcription, typed drafts, model unload and playback failures.
- Desktop: run two hands-free turns in the same thread, hide the panel, wait for standby, verify no echo sends, then Stop and confirm microphone release. Test a tool approval without auto-confirming. Verify no remote speech requests or duplicate read-aloud.
