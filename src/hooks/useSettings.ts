import { useCallback, useEffect, useState } from "react";

export type AccentKey = "lime" | "cyan" | "violet" | "amber";

export const ACCENTS: Record<AccentKey, { label: string; accent: string; rgb: string; ink: string }> = {
  lime: { label: "Lima", accent: "#c6f24e", rgb: "198, 242, 78", ink: "#0b1205" },
  cyan: { label: "Cian", accent: "#5eead4", rgb: "94, 234, 212", ink: "#04201c" },
  violet: { label: "Violeta", accent: "#a78bfa", rgb: "167, 139, 250", ink: "#120a25" },
  amber: { label: "Ámbar", accent: "#fbbf24", rgb: "251, 191, 36", ink: "#1c1203" },
};

export interface Settings {
  inspection: boolean;
  autoNextScramble: boolean;
  sound: boolean;
  autoRotate: boolean;
  accent: AccentKey;
  confirmDelete: boolean;
  showMoveTimes: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  inspection: false,
  autoNextScramble: true,
  sound: true,
  autoRotate: true,
  accent: "lime",
  confirmDelete: false,
  showMoveTimes: false,
};

const KEY = "turnlab.settings.v1";

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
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
    setSettings((prev) => ({ ...prev, [key]: value }));
  }, []);

  const reset = useCallback(() => setSettings(DEFAULT_SETTINGS), []);

  return { settings, update, reset };
}

/** Short UI sounds generated with WebAudio (no assets needed). */
export function playBeep(kind: "start" | "stop" | "inspect" | "warn" = "start") {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    const freq = kind === "start" ? 660 : kind === "stop" ? 520 : kind === "inspect" ? 440 : 300;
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
