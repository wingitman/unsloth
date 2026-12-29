// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import "@/i18n/en/surfaces";
import {
  SttModelNotDownloadedError,
  createVoiceActivation,
  createVoiceLoopEngine,
  describeMediaError,
  loadSttModel,
  markVoiceLoopActive,
  onMicrophoneLost,
  openDictationMicrophone,
  sttEngineFor,
  stopActiveSpeech,
  stopStream,
  transcribeAudioBlob,
  type VoiceLoopEngine,
  type VoiceLoopPhase,
} from "@/features/chat";
import {
  requestSttDownload,
  sttModelVariant,
  useVoiceSettingsStore,
} from "@/features/settings";
import { useT } from "@/i18n";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { VoiceIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { type FC, useCallback, useEffect, useRef, useState } from "react";
import { TooltipIconButton } from "./tooltip-icon-button";

/**
 * The hands-free conversation toggle. Independent of the recorder-based
 * dictation adapter: it keeps its own microphone + VAD, transcribes each turn
 * through the configured speech-to-text engine, writes the result into the
 * composer, and submits it through the regular Studio submit path.
 */
export const VoiceLoopControl: FC<{
  chatActive: boolean;
  disabled?: boolean;
  onSubmit: () => void;
}> = ({ chatActive, disabled, onSubmit }) => {
  const t = useT();
  const aui = useAui();
  const composerText = useAuiState(({ composer }) => composer.text);

  const activationMode = useVoiceSettingsStore((s) => s.activationMode);
  const wakePhrases = useVoiceSettingsStore((s) => s.wakePhrases);
  const idleMs = useVoiceSettingsStore((s) => s.idleMs);
  const turnSilenceMs = useVoiceSettingsStore((s) => s.turnSilenceMs);

  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<VoiceLoopPhase>("idle");

  const engineRef = useRef<VoiceLoopEngine | null>(null);
  const runningRef = useRef(false);
  const sessionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const pendingSubmitRef = useRef<string | null>(null);
  const releaseActiveRef = useRef<() => void>(() => {});
  const gateRef = useRef(
    createVoiceActivation(activationMode, wakePhrases, idleMs),
  );

  useEffect(() => {
    gateRef.current.dispose();
    gateRef.current = createVoiceActivation(activationMode, wakePhrases, idleMs);
  }, [activationMode, wakePhrases, idleMs]);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    runningRef.current = false;
    setRunning(false);
    pendingSubmitRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    engineRef.current?.stop();
    engineRef.current = null;
    releaseActiveRef.current();
    releaseActiveRef.current = () => {};
    setPhase("idle");
  }, []);

  // The submit path reads composerText from React state, which lags a
  // synchronous setText by one render. Wait for the text to commit first.
  useEffect(() => {
    const pending = pendingSubmitRef.current;
    if (pending === null) return;
    if (composerText === pending) {
      pendingSubmitRef.current = null;
      onSubmit();
    }
  }, [composerText, onSubmit]);

  const handleTurn = useCallback(
    async (wav: Blob) => {
      const engine = engineRef.current;
      if (!engine || !runningRef.current) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const text = await transcribeAudioBlob(wav, {
          signal: controller.signal,
        });
        const decision = gateRef.current.evaluate(text, Date.now());
        if (decision.kind === "accept" && runningRef.current) {
          aui.composer().setText(decision.text);
          pendingSubmitRef.current = decision.text;
        }
        engine.resume();
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Voice loop transcription failed:", error);
        if (error instanceof SttModelNotDownloadedError) {
          const settings = useVoiceSettingsStore.getState();
          requestSttDownload(settings.sttModel, {
            ggufVariant: sttModelVariant(settings.sttModel, settings.sttGgufVariant),
          });
        }
        toast.error(t("chatComposer.voiceConversationFailed"));
        stop();
      }
    },
    [aui, stop, t],
  );

  const start = useCallback(async () => {
    if (runningRef.current) return;
    const session = sessionRef.current;
    let stream: MediaStream | null = null;
    try {
      stream = await openDictationMicrophone(
        () => sessionRef.current === session,
      );
      if (sessionRef.current !== session || !stream) {
        if (stream) stopStream(stream);
        return;
      }
      onMicrophoneLost(stream, () => {
        if (sessionRef.current === session) stop();
      });

      const settings = useVoiceSettingsStore.getState();
      if (
        settings.dictationEngine !== "browser" &&
        settings.dictationEngine !== "custom"
      ) {
        const model = settings.sttModel.trim();
        if (model) {
          void loadSttModel(
            model,
            sttEngineFor(model),
            undefined,
            undefined,
            sttModelVariant(model, settings.sttGgufVariant),
          ).catch((error: unknown) => {
            if (
              error instanceof SttModelNotDownloadedError &&
              sessionRef.current === session
            ) {
              requestSttDownload(model, {
                ggufVariant: sttModelVariant(model, settings.sttGgufVariant),
              });
            }
          });
        }
      }

      runningRef.current = true;
      setRunning(true);
      releaseActiveRef.current = markVoiceLoopActive();
      const engine = createVoiceLoopEngine({
        silenceMs: turnSilenceMs,
        onPhaseChange: setPhase,
        onVoiceStart: () => {
          // Barge-in: stop the reply and let the new turn through the gate.
          stopActiveSpeech();
          gateRef.current.replyFinished(Date.now());
        },
        onTurn: (wav) => {
          void handleTurn(wav);
        },
      });
      engineRef.current = engine;
      engine.start(stream);
    } catch (error) {
      if (sessionRef.current !== session) return;
      toast.error(describeMediaError(error));
      if (stream) stopStream(stream);
      stop();
    }
  }, [handleTurn, stop, turnSilenceMs]);

  const toggle = useCallback(() => {
    if (runningRef.current) stop();
    else void start();
  }, [start, stop]);

  // Re-arm the wake window once each reply finishes, spoken or not.
  useAuiEvent("thread.runEnd", () => {
    if (!runningRef.current) return;
    gateRef.current.replyFinished(Date.now());
  });

  useEffect(() => {
    if (chatActive) return;
    const id = window.setTimeout(stop, 0);
    return () => window.clearTimeout(id);
  }, [chatActive, stop]);

  useEffect(() => () => stop(), [stop]);

  const label = running
    ? t("chatComposer.voiceConversationStop")
    : t("chatComposer.voiceConversationStart");

  return (
    <TooltipIconButton
      tooltip={label}
      aria-label={label}
      type="button"
      variant="ghost"
      className={cn(
        "size-9 rounded-full text-foreground",
        running && "bg-accent/10 text-accent",
      )}
      disabled={disabled}
      onClick={toggle}
    >
      <HugeiconsIcon
        icon={VoiceIcon}
        strokeWidth={1.75}
        className={cn(
          "size-6",
          running && phase === "recording" && "animate-pulse",
        )}
      />
    </TooltipIconButton>
  );
};
