import { useCallback, useEffect, useRef, useState } from "react";
import { playBeep } from "./useSettings";

/**
 * State of a csTimer-style press:
 * - `idle`: nothing pressed;
 * - `holding`: pressed, waiting for the sensitivity threshold;
 * - `ready`: threshold reached; releasing now starts the timer.
 */
export type HoldPhase = "idle" | "holding" | "ready";

interface HoldStartOptions {
  /** When false a plain press/tap starts immediately (legacy behaviour). */
  enabled: boolean;
  /** Seconds (ms) the button must stay pressed before it becomes ready. */
  holdMs: number;
  /** While running any press stops the timer at once instead of starting a hold. */
  running: boolean;
  sound: boolean;
  /** Starts inspection/solve, or stops it when running. */
  onTrigger: () => void;
}

export interface HoldStartApi {
  hold: HoldPhase;
  /** Pointer or Space key pressed. */
  press: () => void;
  /** Pointer or Space key released. */
  release: () => void;
  /** Release cancelled (blur, pointercancel, navigation, Escape…). */
  cancel: () => void;
  /** Immediate activation for keyboard "click" events (Enter on a focused button). */
  tap: () => void;
}

/**
 * Centralises the hold-to-start state machine used by both the Space bar (App) and the
 * timer buttons (Solve page), so keyboard and pointer behave identically.
 */
export function useHoldStart({ enabled, holdMs, running, sound, onTrigger }: HoldStartOptions): HoldStartApi {
  const [hold, setHold] = useState<HoldPhase>("idle");
  const holdRef = useRef<HoldPhase>("idle");
  const timerRef = useRef(0);
  /** A press is currently down (either key or pointer). */
  const pressedRef = useRef(false);
  /** The current press already triggered the immediate action; ignore its release. */
  const suppressRef = useRef(false);
  const optsRef = useRef({ enabled, holdMs, running, sound, onTrigger });
  optsRef.current = { enabled, holdMs, running, sound, onTrigger };

  const setHoldState = useCallback((next: HoldPhase) => {
    holdRef.current = next;
    setHold(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = 0;
    }
  }, []);

  const press = useCallback(() => {
    const o = optsRef.current;
    if (pressedRef.current) return;
    pressedRef.current = true;
    if (!o.enabled || o.running) {
      // Running: stop immediately. Hold disabled: start immediately (like a click).
      suppressRef.current = true;
      o.onTrigger();
      return;
    }
    suppressRef.current = false;
    clearTimer();
    setHoldState("holding");
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0;
      if (holdRef.current !== "holding") return;
      setHoldState("ready");
      if (optsRef.current.sound) playBeep("ready");
    }, Math.max(0, o.holdMs));
  }, [clearTimer, setHoldState]);

  const release = useCallback(() => {
    if (!pressedRef.current) return;
    pressedRef.current = false;
    clearTimer();
    if (suppressRef.current) {
      suppressRef.current = false;
      return;
    }
    const cur = holdRef.current;
    if (cur === "ready") {
      setHoldState("idle");
      optsRef.current.onTrigger();
    } else if (cur === "holding") {
      // Released before the threshold: cancel silently.
      setHoldState("idle");
    }
  }, [clearTimer, setHoldState]);

  const cancel = useCallback(() => {
    pressedRef.current = false;
    suppressRef.current = false;
    clearTimer();
    if (holdRef.current !== "idle") setHoldState("idle");
  }, [clearTimer, setHoldState]);

  const tap = useCallback(() => {
    cancel();
    optsRef.current.onTrigger();
  }, [cancel]);

  // If the attempt starts running by any other path, drop any pending hold.
  useEffect(() => {
    if (running && holdRef.current !== "idle") {
      pressedRef.current = false;
      suppressRef.current = false;
      clearTimer();
      setHoldState("idle");
    }
  }, [running, clearTimer, setHoldState]);

  useEffect(() => clearTimer, [clearTimer]);

  return { hold, press, release, cancel, tap };
}
