// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";

import { createTurnEndDetector } from "../src/features/chat/adapters/dictation-level.ts";
import * as outcome from "../src/features/chat/adapters/dictation-outcome.ts";
import * as progress from "../src/features/chat/adapters/dictation-progress.ts";
import { sttVocabularyHeader } from "../src/features/settings/stores/stt-vocabulary.ts";
import type { StudioDictationSession } from "../src/features/chat/adapters/studio-web-speech-dictation-adapter.ts";
import { loadWithStubs } from "./helpers/module-stubs.ts";

type ToastOptions = {
  action?: { onClick: () => void };
  onDismiss?: () => void;
};
const toasts: { message: string; options?: ToastOptions }[] = [];
const uploads: { size: number; vocabulary: string | undefined }[] = [];
let transcribe: (n: number) => Response = () => reply("hello");
let load = () => new Response("{}");
let onFrame: (rms: number, now: number) => void;
let openMicrophone: () => Promise<unknown>;
let unplug: () => void;
let released = 0;
let customEndpoint = false;

const reply = (text: string) => new Response(JSON.stringify({ text }));
const refuse = (detail: string) =>
  new Response(JSON.stringify({ detail }), { status: 500 });
const microphone = async () => ({
  getTracks: () => [{ stop: () => released++ }],
});

class FakeRecorder extends EventTarget {
  state = "inactive";
  mimeType = "audio/webm";
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    const data = new Blob(["audio"]);
    this.dispatchEvent(Object.assign(new Event("dataavailable"), { data }));
    this.dispatchEvent(new Event("stop"));
  }
}

for (const [name, value] of Object.entries({
  window: { isSecureContext: true },
  MediaRecorder: { isTypeSupported: () => true },
  navigator: { mediaDevices: { getUserMedia: () => openMicrophone() } },
}))
  Object.defineProperty(globalThis, name, { value, configurable: true });

const show = (message: string, options?: ToastOptions) =>
  toasts.push({ message, options });

const stubs: Record<string, unknown> = {
  "@/features/library/audio-playback": { pausePlayback: () => {} },
  "@/lib/format-fastapi-error": {
    formatApiErrorBody: (body: { detail?: string }) => body.detail,
  },
  "@/lib/model-lifecycle-events": {
    notifyModelLifecycle() {},
    withModelLoadNotice: (_k: string, _m: string, run: () => unknown) => run(),
  },
  "../../audio/audio-cpp-catalog": { isAudioCppFolderId: () => false },
  "@/features/auth": {
    authFetch: async (url: string, { body, headers }: Record<string, never>) => {
      if (url.includes("/stt/load")) return load();
      uploads.push({
        size: (body as Blob).size,
        vocabulary: headers["X-Unsloth-Vocabulary"],
      });
      return transcribe(uploads.length);
    },
  },
  "@/features/settings/stores/voice-settings-store": {
    AUDIO_CPP_STT_MODELS: new Set(),
    MTMD_STT_MODELS: new Set(["qwen3-asr-0.6b"]),
    applyDictationDictionary: (text: string) => text,
    isCuratedSttModel: () => true,
    isModelDictationLanguage: () => true,
    recordRecentDictation() {},
    resolveModelDictationLanguage: () => "en",
    sttContextBody: () => ({}),
    sttModelVariant: () => null,
    sttVocabularyHeader,
    useVoiceSettingsStore: {
      getState: () => ({
        sttModel: "qwen3-asr-0.6b",
        dictionary: ["Unsloth"],
        dictationEngine: customEndpoint ? "custom" : "model",
        sttProviderId: "test-provider",
        sttProviderModel: "test-model",
      }),
    },
  },
  "@/i18n": { translate: (key: string) => key.split(".").at(-1) },
  sonner: { toast: { error: show, info: show, warning: show, dismiss() {} } },
  "./dictation-level": {
    createTurnEndDetector,
    startDictationLevelMeter: (_stream: unknown, frame: typeof onFrame) => {
      onFrame = frame;
      return () => {};
    },
  },
  "./dictation-outcome": outcome,
  "./dictation-progress": progress,
  "./pcm-recorder": { createAudioRecorder: () => new FakeRecorder() },
  "./stt-errors": {
    SttModelNotDownloadedError: class extends Error {},
    sttRequestError: (_status: number, detail: string) => new Error(detail),
  },
};

const loadAdapter = <T>(name: string) =>
  loadWithStubs<T>(
    new URL(`../src/features/chat/adapters/${name}.ts`, import.meta.url),
    new Proxy(stubs, { has: () => true, get: (all, id: string) => all[id] ?? {} }),
  );
stubs["./studio-web-speech-dictation-adapter"] = {
  ...loadAdapter<object>("studio-web-speech-dictation-adapter"),
  describeMediaError: (error: Error) => error.name,
  onMicrophoneLost: (_stream: unknown, listener: () => void) => {
    unplug = listener;
  },
  resolveDictationChatId: () => "chat-1",
};
const { StudioModelDictationAdapter } = loadAdapter<
  typeof import("../src/features/chat/adapters/studio-model-dictation-adapter.ts")
>("studio-model-dictation-adapter");

const flush = async () => {
  for (let i = 0; i < 12; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
};

async function record(chatId?: null) {
  const session = new StudioModelDictationAdapter({
    chatId,
  }).listen() as Required<StudioDictationSession>;
  const spoken: string[] = [];
  session.onSpeech(({ transcript }) => spoken.push(transcript));
  await flush();
  return { session, spoken };
}

test.beforeEach(() => {
  toasts.length = 0;
  uploads.length = 0;
  released = 0;
  customEndpoint = false;
  transcribe = () => reply("hello");
  load = () => new Response("{}");
  openMicrophone = microphone;
});

function frames(start: number, end: number, rms = 0) {
  for (let t = start; t <= end; t += 20) onFrame(rms, t);
}

test("turn detection ignores silence and clicks, then waits for the full pause", async () => {
  const { session } = await record();
  let turns = 0;
  session.armTurnEnd(() => turns++);
  frames(0, 2000);
  onFrame(0.2, 2020);
  frames(2040, 4000);
  frames(4020, 4200, 0.2);
  frames(4220, 5680);
  frames(5700, 5800, 0.2);
  frames(5820, 7280);
  assert.equal(turns, 0);
  onFrame(0, 7300);
  assert.equal(turns, 1);
  frames(7320, 7600, 0.2);
  frames(7620, 9400);
  assert.equal(turns, 1);
  assert.equal(session.progress.get().phase, "recording");
  session.cancel();
});

test("a recorder segment boundary is not a turn boundary", async () => {
  const { session } = await record();
  let turns = 0;
  session.armTurnEnd(() => {
    turns++;
    void session.stop();
  }, 800);
  const start = Math.ceil(performance.now()) + 21_000;
  frames(start, start + 200, 0.2);
  frames(start + 220, start + 780);
  await flush();
  assert.equal(uploads.length, 1);
  assert.equal(turns, 0);
  frames(start + 800, start + 1000);
  await flush();
  assert.equal(turns, 1);
  assert.equal(session.status.type, "ended");
});

test("missing samples, pause and Stop cannot trigger a turn", async () => {
  const { session } = await record();
  const unexpected = () => assert.fail("stale turn");
  session.armTurnEnd(unexpected);
  frames(0, 300, 0.2);
  frames(2500, 4800);
  const staleFrame = onFrame;
  session.pause();
  session.resume();
  await flush();
  frames(5000, 5400, 0.2);
  frames(5420, 7200);
  session.armTurnEnd(unexpected);
  for (let t = 7300; t <= 9500; t += 20) staleFrame(t < 7800 ? 0.2 : 0, t);
  frames(9600, 10000, 0.2);
  await session.stop();
  frames(10020, 12000);
});

test("only the current arm can be disarmed by its cleanup", async () => {
  const { session } = await record();
  const disarm = session.armTurnEnd(() => assert.fail("replaced"));
  let turns = 0;
  session.armTurnEnd(() => turns++, 500);
  disarm();
  frames(0, 200, 0.2);
  frames(220, 700);
  assert.equal(turns, 1);
  session.armTurnEnd(() => assert.fail("disarmed"))();
  frames(720, 1000, 0.2);
  frames(1020, 2600);
  session.cancel();
});

test("custom transcription endpoints cannot arm local turn detection", async () => {
  customEndpoint = true;
  const { session } = await record();
  assert.equal(session.armTurnEnd, undefined);
  session.cancel();
});

test("no turn controls outside the chat recording bar", async () => {
  const { session } = await record(null);
  assert.equal(session.armTurnEnd, undefined);
  session.cancel();
});

for (const chatId of [undefined, null]) {
  test(`a failed recording is retried from the ${chatId === null ? "toast" : "bar"} with the same audio`, async () => {
    transcribe = (n) => (n === 1 ? refuse("server gone") : reply("hello"));
    const { session, spoken } = await record(chatId);
    void session.stop();
    await flush();
    assert.equal(session.progress.get().phase, "failed");
    assert.equal(outcome.dictationFailed(), true);
    assert.deepEqual(spoken, []);
    if (chatId === null) {
      const { options } = toasts.at(-1) ?? {};
      // Sonner is still removing the clicked toast, so a reused id would vanish with it.
      assert.equal(options && "id" in options, false);
      options?.action?.onClick();
      options?.onDismiss?.();
    } else session.retry();
    await flush();
    assert.deepEqual(spoken, ["hello"]);
    assert.equal(uploads[0].size, uploads[1].size);
    assert.equal(outcome.dictationFailed(), false);
  });
}

test("discarding a failure keeps the part that was transcribed", async () => {
  transcribe = (n) => (n === 1 ? reply("first part") : refuse("server gone"));
  const { session, spoken } = await record();
  onFrame(0.2, performance.now());
  onFrame(0.2, performance.now() + 60_000);
  await flush();
  void session.stop();
  await flush();
  session.cancel();
  assert.deepEqual(spoken, ["first part"]);
  assert.equal(session.status.type, "ended");
});

for (const [name, message, interrupt] of [
  ["an unplugged microphone", "micDisconnected", () => unplug()],
  [
    "a microphone refused on return",
    "NotAllowedError",
    async (session: Required<StudioDictationSession>) => {
      session.pause();
      await flush();
      openMicrophone = () =>
        Promise.reject(new DOMException("no", "NotAllowedError"));
      session.resume();
    },
  ],
  ["a model that will not load", "out of memory", null],
] as const) {
  test(`${name} ends the recording but keeps what was said`, async () => {
    if (!interrupt) load = () => refuse(message);
    const { session, spoken } = await record();
    await interrupt?.(session);
    await flush();
    assert.deepEqual(spoken, ["hello"]);
    assert.equal(session.status.type, "ended");
    assert.equal(progress.dictationRecording(), false);
    assert.equal(toasts.map((toast) => toast.message).join(), message);
  });
}

test("silence says so, and custom spellings reach the model", async () => {
  transcribe = () => reply("");
  const { session, spoken } = await record();
  await session.stop();
  assert.deepEqual(spoken, []);
  assert.equal(toasts[0].message, "noSpeech");
  assert.equal(uploads[0].vocabulary, "Unsloth");
});

test("a pause releases the microphone, and resuming adds to what was said", async () => {
  transcribe = (n) => reply(n === 1 ? "before" : "after");
  const { session, spoken } = await record();
  session.pause();
  await flush();
  assert.equal(released, 1);
  assert.equal(progress.dictationRecording(), false);
  assert.deepEqual(spoken, []);
  session.resume();
  await flush();
  assert.equal(progress.dictationRecording(), true);
  await session.stop();
  assert.deepEqual(spoken, ["before after"]);
});

test("a microphone granted after the user left is let go", async () => {
  let grant: (stream: unknown) => void = () => {};
  openMicrophone = () =>
    new Promise((resolve) => {
      grant = resolve;
    });
  const { session } = await record();
  session.pause();
  grant(await microphone());
  await flush();
  assert.equal(released, 1);
  assert.equal(session.progress.get().startedAt, null);
  session.cancel();
});
