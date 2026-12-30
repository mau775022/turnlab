import { applyAlgToSolved } from "./cubeState";
import { tokenizeAlg } from "./notation";
import type { AlignResponse, AlignSuccess } from "./alignWorker";
import { autoAlignGuide, type CubeBox, type LiveGuide } from "./vision";

export type AlignWorkerResult = AlignSuccess | null;

export function autoAlignmentSupported(): boolean {
  return typeof Worker !== "undefined";
}

/**
 * Client for the auto-alignment worker.
 *
 * Only one alignment runs at a time: callers get an immediate `null` while the worker is
 * busy, so frames can never queue up behind a slow search (which was the main source of
 * frozen camera previews and delayed moves). When workers are unavailable it falls back to
 * running the bounded search synchronously.
 */
export class AutoAligner {
  private worker: Worker | null = null;
  private busy = false;
  private nextId = 1;
  private pending: { id: number; resolve: (result: AlignWorkerResult) => void } | null = null;

  private ensureWorker(): Worker | null {
    if (!autoAlignmentSupported()) return null;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(new URL("./alignWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (ev: MessageEvent<AlignResponse>) => {
        const msg = ev.data;
        const pending = this.pending;
        if (!pending || pending.id !== msg.id) return;
        this.pending = null;
        this.busy = false;
        pending.resolve(msg.result);
      };
      worker.onerror = () => {
        this.failPending();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.worker = null;
      return null;
    }
  }

  private failPending() {
    const pending = this.pending;
    this.pending = null;
    this.busy = false;
    if (pending) pending.resolve(null);
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /**
   * Requests a guide fit for `image`. The pixel buffer is transferred to the worker (the
   * ImageData becomes unusable afterwards). Resolves to `null` when busy or no fit is found.
   */
  align(
    image: ImageData,
    n: number,
    scramble: string,
    aspect: number,
    start?: Partial<LiveGuide> | null,
    hint?: CubeBox | null,
  ): Promise<AlignWorkerResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      // Fallback: run the bounded search inline.
      const expected = applyAlgToSolved(n, tokenizeAlg(scramble));
      const aligned = autoAlignGuide(image, expected, n, aspect, start ?? null, hint ?? null);
      return Promise.resolve(
        aligned
          ? {
              guide: aligned.guide,
              score: aligned.score,
              good: aligned.good,
              cells: aligned.cells,
              palette: aligned.palette,
              classified: aligned.classified,
              quality: aligned.quality,
            }
          : null,
      );
    }
    if (this.busy) return Promise.resolve(null);
    const id = this.nextId++;
    this.busy = true;
    return new Promise<AlignWorkerResult>((resolve) => {
      this.pending = { id, resolve };
      try {
        const buffer = image.data.buffer as ArrayBuffer;
        const message = { id, width: image.width, height: image.height, buffer, n, scramble, aspect, start: start ?? null, hint: hint ?? null };
        worker.postMessage(message, [buffer]);
      } catch {
        this.failPending();
      }
    });
  }

  dispose() {
    this.failPending();
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
  }
}
