// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

/**
 * Tracks whether a hands-free voice loop owns the microphone, so the
 * recorder-based dictation auto-restart stays out of its way.
 */

let active = 0;

export function markVoiceLoopActive(): () => void {
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
  };
}

export function voiceLoopActive(): boolean {
  return active > 0;
}
