import type { EventId } from "../../shared/types";
import { fallbackScramble } from "./scrambleFallback";

/**
 * Generates a WCA random-state scramble with cubing.js.
 *
 * The official generator runs in a worker thread on the TurnLab server
 * (`GET /api/scramble?event=…`) so the browser bundle stays small and the
 * cubing.js worker-bundling pitfalls of Vite are avoided. When the server is
 * unreachable (local-only mode, static hosting…) a local generator is used.
 */
export async function generateScramble(event: EventId): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(`/api/scramble?event=${encodeURIComponent(event)}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { scramble?: string };
        const text = (data.scramble || "").trim();
        if (text) return text;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    console.warn("[scramble] servidor no disponible, usando generador local:", err);
  }
  return fallbackScramble(event);
}
