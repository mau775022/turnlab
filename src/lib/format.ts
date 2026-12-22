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
