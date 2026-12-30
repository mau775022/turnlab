import { useCallback, useEffect, useState } from "react";

export type AccentKey = "lime" | "cyan" | "violet" | "amber";

export const ACCENTS: Record<AccentKey, { label: string; accent: string; rgb: string; ink: string }> = {
  lime: { label: "Lima", accent: "#c6f24e", rgb: "198, 242, 78", ink: "#0b1205" },
  cyan: { label: "Cian", accent: "#5eead4", rgb: "94, 234, 212", ink: "#04201c" },
  violet: { label: "Violeta", accent: "#a78bfa", rgb: "167, 139, 250", ink: "#120a25" },
  amber: { label: "Ámbar", accent: "#fbbf24", rgb: "251, 191, 36", ink: "#1c1203" },
};

/** Sensitivity limits for the csTimer-style hold-to-start timer (milliseconds). */
export const HOLD_MIN_MS = 100;
export const HOLD_MAX_MS = 1000;
export const HOLD_DEFAULT_MS = 300;

export function clampHoldMs(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return HOLD_DEFAULT_MS;
  return Math.round(Math.min(HOLD_MAX_MS, Math.max(HOLD_MIN_MS, n)));
}

export interface Settings {
  inspection: boolean;
  autoNextScramble: boolean;
  sound: boolean;
  autoRotate: boolean;
  accent: AccentKey;
  confirmDelete: boolean;
  showMoveTimes: boolean;
  /** Require holding Space / the timer button before the timer can start (csTimer style). */
  holdToStart: boolean;
  /** How long the button must be held before releasing starts the timer. */
  holdTimeMs: number;
}

export const DEFAULT_SETTINGS: Settings = {
  inspection: false,
  autoNextScramble: true,
  sound: true,
  autoRotate: true,
  accent: "lime",
  confirmDelete: false,
  showMoveTimes: false,
  holdToStart: true,
  holdTimeMs: HOLD_DEFAULT_MS,
};

const KEY = "turnlab.settings.v1";

function sanitize(raw: Partial<Settings>): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...raw };
  merged.holdTimeMs = clampHoldMs(merged.holdTimeMs);
  merged.holdToStart = merged.holdToStart !== false;
  return merged;
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return sanitize(JSON.parse(raw) as Partial<Settings>);
    } catch {
      /* ignore */
    }
    return DEFAULT_SETTINGS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  useEffect(() => {
    const theme = ACCENTS[settings.accent] || ACCENTS.lime;
    const root = document.documentElement;
    root.style.setProperty("--accent", theme.accent);
    root.style.setProperty("--accent-rgb", theme.rgb);
    root.style.setProperty("--accent-ink", theme.ink);
  }, [settings.accent]);

  const update = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((prev) => {
      const next = key === "holdTimeMs" ? (clampHoldMs(value) as Settings[K]) : value;
      return { ...prev, [key]: next };
    });
  }, []);

  const reset = useCallback(() => setSettings(DEFAULT_SETTINGS), []);

  return { settings, update, reset };
}

export type BeepKind = "start" | "stop" | "inspect" | "warn" | "ready";

/** Short UI sounds generated with WebAudio (no assets needed). */
export function playBeep(kind: BeepKind = "start") {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    const freq = kind === "start" ? 660 : kind === "stop" ? 520 : kind === "inspect" ? 440 : kind === "ready" ? 880 : 300;
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.09, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    osc.start(now);
    osc.stop(now + 0.16);
    setTimeout(() => ctx.close().catch(() => {}), 400);
  } catch {
    /* audio optional */
  }
}
