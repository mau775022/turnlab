import type { Penalty, Solve } from "../../shared/types";

/** Formats milliseconds as ss.cc or m:ss.cc. */
export function formatMs(ms: number, decimals = 2): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const factor = Math.pow(10, decimals);
  const total = Math.floor(ms / (1000 / factor) + 1e-6);
  const frac = total % factor;
  const totalSec = Math.floor(total / factor);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hours = Math.floor(totalSec / 3600);
  const dot = decimals > 0 ? "." : "";
  const fracStr = decimals > 0 ? String(frac).padStart(decimals, "0") : "";
  if (hours > 0) {
    return `${hours}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}${dot}${fracStr}`;
  }
  if (min > 0) {
    return `${min}:${String(sec).padStart(2, "0")}${dot}${fracStr}`;
  }
  return `${sec}${dot}${fracStr}`;
}

/** Human-readable total training time, e.g. "42 s", "12 min 5 s", "1 h 4 min". */
export function formatTotalMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 s";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) {
    return ms < 10000 ? `${(ms / 1000).toFixed(1)} s` : `${totalSec} s`;
  }
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec ? `${totalMin} min ${sec} s` : `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Formats a solve time including WCA penalty. */
export function formatSolveTime(solve: Pick<Solve, "timeMs" | "penalty">, decimals = 2): string {
  if (solve.penalty === "DNF") return "DNF";
  const extra = solve.penalty === "+2" ? 2000 : 0;
  const base = formatMs(solve.timeMs + extra, decimals);
  return solve.penalty === "+2" ? `${base}+` : base;
}

export function formatMsPenalty(ms: number, penalty: Penalty, decimals = 2): string {
  return formatSolveTime({ timeMs: ms, penalty }, decimals);
}

export function parseTimeInput(text: string): number | null {
  const clean = text.trim().replace(",", ".").replace("+", "");
  if (!clean) return null;
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.some((p) => Number.isNaN(p))) return null;
  if (parts.length === 1) return Math.round(parts[0] * 1000);
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  return null;
}

export interface ParsedManualTime {
  timeMs: number;
  penalty: Penalty;
}

const MAX_MANUAL_TIME_MS = 24 * 3600 * 1000;

/**
 * Parses the manual time entry used on the Solve page.
 *
 * Accepted formats:
 * - `12.34`, `1:02.50`, `1:02:03.45` (also with a comma decimal separator);
 * - csTimer-style digits only: the last two digits are centiseconds (`12345` → 123.45 s,
 *   `1234` → 12.34 s, `123` → 1.23 s, `12` → 0.12 s);
 * - optional penalty markers: a trailing `+` means +2 and `DNF` (before or after the time)
 *   marks the attempt as DNF.
 *
 * Returns `null` when the text is not a valid time in (0, 24 h].
 */
export function parseManualTimeInput(text: string): ParsedManualTime | null {
  let raw = text.trim().toLowerCase();
  if (!raw) return null;
  let penalty: Penalty = "OK";
  if (/dnf/.test(raw)) {
    penalty = "DNF";
    raw = raw.replace(/dnf/g, "").trim();
  }
  if (raw.endsWith("+")) {
    if (penalty !== "DNF") penalty = "+2";
    raw = raw.slice(0, -1).trim();
  }
  raw = raw.replace(/\s+/g, "");
  if (!raw) return null;

  let ms: number | null = null;
  if (/^[0-9]+$/.test(raw)) {
    // Digit-only entry (csTimer style): right-align centiseconds.
    const padded = raw.padStart(3, "0");
    const sec = Number(padded.slice(0, -2));
    const cent = Number(padded.slice(-2));
    ms = sec * 1000 + cent * 10;
  } else if (/^[0-9.,:]+$/.test(raw)) {
    ms = parseTimeInput(raw);
  }
  if (ms === null || !Number.isFinite(ms) || ms <= 0 || ms > MAX_MANUAL_TIME_MS) return null;
  return { timeMs: ms, penalty };
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const s = Math.round(totalSeconds);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString("es-ES", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelative(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "hace un momento";
  if (mins < 60) return `hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `hace ${days} d`;
  return formatDate(ts);
}

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatNumber(n: number, decimals = 1): string {
  if (!Number.isFinite(n)) return "—";
  return n.toFixed(decimals);
}

export function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
