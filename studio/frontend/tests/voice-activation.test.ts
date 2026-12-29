// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";

import { createVoiceActivation } from "../src/features/chat/voice/voice-activation.ts";

const phrases = ["Hey Nicole", "Hey Slough", "Hey Sloth"];
const ignore = { kind: "ignore" };
const accept = (text: string) => ({ kind: "accept", text });

test("wake only accepts complete leading words and needs a new wake each turn", () => {
  const gate = createVoiceActivation("wake-only", phrases);
  for (const text of ["Hey Nicole", "They said hey Nicole", "hey Nicolette, go", "Hey Sloths!"]) {
    assert.deepEqual(gate.evaluate(text, 0), ignore);
  }
  for (const phrase of phrases) {
    assert.deepEqual(gate.evaluate(`${phrase}, Go!`, 1), accept("Go!"));
    assert.deepEqual(gate.evaluate(`${phrase}, echo`, 2), ignore);
    gate.replyFinished(3);
    assert.deepEqual(gate.evaluate("go again", 4), ignore);
  }
});

test("longest phrase wins and preserves case, punctuation and paths", () => {
  const gate = createVoiceActivation("hybrid", ["hey", ...phrases]);
  assert.deepEqual(gate.evaluate(" HEY, Nicole! /Docs/Notes.txt? ", 0), accept("/Docs/Notes.txt?"));
});

test("a standalone hybrid wake arms without a send, expiring at the deadline", () => {
  const gate = createVoiceActivation("hybrid", phrases);
  assert.deepEqual(gate.evaluate("hello", 0), ignore);
  assert.deepEqual(gate.evaluate("Hey, Nicole!", 1), { kind: "armed" });
  assert.deepEqual(gate.evaluate("...", 29_999), ignore);
  assert.deepEqual(gate.evaluate("hello", 30_001), ignore);
});

test("hybrid starts idle time after playback, not when speech was sent", () => {
  const gate = createVoiceActivation("hybrid", phrases, 100);
  gate.evaluate("Hey Sloth", 0);
  assert.deepEqual(gate.evaluate("Question?", 99), accept("Question?"));
  assert.deepEqual(gate.evaluate("echo", 150), ignore);
  gate.replyFinished(1_000);
  assert.deepEqual(gate.evaluate("Next?", 1_099), accept("Next?"));
  gate.replyFinished(2_000);
  gate.replyFinished(2_050);
  assert.deepEqual(gate.evaluate("unrelated", 2_100), ignore);
});

test("empty configuration, invalid time and unsolicited playback fail closed", () => {
  const gate = createVoiceActivation("hybrid", ["", "...", " "]);
  gate.replyFinished(10);
  assert.deepEqual(gate.evaluate("Hi", 11), ignore);
  const invalid = createVoiceActivation("hybrid", phrases, Infinity);
  assert.deepEqual(invalid.evaluate("Hey Nicole, go", NaN), ignore);
  assert.deepEqual(invalid.evaluate("Hey Nicole", 0), ignore);
});

test("a disposed session ignores late callbacks in all modes", () => {
  for (const mode of ["hybrid", "wake-only", "continuous"] as const) {
    const gate = createVoiceActivation(mode, phrases);
    gate.evaluate("Hey Nicole, go", 0);
    gate.dispose();
    gate.replyFinished(1);
    assert.deepEqual(gate.evaluate("Hey Nicole, go", 2), ignore);
  }
});

test("continuous leaves the transcript alone, including any wake phrase", () => {
  const gate = createVoiceActivation("continuous", phrases);
  assert.deepEqual(gate.evaluate("  ", 0), ignore);
  assert.deepEqual(gate.evaluate("Hey Nicole!", 1), accept("Hey Nicole!"));
  assert.deepEqual(gate.evaluate("Next", 2), accept("Next"));
});

test("Japanese wake phrases match kana and keep the command script intact", () => {
  const gate = createVoiceActivation("wake-only", ["ねえ スロース", "スロース"]);
  assert.deepEqual(gate.evaluate("ねえ スロース、今何時ですか？", 0), accept("今何時ですか？"));
  gate.replyFinished(1);
  assert.deepEqual(gate.evaluate("スロース、こんにちは。", 2), accept("こんにちは。"));
  gate.replyFinished(3);
  assert.deepEqual(gate.evaluate("スロースだけ", 4), ignore);
  assert.deepEqual(gate.evaluate("こんにちは。", 5), ignore);
});

test("accented wake phrases match and preserve punctuation", () => {
  const gate = createVoiceActivation("wake-only", ["Ehi bradipo"]);
  assert.deepEqual(gate.evaluate("Ehi bradipo, com'è il tempo?", 0), accept("com'è il tempo?"));
  assert.deepEqual(gate.evaluate("Com'è il tempo?", 1), ignore);
});
