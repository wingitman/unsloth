// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

type LevelListener = (level: number) => void;
type FrameListener = (rawRms: number, now: number) => void;

const MIN_VOICED_MS = 120;
const MAX_FRAME_GAP_MS = 150;
const SPEECH_GAP_MS = 100;

// One detector per armed turn, not per recorder segment. Only observed
// silence counts: animation frames can stall when a tab is hidden.
export function createTurnEndDetector(silenceMs = 1_500) {
  let previous = -Infinity;
  let lastVoice = -Infinity;
  let voicedMs = 0;

  return (voiced: boolean, now: number): boolean => {
    const elapsed = now - previous;
    if (
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      elapsed > MAX_FRAME_GAP_MS
    ) {
      lastVoice = -Infinity;
      voicedMs = 0;
    } else if (voiced && lastVoice === previous) {
      voicedMs += elapsed;
    } else if (voicedMs < MIN_VOICED_MS && now - lastVoice > SPEECH_GAP_MS) {
      voicedMs = 0;
    }
    previous = now;
    if (voiced) lastVoice = now;
    return (
      silenceMs > 0 && voicedMs >= MIN_VOICED_MS && now - lastVoice >= silenceMs
    );
  };
}

const levelListeners = new Set<LevelListener>();

export function subscribeDictationLevel(listener: LevelListener): () => void {
  levelListeners.add(listener);
  return () => {
    levelListeners.delete(listener);
  };
}

function publishLevel(level: number): void {
  for (const listener of levelListeners) {
    listener(level);
  }
}

export function startDictationLevelMeter(
  source: MediaStream,
  onFrame?: FrameListener,
): () => void {
  let audioContext: AudioContext | null = null;
  let levelRaf = 0;
  let stopped = false;

  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (levelRaf) {
      cancelAnimationFrame(levelRaf);
    }
    levelRaf = 0;
    audioContext?.close().catch(() => {
      // Closing or closed: fine.
    });
    audioContext = null;
    publishLevel(0);
  };

  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) {
      return stop;
    }
    audioContext = new Ctx();
    audioContext.resume().catch(() => {
      // Browsers may auto-resume on mic grant.
    });
    const node = audioContext.createMediaStreamSource(source);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    node.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (stopped) {
        return;
      }
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) {
        const value = (sample - 128) / 128;
        sum += value * value;
      }
      const rms = Math.sqrt(sum / data.length);
      onFrame?.(rms, performance.now());
      if (stopped) return;
      // Boost to show normal speech.
      publishLevel(Math.min(1, rms * 3.2));
      levelRaf = requestAnimationFrame(tick);
    };
    levelRaf = requestAnimationFrame(tick);
  } catch {
    stop();
  }

  return stop;
}
