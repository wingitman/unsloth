// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";

class FakeNode {
  connected = false;
  connect(): void {
    this.connected = true;
  }
  disconnect(): void {
    this.connected = false;
  }
}

class FakeGainNode extends FakeNode {
  gain = { value: 1 };
}

type AudioProcessListener = (event: {
  inputBuffer: { getChannelData: (channel: number) => Float32Array };
}) => void;

class FakeScriptProcessorNode extends FakeNode {
  listener: AudioProcessListener | null = null;
  addEventListener(_type: string, listener: AudioProcessListener): void {
    this.listener = listener;
  }
  emit(samples: Float32Array): void {
    this.listener?.({ inputBuffer: { getChannelData: () => samples } });
  }
}

class FakeAnalyserNode extends FakeNode {
  fftSize = 0;
  frequencyBinCount = 256;
  /** Byte value written into the time-domain data; 128 reads as silence. */
  fill = 128;
  getByteTimeDomainData(data: Uint8Array): void {
    data.fill(this.fill);
  }
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  sampleRate: number;
  destination = new FakeNode();
  processor = new FakeScriptProcessorNode();
  gain = new FakeGainNode();
  analyser = new FakeAnalyserNode();
  closed = false;

  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? 48_000;
    FakeAudioContext.last = this;
  }
  createMediaStreamSource(): FakeNode {
    return new FakeNode();
  }
  createScriptProcessor(): FakeScriptProcessorNode {
    return this.processor;
  }
  createGain(): FakeGainNode {
    return this.gain;
  }
  createAnalyser(): FakeAnalyserNode {
    return this.analyser;
  }
  resume(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

let rafCallback: (() => void) | null = null;
(globalThis as Record<string, unknown>).requestAnimationFrame = (
  callback: () => void,
) => {
  rafCallback = callback;
  return 1;
};
(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
Object.assign(globalThis, {
  window: { AudioContext: FakeAudioContext },
});

const { createVoiceLoopEngine } = await import(
  "../src/features/chat/voice/voice-loop-engine.ts"
);

const SILENCE_BYTE = 128;
// (132 - 128) / 128 ≈ 0.031, above the 0.015 voice threshold.
const VOICE_BYTE = 132;

const fakeStream = {
  getTracks: () => [],
} as unknown as MediaStream;

const silenceSamples = () => new Float32Array(64).fill(0);
const voiceSamples = () => new Float32Array(64).fill(0.5);

function harness() {
  let clock = 0;
  const phases: string[] = [];
  const turns: Blob[] = [];
  let voiceStarts = 0;
  const engine = createVoiceLoopEngine({
    silenceMs: 300,
    now: () => clock,
    onPhaseChange: (phase) => phases.push(phase),
    onVoiceStart: () => {
      voiceStarts += 1;
    },
    onTurn: (wav) => turns.push(wav),
  });
  const frame = (samples: Float32Array, byte: number, advanceMs: number) => {
    clock += advanceMs;
    FakeAudioContext.last!.processor.emit(samples);
    FakeAudioContext.last!.analyser.fill = byte;
    const tick = rafCallback;
    rafCallback = null;
    tick?.();
  };
  return { engine, frame, phases, turns, voiceStarts: () => voiceStarts };
}

test("a spoken turn captures pre-roll through silence and emits WAV", () => {
  const { engine, frame, phases, turns, voiceStarts } = harness();
  engine.start(fakeStream);
  assert.equal(engine.phase, "listening");

  for (let i = 0; i < 3; i += 1) frame(silenceSamples(), SILENCE_BYTE, 100);
  assert.equal(engine.phase, "listening");

  for (let i = 0; i < 3; i += 1) frame(voiceSamples(), VOICE_BYTE, 100);
  assert.equal(engine.phase, "recording");
  assert.equal(voiceStarts(), 1);

  for (let i = 0; i < 3; i += 1) frame(silenceSamples(), SILENCE_BYTE, 100);
  assert.equal(engine.phase, "transcribing");
  assert.equal(turns.length, 1);
  assert.equal(turns[0].type, "audio/wav");
  assert.deepEqual(phases, ["listening", "recording", "transcribing"]);

  engine.stop();
});

test("the emitted WAV carries a RIFF header and PCM payload", async () => {
  const { engine, frame, turns } = harness();
  engine.start(fakeStream);
  for (let i = 0; i < 3; i += 1) frame(voiceSamples(), VOICE_BYTE, 100);
  for (let i = 0; i < 3; i += 1) frame(silenceSamples(), SILENCE_BYTE, 100);
  assert.equal(turns.length, 1);

  const view = new DataView(await turns[0].arrayBuffer());
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(
      ...Array.from({ length }, (_, i) => view.getUint8(offset + i)),
    );
  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(36, 4), "data");
  assert.ok(view.getUint32(40, true) > 0, "data chunk is not empty");
  engine.stop();
});

test("resume re-arms listening and stop closes the context", () => {
  const { engine, frame, turns } = harness();
  engine.start(fakeStream);
  for (let i = 0; i < 3; i += 1) frame(voiceSamples(), VOICE_BYTE, 100);
  for (let i = 0; i < 3; i += 1) frame(silenceSamples(), SILENCE_BYTE, 100);
  assert.equal(engine.phase, "transcribing");
  assert.equal(turns.length, 1);

  engine.resume();
  assert.equal(engine.phase, "listening");

  engine.stop();
  assert.equal(FakeAudioContext.last!.closed, true);
  assert.equal(engine.phase, "idle");
});
