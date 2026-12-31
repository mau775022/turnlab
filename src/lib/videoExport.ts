/**
 * Client-side video clip export for Video Lab.
 *
 * Browsers cannot re-encode MP4 natively without WebCodecs, so the clip is rendered in
 * real time onto a canvas (video frames + optional time/moves overlay + cube box) whose
 * stream is recorded together with the video's own audio track through `MediaRecorder`.
 * The result is downloaded as MP4 (when the browser can record it) or WebM.
 */

export interface ClipBounds {
  start: number;
  end: number;
  duration: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Resolves the export range from the duration and the start/end marks. With `trim` the
 * clip runs between the marks (missing marks fall back to the video edges); without it
 * the whole video is exported. Returns null when the resulting range is empty.
 */
export function clipBounds(duration: number, startMark: number, endMark: number, trim: boolean): ClipBounds | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  let start = 0;
  let end = duration;
  if (trim) {
    start = clamp(Number.isFinite(startMark) && startMark >= 0 ? startMark : 0, 0, duration);
    end = clamp(Number.isFinite(endMark) && endMark > start ? endMark : duration, 0, duration);
  }
  if (end - start < 0.05) return null;
  return { start, end, duration };
}

const MIME_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

/** Picks the most compatible container/codec the browser can record, or null if none. */
export function pickRecorderMime(isSupported: (mime: string) => boolean): string | null {
  for (const mime of MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      /* ignore malformed probes */
    }
  }
  return null;
}

export function exportExtension(mime: string): "mp4" | "webm" {
  return /mp4/i.test(mime) ? "mp4" : "webm";
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, "0");
}

/** Builds a safe download name such as `mi-solve-clip-20261231-181500.webm`. */
export function exportFileName(name: string, ext: string, date: Date = new Date()): string {
  const base =
    name
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "video";
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `${base}-clip-${stamp}.${ext}`;
}

/** Clock for overlays and diagnostics: minutes with centiseconds (`1:02.35`). */
export function formatClipClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const cs = Math.floor((rest - whole) * 100);
  return `${m}:${pad2(whole)}.${pad2(cs)}`;
}

export interface ClipOverlayInfo {
  elapsed: number;
  total: number;
  moves?: string[];
  eventLabel?: string;
}

/** Text lines drawn over the exported frames when the overlay option is enabled. */
export function overlayLines(info: ClipOverlayInfo): { title: string; moves: string } {
  const title = `${formatClipClock(info.elapsed)} / ${formatClipClock(info.total)}`;
  const list = info.moves || [];
  const tail = list.slice(-14).join(" ");
  return {
    title: info.eventLabel ? `${info.eventLabel} · ${title}` : title,
    moves: tail ? `${tail}  (${list.length} movs)` : "Sin giros detectados",
  };
}

export interface ExportVideoOptions {
  src: string;
  start: number;
  end: number;
  duration: number;
  trim: boolean;
  filename: string;
  overlay: boolean;
  /** Also draw the moving cube box detected in the exported frames. */
  showBox?: boolean;
  overlayInfo?: Omit<ClipOverlayInfo, "elapsed" | "total">;
  maxWidth?: number;
  onProgress?: (fraction: number) => void;
  cancelSignal?: { cancelled: boolean };
}

export interface ExportVideoResult {
  blob: Blob;
  filename: string;
  mime: string;
}

export type BoxLocator = (canvas: HTMLCanvasElement) => { x: number; y: number; w: number; h: number } | null;

function waitForEvent(target: EventTarget, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      target.removeEventListener(event, finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      target.removeEventListener(event, finish);
      reject(new Error(`Tiempo de espera agotado esperando «${event}».`));
    }, timeoutMs);
    target.addEventListener(event, finish, { once: true });
  });
}

function abortError(): Error {
  const err = new Error("Exportación cancelada");
  err.name = "AbortError";
  return err;
}

function drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, info: ClipOverlayInfo) {
  const lines = overlayLines(info);
  const pad = Math.round(w * 0.022);
  const titleSize = Math.max(14, Math.round(h * 0.052));
  const movesSize = Math.max(11, Math.round(h * 0.036));
  const boxH = Math.round(titleSize * 1.35 + movesSize * 1.5 + pad * 1.2);
  const grad = ctx.createLinearGradient(0, h - boxH - pad, 0, h);
  grad.addColorStop(0, "rgba(6, 9, 14, 0)");
  grad.addColorStop(1, "rgba(6, 9, 14, 0.82)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, h - boxH - pad, w, boxH + pad);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#c6f24e";
  ctx.font = `800 ${titleSize}px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText(lines.title, pad, h - movesSize - pad * 0.9);
  ctx.fillStyle = "#f2f5f8";
  ctx.font = `600 ${movesSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillText(lines.moves, pad, h - pad * 0.6);
}

function drawCubeBox(ctx: CanvasRenderingContext2D, w: number, h: number, box: { x: number; y: number; w: number; h: number }) {
  const x = box.x * w;
  const y = box.y * h;
  const bw = box.w * w;
  const bh = box.h * h;
  const L = Math.min(bw, bh) * 0.22;
  ctx.save();
  ctx.strokeStyle = "rgba(198, 242, 78, 0.92)";
  ctx.lineWidth = Math.max(2, w * 0.006);
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + L);
  ctx.lineTo(x, y);
  ctx.lineTo(x + L, y);
  ctx.moveTo(x + bw - L, y);
  ctx.lineTo(x + bw, y);
  ctx.lineTo(x + bw, y + L);
  ctx.moveTo(x + bw, y + bh - L);
  ctx.lineTo(x + bw, y + bh);
  ctx.lineTo(x + bw - L, y + bh);
  ctx.moveTo(x + L, y + bh);
  ctx.lineTo(x, y + bh);
  ctx.lineTo(x, y + bh - L);
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders and records the selected clip in real time. Throws an `AbortError` when the
 * cancel signal fires, or an `Error` when the browser cannot record video.
 */
export async function exportVideoClip(opts: ExportVideoOptions, locateBox?: BoxLocator): Promise<ExportVideoResult> {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof HTMLCanvasElement === "undefined" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  ) {
    throw new Error("Este navegador no permite exportar video (MediaRecorder/captureStream no disponible).");
  }
  const bounds = clipBounds(opts.duration, opts.start, opts.end, opts.trim);
  if (!bounds) throw new Error("El rango del clip no es válido.");
  const mime = pickRecorderMime((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error("Este navegador no soporta ningún formato de grabación de video.");

  const video = document.createElement("video");
  video.src = opts.src;
  video.playsInline = true;
  video.preload = "auto";
  video.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
  document.body.appendChild(video);

  let raf = 0;
  let stream: MediaStream | null = null;
  try {
    await waitForEvent(video, "loadedmetadata", 12000);
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) throw new Error("El video no tiene imagen para exportar.");
    const scale = Math.min(1, (opts.maxWidth ?? 1280) / vw);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round((vw * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((vh * scale) / 2) * 2);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No se pudo preparar el lienzo de exportación.");

    // Small offscreen canvas used to locate the cube cheaply without touching the output.
    let probe: HTMLCanvasElement | null = null;
    let probeCtx: CanvasRenderingContext2D | null = null;
    if (opts.showBox && locateBox) {
      probe = document.createElement("canvas");
      const ps = Math.min(1, 192 / vw);
      probe.width = Math.max(32, Math.round(vw * ps));
      probe.height = Math.max(32, Math.round(vh * ps));
      probeCtx = probe.getContext("2d", { willReadFrequently: true });
    }

    video.currentTime = bounds.start;
    await waitForEvent(video, "seeked", 8000);

    stream = canvas.captureStream(30);
    // Carry the original audio track over when the browser exposes it.
    try {
      const anyVideo = video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
      const source = anyVideo.captureStream?.() || anyVideo.mozCaptureStream?.();
      for (const track of source?.getAudioTracks() || []) stream.addTrack(track);
    } catch {
      /* export without audio */
    }

    const total = bounds.end - bounds.start;
    const recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: Math.round(Math.min(8_000_000, Math.max(1_200_000, canvas.width * canvas.height * 30 * 0.11))),
      audioBitsPerSecond: 128_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.addEventListener("stop", () => resolve(), { once: true });
      recorder.addEventListener("error", () => resolve(), { once: true });
    });

    let stopping = false;
    let lastBoxAt = 0;
    let lastReport = 0;
    let box: { x: number; y: number; w: number; h: number } | null = null;

    const stop = () => {
      if (stopping) return;
      stopping = true;
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      if (recorder.state !== "inactive") recorder.stop();
    };

    const draw = (now: number) => {
      if (opts.cancelSignal?.cancelled) {
        stop();
        return;
      }
      const t = video.currentTime;
      const elapsed = Math.min(total, Math.max(0, t - bounds.start));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (probe && probeCtx && locateBox && now - lastBoxAt > 120) {
        lastBoxAt = now;
        try {
          probeCtx.drawImage(video, 0, 0, probe.width, probe.height);
          box = locateBox(probe) || box;
        } catch {
          /* locating is best-effort */
        }
      }
      if (opts.showBox && box) drawCubeBox(ctx, canvas.width, canvas.height, box);
      if (opts.overlay) drawOverlay(ctx, canvas.width, canvas.height, { ...(opts.overlayInfo || {}), elapsed, total });
      if (now - lastReport > 120) {
        lastReport = now;
        opts.onProgress?.(Math.min(1, elapsed / total));
      }
      if (video.ended || t >= bounds.end - 0.015) {
        stop();
        return;
      }
      raf = requestAnimationFrame(draw);
    };

    recorder.start(250);
    await video.play();
    video.addEventListener("ended", stop, { once: true });
    raf = requestAnimationFrame(draw);

    // Watchdog: if the media element stalls and never fires frames, stop after a grace period.
    const deadline = performance.now() + (total + 30) * 1000;
    while (recorder.state !== "inactive") {
      await new Promise((r) => setTimeout(r, 80));
      if (opts.cancelSignal?.cancelled && !stopping) stop();
      if (performance.now() > deadline && !stopping) {
        stop();
        await stopped;
        throw new Error("La exportación tardó demasiado y se detuvo.");
      }
    }
    cancelAnimationFrame(raf);
    await stopped;
    if (opts.cancelSignal?.cancelled) throw abortError();
    if (!chunks.length) throw new Error("El navegador no generó datos de video.");
    opts.onProgress?.(1);
    return { blob: new Blob(chunks, { type: mime.split(";")[0] }), filename: exportFileName(opts.filename, exportExtension(mime)), mime };
  } finally {
    cancelAnimationFrame(raf);
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {
      /* ignore */
    }
    video.remove();
    for (const track of stream?.getTracks() || []) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  }
}
