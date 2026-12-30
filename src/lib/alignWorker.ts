/**
 * Web Worker that runs the camera auto-alignment off the UI thread.
 *
 * `autoAlignGuide` is a bounded search but still costs tens of milliseconds on a phone;
 * doing it here keeps the video preview and the turn tracker silky smooth while the
 * scanner fits the guide to the cube.
 */
import type { Face } from "../../shared/types";
import { applyAlgToSolved } from "./cubeState";
import { tokenizeAlg } from "./notation";
import { autoAlignGuide, type CalibrationQuality, type CubeBox, type LiveGuide, type RGB } from "./vision";

export interface AlignRequest {
  id: number;
  width: number;
  height: number;
  /** RGBA pixels transferred from the main thread. */
  buffer: ArrayBuffer;
  n: number;
  scramble: string;
  aspect: number;
  start?: Partial<LiveGuide> | null;
  /** Bounding box of the cube located in this frame, used to seed the pose search. */
  hint?: CubeBox | null;
}

export interface AlignSuccess {
  guide: LiveGuide;
  score: number;
  good: number;
  cells: number;
  palette: RGB[];
  classified: Partial<Record<Face, number[]>>;
  quality: CalibrationQuality;
}

export interface AlignResponse {
  id: number;
  result: AlignSuccess | null;
}

interface WorkerScope {
  onmessage: ((ev: MessageEvent<AlignRequest>) => void) | null;
  postMessage(message: AlignResponse): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (ev: MessageEvent<AlignRequest>) => {
  const req = ev.data;
  let result: AlignSuccess | null = null;
  try {
    const image = {
      width: req.width,
      height: req.height,
      data: new Uint8ClampedArray(req.buffer),
    } as unknown as ImageData;
    const expected = applyAlgToSolved(req.n, tokenizeAlg(req.scramble));
    const aligned = autoAlignGuide(image, expected, req.n, req.aspect, req.start ?? null, req.hint ?? null);
    if (aligned) {
      result = {
        guide: aligned.guide,
        score: aligned.score,
        good: aligned.good,
        cells: aligned.cells,
        palette: aligned.palette,
        classified: aligned.classified,
        quality: aligned.quality,
      };
    }
  } catch {
    result = null;
  }
  scope.postMessage({ id: req.id, result });
};
