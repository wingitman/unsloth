// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { encodeWav } from "../adapters/pcm-recorder.ts";
import { createTurnEndDetector } from "../adapters/dictation-level.ts";

/**
 * A self-contained hands-free voice loop: capture the microphone into a
 * rolling PCM buffer, detect a spoken turn by its level, and hand each turn
 * off as a 16 kHz mono WAV. It owns neither transcription nor sending; those
 * live in the React layer so the wake-phrase policy and the Studio composer
 * submit path stay in one place.
 */

export type VoiceLoopPhase = "idle" | "listening" | "recording" | "transcribing";

export interface VoiceLoopEngine {
  start(stream: MediaStream): void;
  /** Return to listening after a turn was transcribed (or discarded). */
  resume(): void;
  stop(): void;
  readonly phase: VoiceLoopPhase;
  readonly running: boolean;
}

export interface VoiceLoopOptions {
  /** Silence in milliseconds that ends a turn. */
  silenceMs: number;
  /** A finished turn's audio as a WAV Blob. */
  onTurn: (wav: Blob) => void;
  onPhaseChange?: (phase: VoiceLoopPhase) => void;
  /** Rising edge of speech; used for barge-in. */
  onVoiceStart?: () => void;
  /** Injectable clock for tests; defaults to performance.now. */
  now?: () => number;
}

const VOICE_RMS = 0.015;
const TARGET_SAMPLE_RATE = 16_000;
const BUFFER_FRAMES = 4096;
// Keep ~300ms before the first voiced frame so the first word is not clipped.
const PRE_ROLL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.3);

function concatChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function createVoiceLoopEngine(options: VoiceLoopOptions): VoiceLoopEngine {
  let phase: VoiceLoopPhase = "idle";
  let context: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let analyser: AnalyserNode | null = null;
  let levelRaf = 0;
  let stopped = false;

  let recording = false;
  let wasVoiced = false;
  let preRoll: Float32Array[] = [];
  let preRollSamples = 0;
  let turnChunks: Float32Array[] = [];
  let endDetector = createTurnEndDetector(options.silenceMs);
  const now = options.now ?? (() => performance.now());

  const setPhase = (next: VoiceLoopPhase) => {
    if (phase === next) return;
    phase = next;
    options.onPhaseChange?.(next);
  };

  const publishTurn = () => {
    const samples = concatChunks(turnChunks);
    turnChunks = [];
    if (samples.length === 0) return;
    const wav = encodeWav(samples, TARGET_SAMPLE_RATE);
    options.onTurn(new Blob([wav], { type: "audio/wav" }));
  };

  const onAudioFrame = (rms: number, now: number) => {
    const voiced = rms > VOICE_RMS;
    if (voiced && !wasVoiced && phase === "listening") {
      recording = true;
      turnChunks = preRoll.slice();
      setPhase("recording");
      options.onVoiceStart?.();
    }
    const ended = endDetector(voiced, now);
    if (ended && recording) {
      recording = false;
      setPhase("transcribing");
      publishTurn();
    }
    wasVoiced = voiced;
  };

  return {
    get phase() {
      return phase;
    },
    get running() {
      return context !== null && !stopped;
    },
    start(nextStream) {
      if (stopped || context) return;
      stream = nextStream;
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      try {
        context = new Ctx({ sampleRate: TARGET_SAMPLE_RATE });
      } catch {
        context = new Ctx();
      }
      const source = context.createMediaStreamSource(stream);

      const processor = context.createScriptProcessor(BUFFER_FRAMES, 1, 1);
      processor.addEventListener("audioprocess", (event) => {
        if (phase === "idle") return;
        const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
        preRoll.push(chunk);
        preRollSamples += chunk.length;
        while (preRollSamples > PRE_ROLL_SAMPLES && preRoll.length > 0) {
          preRollSamples -= preRoll.shift()!.length;
        }
        if (recording) turnChunks.push(chunk);
      });

      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (stopped || !analyser) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const sample of data) {
          const value = (sample - 128) / 128;
          sum += value * value;
        }
        onAudioFrame(Math.sqrt(sum / data.length), now());
        levelRaf = requestAnimationFrame(tick);
      };

      // A ScriptProcessorNode only runs when it reaches a destination.
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(processor);
      processor.connect(sink);
      sink.connect(context.destination);
      context.resume().catch(() => {
        // Browsers may auto-resume on mic grant.
      });
      setPhase("listening");
      levelRaf = requestAnimationFrame(tick);
    },
    resume() {
      if (stopped || !context) return;
      recording = false;
      wasVoiced = false;
      endDetector = createTurnEndDetector(options.silenceMs);
      preRoll = [];
      preRollSamples = 0;
      turnChunks = [];
      if (phase === "transcribing") setPhase("listening");
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (levelRaf) cancelAnimationFrame(levelRaf);
      levelRaf = 0;
      recording = false;
      analyser = null;
      context?.close().catch(() => {
        // Closing or closed: fine.
      });
      context = null;
      for (const track of stream?.getTracks() ?? []) {
        track.stop();
      }
      stream = null;
      setPhase("idle");
    },
  };
}
