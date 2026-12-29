// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

export type ActivationMode = "continuous" | "wake-only" | "hybrid";
export type ActivationDecision =
  | { kind: "ignore" }
  | { kind: "armed" }
  | { kind: "accept"; text: string };

function words(text: string) {
  return Array.from(text.matchAll(/[\p{L}\p{N}\p{M}]+/gu), (match) => ({
    value: match[0].normalize("NFC").toLowerCase(),
    end: match.index + match[0].length,
  }));
}

// One instance per live composer. Feed only local, final utterances. Dispose
// on Stop or thread change so late STT and playback callbacks are harmless.
export function createVoiceActivation(
  mode: ActivationMode,
  phrases: readonly string[],
  idleMs = 30_000,
) {
  const prefixes = phrases
    .map(words)
    .filter((phrase) => phrase.length > 0)
    .sort((a, b) => b.length - a.length);
  const timeout = Number.isFinite(idleMs) && idleMs > 0 ? idleMs : 0;
  let deadline = -Infinity;
  let disposed = false;
  let awaitingReply = false;

  function evaluate(raw: string, now: number): ActivationDecision {
    const text = raw.trim();
    if (disposed || !Number.isFinite(now) || !text || !/[\p{L}\p{N}]/u.test(text)) {
      return { kind: "ignore" };
    }
    if (mode === "continuous") return { kind: "accept", text };
    if (awaitingReply) return { kind: "ignore" };

    const tokens = words(text);
    const prefix = prefixes.find((phrase) =>
      phrase.every((word, i) => tokens[i]?.value === word.value),
    );
    if (!prefix && !(mode === "hybrid" && now < deadline)) {
      return { kind: "ignore" };
    }
    // Slice the original text, not its normalized form. Leave command syntax
    // such as a leading minus sign or path separator intact.
    const command = prefix
      ? text.slice(tokens[prefix.length - 1]!.end).replace(/^[\s,.:;!?，。！？、]+/u, "")
      : text;
    if (!/[\p{L}\p{N}]/u.test(command)) {
      if (mode !== "hybrid" || !timeout) return { kind: "ignore" };
      deadline = now + timeout;
      return { kind: "armed" };
    }
    awaitingReply = true;
    deadline = -Infinity;
    return { kind: "accept", text: command };
  }

  return {
    evaluate,
    // Only the accepted turn's completion should invoke this callback.
    replyFinished(now: number) {
      if (disposed || !awaitingReply) return;
      awaitingReply = false;
      if (mode === "hybrid" && Number.isFinite(now)) deadline = now + timeout;
    },
    dispose() {
      disposed = true;
      awaitingReply = false;
      deadline = -Infinity;
    },
  };
}
