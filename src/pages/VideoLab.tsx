import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Download,
  Eye,
  Film,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import type { CalibrationFace, EventId, Face, MoveToken, Solve, VideoRecord } from "../../shared/types";
import { analyzeMoves } from "../lib/analysis";
import { FACE_HEX, FACE_INDEX, applyAlgToSolved } from "../lib/cubeState";
import { EVENTS, getEvent } from "../lib/events";
import { formatBytes, formatDateTime, formatMs, formatSolveTime, uid } from "../lib/format";
import { tokenizeAlg } from "../lib/notation";
import { generateScramble } from "../lib/scramble";
import type { ToastFn } from "../lib/ui";
import {
  VisionTracker,
  calibratePalette,
  calibrationBox,
  classifyFaceSamples,
  defaultCalibration,
  followCalibration,
  locateCubeBox,
  sampleCalibrationRGB,
  smoothCubeBox,
  type CubeBox,
  type FaceRawSamples,
} from "../lib/vision";
import { clipBounds, exportVideoClip } from "../lib/videoExport";
import { MoveStream } from "../components/Moves";

interface VideoLabProps {
  videos: VideoRecord[];
  event: EventId;
  online: boolean;
  solves: Solve[];
  onUpload: (file: File, meta: { event: EventId; duration: number }, onProgress: (f: number) => void) => Promise<VideoRecord | null>;
  onUpdateVideo: (id: string, patch: Partial<VideoRecord>) => void;
  onDeleteVideo: (id: string) => void;
  onSaveSolve: (solve: Solve) => Promise<Solve | null>;
  toast: ToastFn;
}

const VISION_EVENTS: EventId[] = ["333", "222", "333oh"];

function fmtClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

function readVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      URL.revokeObjectURL(url);
      resolve(d);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    v.src = url;
  });
}

export function VideoLab({ videos, event, online, solves, onUpload, onUpdateVideo, onDeleteVideo, onSaveSolve, toast }: VideoLabProps) {
  const [uploadEvent, setUploadEvent] = useState<EventId>(event);
  const [uploading, setUploading] = useState<{ name: string; progress: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setUploadEvent(event);
  }, [event]);

  useEffect(() => {
    if (selectedId && !videos.some((v) => v.id === selectedId)) setSelectedId(null);
  }, [videos, selectedId]);

  const selected = videos.find((v) => v.id === selectedId) || null;

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      for (const file of list) {
        if (!/^video\//.test(file.type) && !/\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
          toast("error", "Archivo no compatible", `${file.name} no parece un video MP4/WebM/MOV.`);
          continue;
        }
        const duration = await readVideoDuration(file);
        setUploading({ name: file.name, progress: 0 });
        const record = await onUpload(file, { event: uploadEvent, duration }, (f) => {
          setUploading({ name: file.name, progress: f });
        });
        setUploading(null);
        if (record) setSelectedId(record.id);
      }
    },
    [uploadEvent, onUpload, toast],
  );

  return (
    <div className="page video-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">
            <Film size={13} /> Análisis sobre video
          </div>
          <h1 className="page-title">Video Lab</h1>
          <p className="page-sub">
            Sube un MP4 de cualquiera de las 17 categorías WCA, marca el inicio y el final y revisa el intento. La reconstrucción visual automática está disponible experimentalmente para 2x2, 3x3 y 3x3 OH; las demás categorías incluyen revisión del video, edición de notación y guardado del solve.
          </p>
        </div>
      </header>

      <div className="video-top">
        <section
          className={`card upload-card ${dragOver ? "dragover" : ""} ${!online ? "offline" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files);
          }}
        >
          <div className="upload-icon">
            {uploading ? <Loader2 size={24} className="spin" /> : <Upload size={24} />}
          </div>
          <div className="upload-text">
            <b>{uploading ? `Subiendo ${uploading.name}…` : "Arrastra tu video aquí o pulsa para elegirlo"}</b>
            <span>
              MP4 (H.264), WebM o MOV · hasta ~600 MB ·{" "}
              {online ? "se guarda en el servidor local de este equipo" : "se guarda en este navegador (sin servidor)"}
            </span>
          </div>
          {uploading ? (
            <div className="upload-progress">
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${Math.round(uploading.progress * 100)}%` }} />
              </div>
              <span className="mono">{Math.round(uploading.progress * 100)}%</span>
            </div>
          ) : (
            <div className="upload-controls">
              <label className="upload-event">
                <span>Evento</span>
                <select className="input select" value={uploadEvent} onChange={(e) => setUploadEvent(e.target.value as EventId)}>
                  {EVENTS.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name}
                      {VISION_EVENTS.includes(ev.id) ? " · visión" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn primary" onClick={() => inputRef.current?.click()} disabled={Boolean(uploading)}>
                <Upload size={15} /> Elegir video
              </button>
            </div>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="video/mp4,video/webm,video/quicktime,video/*,.mp4,.mov,.webm,.m4v"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {!online && (
            <div className="inline-note">
              <Film size={14} /> Sin servidor local: los videos se guardan en este navegador (IndexedDB) y siguen disponibles aquí al recargar.
            </div>
          )}
        </section>

        <section className="card video-library">
          <header className="card-head">
            <div>
              <h3 className="card-title">Biblioteca de videos</h3>
              <p className="card-sub">{videos.length} {videos.length === 1 ? "video" : "videos"} · elige uno para analizarlo</p>
            </div>
          </header>
          {videos.length === 0 ? (
            <div className="empty-state small">
              <div className="empty-icon">
                <Film size={20} />
              </div>
              <h4>Sin videos todavía</h4>
              <p>Sube tu primer MP4 para extraer tiempos, giros y pausas.</p>
            </div>
          ) : (
            <div className="video-list">
              {videos.map((v) => {
                const cfg = getEvent(v.event);
                const savedSolve = v.solveId ? solves.find((s) => s.id === v.solveId) : null;
                return (
                  <div
                    key={v.id}
                    className={`video-item ${v.id === selectedId ? "active" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedId(v.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") setSelectedId(v.id);
                    }}
                  >
                    <div className="video-thumb">
                      <video src={`${v.url}#t=0.1`} preload="metadata" muted playsInline />
                      <span className="video-duration mono">{fmtClock(v.duration)}</span>
                    </div>
                    <div className="video-item-body">
                      <span className="video-item-name" title={v.name}>
                        {v.name}
                      </span>
                      <span className="video-item-meta">
                        <span className="event-pill sm" style={{ background: cfg.accent }}>
                          {cfg.short}
                        </span>
                        {formatBytes(v.size)} · {formatDateTime(v.createdAt)}
                      </span>
                      <span className="video-item-tags">
                        {v.calibration && <span className="tag ok">Calibrado</span>}
                        {v.analysisMoves && v.analysisMoves.length > 0 && <span className="tag">{v.analysisMoves.length} movs</span>}
                        {savedSolve && (
                          <span className="tag ok">
                            <CheckCircle2 size={11} /> {formatSolveTime(savedSolve)}
                          </span>
                        )}
                        {v.startMark !== undefined && v.endMark !== undefined && v.endMark > v.startMark && (
                          <span className="tag mono">{fmtClock(v.endMark - v.startMark)}</span>
                        )}
                      </span>
                    </div>
                    <button
                      className="icon-btn danger-hover"
                      title="Eliminar video"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm(`¿Eliminar el video «${v.name}»? Esta acción no se puede deshacer.`)) {
                          onDeleteVideo(v.id);
                          toast("info", "Video eliminado");
                        }
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {selected ? (
        <VideoEditor
          key={selected.id}
          video={selected}
          solves={solves}
          onUpdateVideo={onUpdateVideo}
          onSaveSolve={onSaveSolve}
          onClose={() => setSelectedId(null)}
          toast={toast}
        />
      ) : (
        <section className="card video-placeholder">
          <div className="video-placeholder-art">
            <Film size={34} />
            <span className="scan-line" />
          </div>
          <h3>Selecciona un video de la biblioteca</h3>
          <p>
            Podrás calibrar las tres caras visibles sobre un fotograma, marcar el inicio y el final del intento, generar el scramble y lanzar el seguimiento de giros.
          </p>
          <div className="video-feature-row">
            <span>
              <Crosshair size={14} /> Calibración de caras
            </span>
            <span>
              <Scissors size={14} /> Marcas de inicio y fin
            </span>
            <span>
              <Wand2 size={14} /> Visión beta 2x2 · 3x3
            </span>
            <span>
              <Save size={14} /> Guardar como solve
            </span>
          </div>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Editor + analysis                                                   */
/* ------------------------------------------------------------------ */

interface VideoEditorProps {
  video: VideoRecord;
  solves: Solve[];
  onUpdateVideo: (id: string, patch: Partial<VideoRecord>) => void;
  onSaveSolve: (solve: Solve) => Promise<Solve | null>;
  onClose: () => void;
  toast: ToastFn;
}

interface DragTarget {
  faceIdx: number;
  cornerIdx: number;
}

const VISION_FACES: Face[] = ["U", "F", "R"];

function normalizeFaces(faces: CalibrationFace[] | undefined, n: number): CalibrationFace[] {
  const defaults = defaultCalibration(n);
  if (!faces || faces.length === 0) return defaults;
  return VISION_FACES.map((face) => {
    const found = faces.find((f) => f.face === face);
    if (found && found.quad?.length === 4) return { face, quad: found.quad.map((p) => [clamp01(p[0]), clamp01(p[1])] as [number, number]) };
    return defaults.find((f) => f.face === face)!;
  });
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function seekVideo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const target = Math.min(Math.max(0, t), Math.max(0, (video.duration || t + 1) - 0.001));
    if (Math.abs(video.currentTime - target) < 0.0005) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      resolve();
    };
    video.addEventListener("seeked", finish);
    video.currentTime = target;
    setTimeout(finish, 1500);
  });
}

function bracketPath(ctx: CanvasRenderingContext2D, x: number, y: number, bw: number, bh: number, len: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  ctx.moveTo(x + bw - len, y);
  ctx.lineTo(x + bw, y);
  ctx.lineTo(x + bw, y + len);
  ctx.moveTo(x + bw, y + bh - len);
  ctx.lineTo(x + bw, y + bh);
  ctx.lineTo(x + bw - len, y + bh);
  ctx.moveTo(x + len, y + bh);
  ctx.lineTo(x, y + bh);
  ctx.lineTo(x, y + bh - len);
}

/** Corner brackets around the detected cube, drawn over the video preview. */
function drawBoxOverlay(ctx: CanvasRenderingContext2D, box: CubeBox, w: number, h: number): void {
  const x = box.x * w;
  const y = box.y * h;
  const bw = box.w * w;
  const bh = box.h * h;
  const len = Math.max(8, Math.min(bw, bh) * 0.24);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
  ctx.lineWidth = 6;
  bracketPath(ctx, x, y, bw, bh, len);
  ctx.stroke();
  ctx.strokeStyle = "rgba(198, 242, 78, 0.95)";
  ctx.lineWidth = 2.5;
  bracketPath(ctx, x, y, bw, bh, len);
  ctx.stroke();
  if (bw > 64) {
    const label = "CUBO";
    ctx.font = "800 10px ui-sans-serif, system-ui, sans-serif";
    const tw = ctx.measureText(label).width;
    const ty = Math.max(18, y - 7);
    ctx.fillStyle = "rgba(6, 9, 14, 0.8)";
    ctx.beginPath();
    ctx.roundRect(x, ty - 12, tw + 12, 17, 5);
    ctx.fill();
    ctx.fillStyle = "#c6f24e";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + (tw + 12) / 2, ty - 3.5);
  }
  ctx.restore();
}

function VideoEditor({ video, solves, onUpdateVideo, onSaveSolve, onClose, toast }: VideoEditorProps) {
  const cfg = getEvent(video.event);
  const n = cfg.n || 3;
  const visionCapable = cfg.vision && Boolean(cfg.n);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const cancelRef = useRef(false);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<CubeBox | null>(null);
  const exportCancelRef = useRef({ cancelled: false });
  const lastBoxLookupRef = useRef(0);

  const [aspect, setAspect] = useState(16 / 9);
  const [duration, setDuration] = useState(video.duration || 0);
  const [currentTime, setCurrentTime] = useState(0);
  const [scramble, setScramble] = useState(video.scramble || "");
  const [startMark, setStartMark] = useState<number>(video.startMark ?? -1);
  const [endMark, setEndMark] = useState<number>(video.endMark ?? -1);
  const [calibrating, setCalibrating] = useState(false);
  const [faces, setFaces] = useState<CalibrationFace[]>(() => normalizeFaces(video.calibration?.faces, n));
  const [calibDirty, setCalibDirty] = useState(false);
  const [scrambleLoading, setScrambleLoading] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [frameTick, setFrameTick] = useState(0);

  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [analysisInfo, setAnalysisInfo] = useState<string>("");
  const [moves, setMoves] = useState<MoveToken[]>(video.analysisMoves || []);
  const [movesDirty, setMovesDirty] = useState(false);
  const [movesText, setMovesText] = useState((video.analysisMoves || []).map((m) => m.move).join(" "));
  const [lostFrames, setLostFrames] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [liveBox, setLiveBox] = useState<CubeBox | null>(null);
  const [showBox, setShowBox] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportTrim, setExportTrim] = useState(true);
  const [exportOverlay, setExportOverlay] = useState(true);

  const savedSolve = video.solveId ? solves.find((s) => s.id === video.solveId) : null;

  /* ---------------- Video element events ---------------- */
  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
    if (Number.isFinite(v.duration)) setDuration(v.duration);
    if (startMark < 0 && video.startMark === undefined) {
      // Sensible default: start just after the beginning, end at the video end.
      const s = 0;
      setStartMark(s);
      setEndMark(Number.isFinite(v.duration) ? v.duration : 0);
    }
  };

  /* ---------------- Calibration overlay rendering ---------------- */
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => setSizeTick((t) => t + 1));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w === 0 || h === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!calibrating) {
      // Moving cube box: follows the cube on the current frame while previewing/playing.
      if (showBox && liveBox) drawBoxOverlay(ctx, liveBox, w, h);
      return;
    }
    // Dim outside, draw quads.
    faces.forEach((f, fi) => {
      const color = FACE_HEX[FACE_INDEX[f.face]] || "#fff";
      ctx.beginPath();
      f.quad.forEach(([x, y], i) => {
        const px = x * w;
        const py = y * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = hexToRgba(color, 0.16);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([]);
      ctx.stroke();

      // Face label
      const cx = (f.quad[0][0] + f.quad[1][0] + f.quad[2][0] + f.quad[3][0]) / 4;
      const cy = (f.quad[0][1] + f.quad[1][1] + f.quad[2][1] + f.quad[3][1]) / 4;
      ctx.font = "800 15px ui-sans-serif, system-ui, sans-serif";
      const label = f.face;
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(6,9,14,0.78)";
      ctx.beginPath();
      ctx.roundRect(cx * w - tw / 2 - 9, cy * h - 13, tw + 18, 26, 8);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, cx * w, cy * h + 0.5);

      // Corner handles
      f.quad.forEach(([x, y], ci) => {
        const active = dragRef.current && dragRef.current.faceIdx === fi && dragRef.current.cornerIdx === ci;
        ctx.beginPath();
        ctx.arc(x * w, y * h, active ? 10 : 7, 0, Math.PI * 2);
        ctx.fillStyle = active ? color : "#ffffff";
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = active ? "#0b0f16" : color;
        ctx.stroke();
      });
    });
  }, [faces, calibrating, sizeTick, frameTick, liveBox, showBox]);

  /* ---------------- Moving cube box on the player ---------------- */
  const locateCurrentFrame = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    let probe = boxCanvasRef.current;
    if (!probe) {
      probe = document.createElement("canvas");
      boxCanvasRef.current = probe;
    }
    const w = 160;
    const h = Math.max(32, Math.round((w * v.videoHeight) / v.videoWidth));
    if (probe.width !== w || probe.height !== h) {
      probe.width = w;
      probe.height = h;
    }
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.drawImage(v, 0, 0, w, h);
      const raw = locateCubeBox(ctx.getImageData(0, 0, w, h));
      if (raw) {
        boxRef.current = smoothCubeBox(boxRef.current, raw, 0.35);
        setLiveBox(boxRef.current);
      }
    } catch {
      /* locating is best-effort */
    }
  }, []);

  const maybeLocateCurrentFrame = useCallback(() => {
    const now = performance.now();
    if (now - lastBoxLookupRef.current < 130) return;
    lastBoxLookupRef.current = now;
    locateCurrentFrame();
  }, [locateCurrentFrame]);

  // After a seek / metadata load / leaving calibration, refresh the box on the visible frame.
  useEffect(() => {
    if (!showBox || calibrating) return;
    const raf = requestAnimationFrame(() => locateCurrentFrame());
    return () => cancelAnimationFrame(raf);
  }, [showBox, calibrating, frameTick, locateCurrentFrame, duration]);

  /* ---------------- Pointer dragging of corners ---------------- */
  const pointerPos = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [clamp01((e.clientX - rect.left) / rect.width), clamp01((e.clientY - rect.top) / rect.height)];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!calibrating) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    let best: { target: DragTarget; dist: number } | null = null;
    faces.forEach((f, fi) => {
      f.quad.forEach(([x, y], ci) => {
        const dist = Math.hypot(x * rect.width - px, y * rect.height - py);
        if (dist <= 26 && (!best || dist < best.dist)) best = { target: { faceIdx: fi, cornerIdx: ci }, dist };
      });
    });
    if (!best) return;
    dragRef.current = (best as { target: DragTarget }).target;
    canvas.setPointerCapture(e.pointerId);
    setFrameTick((t) => t + 1);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const [x, y] = pointerPos(e);
    setFaces((prev) => prev.map((f, fi) => (fi === drag.faceIdx ? { ...f, quad: f.quad.map((p, ci) => (ci === drag.cornerIdx ? [x, y] : p)) as CalibrationFace["quad"] } : f)));
    setCalibDirty(true);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    setFrameTick((t) => t + 1);
  };

  /* ---------------- Persist / actions ---------------- */
  const saveCalibration = (next: CalibrationFace[] = faces, quiet = false) => {
    onUpdateVideo(video.id, { calibration: { faces: next, createdAt: Date.now() } });
    setCalibDirty(false);
    if (!quiet) toast("success", "Calibración guardada", "Las tres caras visibles quedan fijadas para este video.");
  };

  const patchScramble = (text: string) => {
    setScramble(text);
    onUpdateVideo(video.id, { scramble: text });
  };

  const handleGenerateScramble = async () => {
    setScrambleLoading(true);
    const text = await generateScramble(video.event);
    setScrambleLoading(false);
    patchScramble(text);
  };

  const useCurrentAsStart = () => {
    const t = videoRef.current?.currentTime || 0;
    const next = Math.min(t, endMark >= 0 ? Math.max(0, endMark - 0.05) : t);
    setStartMark(next);
    onUpdateVideo(video.id, { startMark: next });
  };

  const useCurrentAsEnd = () => {
    const t = videoRef.current?.currentTime || 0;
    const next = Math.max(t, startMark >= 0 ? startMark + 0.05 : t);
    setEndMark(next);
    onUpdateVideo(video.id, { endMark: next });
  };

  const goto = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(t, Math.max(0, duration - 0.001)));
    setCurrentTime(v.currentTime);
  };

  /* ---------------- Vision analysis loop ---------------- */
  const analyze = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (!visionCapable) {
      toast("info", "Visión no disponible para este evento", "La reconstrucción automática de giros solo está disponible en 2x2, 3x3 y 3x3 OH. Puedes guardar el tiempo con las marcas.");
      return;
    }
    if (!scramble.trim()) {
      toast("error", "Falta el scramble", "Define el scramble del intento para que la visión pueda seguir el estado del cubo.");
      return;
    }
    const start = startMark >= 0 ? startMark : 0;
    const end = endMark > start ? endMark : duration;
    if (end - start < 0.2) {
      toast("error", "Marcas no válidas", "El final debe ser posterior al inicio.");
      return;
    }

    v.pause();
    setAnalyzing(true);
    setProgress(0);
    setLostFrames(null);
    setLiveBox(null);
    boxRef.current = null;
    setAnalysisInfo("Preparando el primer fotograma…");
    cancelRef.current = false;
    // Make sure calibration is stored before running.
    saveCalibration(faces, true);

    await new Promise((r) => setTimeout(r, 30));
    try {
      const tracker = new VisionTracker(n, faces.map((f) => f.face), scramble);
      const scrambledState = applyAlgToSolved(n, tokenizeAlg(scramble));

      if (!workCanvasRef.current) workCanvasRef.current = document.createElement("canvas");
      const work = workCanvasRef.current;
      const vw = v.videoWidth || 1280;
      const vh = v.videoHeight || 720;
      const scale = Math.min(1, 640 / vw);
      work.width = Math.max(64, Math.round(vw * scale));
      work.height = Math.max(64, Math.round(vh * scale));
      const wctx = work.getContext("2d", { willReadFrequently: true });
      if (!wctx) throw new Error("No se pudo crear el lienzo de análisis.");

      // The calibrated quads are anchored to the box where they were drawn. In every
      // sampled frame the cube is located again so the sampling quads (and the on-screen
      // box) follow it while it is moved, scaled or turned, instead of relying on fixed
      // coordinates for the whole clip.
      const anchorBox: CubeBox = calibrationBox(faces) || { x: 0, y: 0, w: 1, h: 1 };
      let trackedBox: CubeBox | null = null;

      // 1) Go to the start mark and grab the reference frame for the palette.
      await seekVideo(v, start + 0.01);
      wctx.drawImage(v, 0, 0, work.width, work.height);
      const firstData = wctx.getImageData(0, 0, work.width, work.height);
      const firstBox = locateCubeBox(firstData);
      if (firstBox) trackedBox = smoothCubeBox(null, firstBox);
      boxRef.current = trackedBox;
      setLiveBox(trackedBox);
      const firstFaces = trackedBox ? followCalibration(faces, anchorBox, trackedBox) : faces;
      const rawFirst: FaceRawSamples = sampleCalibrationRGB(firstData, firstFaces, n);
      const palette = calibratePalette(n, firstFaces, scrambledState, rawFirst);

      // 2) Walk the video sampling ~20 frames per second.
      const step = 0.05;
      const totalFrames = Math.max(1, Math.ceil((end - start) / step));
      let detected: MoveToken[] = [];
      let lostCount = 0;
      let boxLost = 0;
      let lastUi = 0;
      setAnalysisInfo(`Analizando ${totalFrames} fotogramas…`);
      setMoves([]);
      setMovesText("");
      setMovesDirty(false);

      for (let i = 0; i < totalFrames; i++) {
        if (cancelRef.current) break;
        const t = start + i * step;
        if (t > end) break;
        await seekVideo(v, t);
        wctx.drawImage(v, 0, 0, work.width, work.height);
        const image = wctx.getImageData(0, 0, work.width, work.height);
        const located = locateCubeBox(image);
        if (located) {
          trackedBox = smoothCubeBox(trackedBox, located, 0.55);
          boxLost = 0;
        } else {
          boxLost++;
          // Cube hidden for a while (hand covering it, camera pan): fall back to the
          // calibration coordinates until it is found again.
          if (boxLost > 12) trackedBox = null;
        }
        const frameFaces = trackedBox ? followCalibration(faces, anchorBox, trackedBox) : faces;
        const raw = sampleCalibrationRGB(image, frameFaces, n);
        const classified = classifyFaceSamples(raw, palette);
        const result = tracker.process(classified, (t - start) * 1000);
        if (result.moves.length > 0) detected = [...detected, ...result.moves];
        if (result.lost && result.mismatch > 2) lostCount++;

        const now = performance.now();
        if (now - lastUi > 160 || i === totalFrames - 1) {
          lastUi = now;
          setProgress((i + 1) / totalFrames);
          setMoves(detected);
          setMovesText(detected.map((m) => m.move).join(" "));
          setCurrentTime(v.currentTime);
          boxRef.current = trackedBox;
          setLiveBox(trackedBox);
          setFrameTick((x) => x + 1);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      await seekVideo(v, end);

      if (cancelRef.current) {
        toast("info", "Análisis cancelado");
        setAnalysisInfo("");
      } else {
        const solvedAtEnd = tracker.state.isSolved();
        setProgress(1);
        setLostFrames(lostCount);
        boxRef.current = trackedBox;
        setLiveBox(trackedBox);
        setFrameTick((x) => x + 1);
        setAnalysisInfo(
          detected.length > 0
            ? `Listo: ${detected.length} movimientos detectados en ${(end - start).toFixed(1)} s.${solvedAtEnd ? " · Cubo resuelto ✔" : ""}`
            : "No se detectaron movimientos. Revisa la calibración o el scramble.",
        );
        onUpdateVideo(video.id, {
          analysisMoves: detected,
          scramble,
          startMark: start,
          endMark: end,
          calibration: { faces, createdAt: Date.now() },
        });
        setMovesDirty(false);
        if (detected.length > 0) {
          toast(
            "success",
            solvedAtEnd ? "Análisis completado · cubo resuelto" : "Análisis completado",
            solvedAtEnd ? `${detected.length} movimientos detectados y el cubo queda resuelto.` : `${detected.length} movimientos detectados. Revisa y corrige si hace falta.`,
          );
        } else {
          toast("info", "Sin movimientos detectados", "La visión es experimental: ajusta las caras o corrige los giros a mano.");
        }
      }
    } catch (err) {
      setAnalysisInfo("");
      toast("error", "Error durante el análisis", err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
      cancelRef.current = false;
      setCurrentTime(v.currentTime);
    }
  };

  /* ---------------- Move editing ---------------- */
  const duration_s = endMark > startMark ? endMark - startMark : Math.max(0, duration - Math.max(0, startMark));

  const applyMovesText = () => {
    const tokens = tokenizeAlg(movesText);
    const base = startMark >= 0 ? startMark : 0;
    const totalMs = Math.max(1000, duration_s * 1000);
    const stepMs = tokens.length ? totalMs / (tokens.length + 1) : 0;
    const next: MoveToken[] = tokens.map((move, i) => ({ move, t: Math.round(stepMs * (i + 1)), confidence: 1 }));
    // Keep original timestamps when only the text has not changed order/length? Simpler: uniform timing.
    void base;
    setMoves(next);
    setMovesDirty(true);
    setLostFrames(null);
    onUpdateVideo(video.id, { analysisMoves: next });
    toast("success", "Movimientos actualizados", `${next.length} giros guardados en el video.`);
  };

  const appendMove = (mv: string) => {
    const last = moves[moves.length - 1];
    const totalMs = Math.max(1000, duration_s * 1000);
    const t = last ? Math.min(totalMs, last.t + 100) : Math.min(totalMs, 100);
    const next = [...moves, { move: mv, t: Math.round(t) }];
    setMoves(next);
    setMovesText(next.map((m) => m.move).join(" "));
    setMovesDirty(true);
    onUpdateVideo(video.id, { analysisMoves: next });
  };

  const removeLastMove = () => {
    const next = moves.slice(0, -1);
    setMoves(next);
    setMovesText(next.map((m) => m.move).join(" "));
    setMovesDirty(true);
    onUpdateVideo(video.id, { analysisMoves: next });
  };

  /* ---------------- Save solve ---------------- */
  const saveSolve = async () => {
    if (savedSolve) return;
    let finalMoves = moves;
    if (movesDirty && movesText.trim()) {
      const tokens = tokenizeAlg(movesText);
      const totalMs = Math.max(1, Math.round(duration_s * 1000));
      const stepMs = tokens.length ? totalMs / (tokens.length + 1) : 0;
      finalMoves = tokens.map((move, i) => ({ move, t: Math.round(stepMs * (i + 1)) }));
      setMoves(finalMoves);
      setMovesText(tokens.join(" "));
      setMovesDirty(false);
    }
    const timeMs = Math.round(Math.max(0, duration_s) * 1000);
    if (timeMs < 50) {
      toast("error", "Marca el inicio y el final del solve", "El tiempo entre marcas es demasiado corto.");
      return;
    }
    if (finalMoves.length === 0 && visionCapable) {
      const ok = window.confirm("No hay movimientos detectados. ¿Guardar el solve solo con el tiempo?");
      if (!ok) return;
    }
    setSaving(true);
    const computed = analyzeMoves(finalMoves, video.event, timeMs, scramble);
    const solve: Solve = {
      id: uid(),
      sessionId: "",
      event: video.event,
      scramble,
      moves: finalMoves,
      timeMs,
      source: "video",
      penalty: "OK",
      createdAt: Date.now(),
      videoId: video.id,
      videoStart: startMark >= 0 ? startMark : 0,
      videoEnd: endMark > 0 ? endMark : duration,
      phases: computed.phases,
      meta: computed,
      notes: `Importado desde el video «${video.name}»`,
    };
    const saved = await onSaveSolve(solve);
    setSaving(false);
    if (saved) {
      onUpdateVideo(video.id, { solveId: saved.id, analysisMoves: finalMoves });
      toast("success", "Solve guardado", `${cfg.name} · ${formatSolveTime(saved)} añadido a tu sesión.`);
    } else {
      toast("error", "No se pudo guardar el solve");
    }
  };

  const estimatedMs = Math.max(0, duration_s * 1000);
  const computedMeta = useMemo(() => (moves.length ? analyzeMoves(moves, video.event, Math.max(1, estimatedMs), scramble) : null), [moves, video.event, estimatedMs, scramble]);

  /** Solved state reached by applying the scramble followed by the detected/edited moves. */
  const solvedState = useMemo(() => {
    if (!visionCapable || moves.length === 0) return null;
    try {
      return applyAlgToSolved(n, [...tokenizeAlg(scramble), ...moves.map((m) => m.move)]).isSolved();
    } catch {
      return null;
    }
  }, [visionCapable, moves, scramble, n]);

  /* ---------------- Video clip export ---------------- */
  const exportBounds = useMemo(() => clipBounds(duration, startMark, endMark, exportTrim), [duration, startMark, endMark, exportTrim]);

  const exportClip = async () => {
    if (exporting) return;
    if (!exportBounds) {
      toast("error", "Rango no válido", "El final debe ser posterior al inicio y el video debe estar cargado.");
      return;
    }
    videoRef.current?.pause();
    exportCancelRef.current = { cancelled: false };
    setExporting(true);
    setExportProgress(0);
    try {
      const result = await exportVideoClip(
        {
          src: video.url,
          start: exportBounds.start,
          end: exportBounds.end,
          duration: exportBounds.duration,
          trim: exportTrim,
          filename: video.name,
          overlay: exportOverlay,
          showBox,
          overlayInfo: { moves: moves.map((m) => m.move), eventLabel: cfg.short },
          onProgress: (f) => setExportProgress(f),
          cancelSignal: exportCancelRef.current,
        },
        (canvas) => {
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) return null;
          try {
            return locateCubeBox(ctx.getImageData(0, 0, canvas.width, canvas.height));
          } catch {
            return null;
          }
        },
      );
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast("success", "Video exportado", `${result.filename} · ${formatBytes(result.blob.size)}`);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        toast("info", "Exportación cancelada");
      } else {
        toast("error", "No se pudo exportar el video", err instanceof Error ? err.message : String(err));
      }
    } finally {
      setExporting(false);
      setExportProgress(0);
    }
  };

  /* ---------------- Render ---------------- */
  return (
    <section className="card editor-card" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      <header className="editor-head">
        <div className="editor-head-left">
          <span className="event-pill" style={{ background: cfg.accent }}>
            {cfg.short}
          </span>
          <div>
            <h2 className="editor-title">{video.name}</h2>
            <p className="editor-sub">
              {fmtClock(duration)} · {formatBytes(video.size)} · subido el {formatDateTime(video.createdAt)}
            </p>
          </div>
        </div>
        <div className="editor-head-right">
          {solvedState && (
            <span className="tag ok big">
              <CheckCircle2 size={13} /> Cubo resuelto
            </span>
          )}
          {savedSolve && (
            <span className="tag ok big">
              <CheckCircle2 size={13} /> Solve guardado: {formatSolveTime(savedSolve)}
            </span>
          )}
          <button className="btn ghost sm" onClick={onClose}>
            <X size={14} /> Cerrar editor
          </button>
        </div>
      </header>

      <div className="editor-layout">
        {/* ---------- Left: player ---------- */}
        <div className="editor-left">
          <div className={`calib-bar ${calibrating ? "on" : ""}`}>
            <div className="calib-bar-text">
              <Crosshair size={15} />
              {calibrating ? (
                <span>
                  Arrastra los <b>4 vértices</b> de cada cara (U, F, R) hasta las esquinas de los stickers. Los colores de las caras son orientativos.
                </span>
              ) : (
                <span>
                  Calibración: {video.calibration ? "guardada" : "por defecto"} · {faces.map((f) => f.face).join(" · ")}
                </span>
              )}
            </div>
            <div className="calib-bar-actions">
              {!calibrating ? (
                <button
                  className="btn ghost sm"
                  disabled={analyzing}
                  onClick={() => {
                    const v = videoRef.current;
                    if (v) {
                      v.pause();
                      if (startMark > 0) v.currentTime = startMark + 0.01;
                    }
                    setCalibrating(true);
                  }}
                >
                  <Crosshair size={14} /> Calibrar caras
                </button>
              ) : (
                <>
                  <button
                    className="btn ghost sm"
                    onClick={() => {
                      const next = defaultCalibration(n);
                      setFaces(next);
                      setCalibDirty(true);
                    }}
                  >
                    <RotateCcw size={14} /> Restablecer
                  </button>
                  <button
                    className="btn primary sm"
                    onClick={() => {
                      setCalibrating(false);
                      saveCalibration();
                    }}
                  >
                    <CheckCircle2 size={14} /> Guardar calibración
                  </button>
                </>
              )}
            </div>
          </div>

          <div className={`player-wrap ${calibrating ? "calibrating" : ""}`} ref={wrapRef} style={{ aspectRatio: `${aspect}` }}>
            <video
              ref={videoRef}
              src={video.url}
              controls={!calibrating}
              playsInline
              preload="auto"
              onLoadedMetadata={onLoadedMetadata}
              onLoadedData={() => {
                setFrameTick((t) => t + 1);
                if (!calibrating && showBox) maybeLocateCurrentFrame();
              }}
              onDurationChange={() => {
                const v = videoRef.current;
                if (v && Number.isFinite(v.duration)) setDuration(v.duration);
                if (v && v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
              }}
              onTimeUpdate={(e) => {
                if (!calibrating) setCurrentTime(e.currentTarget.currentTime);
                if (!calibrating && !analyzing && showBox) maybeLocateCurrentFrame();
              }}
              onSeeked={(e) => {
                setCurrentTime(e.currentTarget.currentTime);
                setFrameTick((t) => t + 1);
              }}
            />
            <canvas
              ref={canvasRef}
              className={`calib-canvas ${calibrating ? "active" : ""}`}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
            {calibrating && (
              <div className="calib-hint">
                <Eye size={13} /> Vista de calibración · pausa el video en un fotograma con el cubo quieto y bien visible
              </div>
            )}
            {!calibrating && showBox && liveBox && (
              <div className="calib-hint box-hint">
                <Crosshair size={13} /> Recuadro del cubo en seguimiento
              </div>
            )}
          </div>

          {/* Marks */}
          <div className="marks-panel">
            <div className="mark-row">
              <span className="mark-label">
                <Scissors size={14} /> Inicio del solve
              </span>
              <span className="mark-value mono">{startMark >= 0 ? fmtClock(startMark) : "—"}</span>
              <div className="mark-actions">
                <button className="btn ghost sm" onClick={() => goto(Math.max(0, startMark - 0.5))} disabled={startMark < 0} title="Retroceder 0,5 s">
                  −0.5s
                </button>
                <button className="btn ghost sm" onClick={() => goto(startMark)} disabled={startMark < 0} title="Ir al inicio">
                  Ir
                </button>
                <button className="btn ghost sm" onClick={() => goto(Math.min(duration, startMark + 0.5))} disabled={startMark < 0} title="Avanzar 0,5 s">
                  +0.5s
                </button>
                <button className="btn primary sm" onClick={useCurrentAsStart} disabled={analyzing}>
                  <Scissors size={13} /> Marcar inicio aquí ({fmtClock(currentTime)})
                </button>
              </div>
            </div>
            <div className="mark-row">
              <span className="mark-label">
                <Scissors size={14} /> Final del solve
              </span>
              <span className="mark-value mono">{endMark > 0 ? fmtClock(endMark) : "—"}</span>
              <div className="mark-actions">
                <button className="btn ghost sm" onClick={() => goto(Math.max(0, endMark - 0.5))} disabled={endMark < 0} title="Retroceder 0,5 s">
                  −0.5s
                </button>
                <button className="btn ghost sm" onClick={() => goto(endMark)} disabled={endMark < 0} title="Ir al final">
                  Ir
                </button>
                <button className="btn ghost sm" onClick={() => goto(Math.min(duration, endMark + 0.5))} disabled={endMark < 0} title="Avanzar 0,5 s">
                  +0.5s
                </button>
                <button className="btn primary sm" onClick={useCurrentAsEnd} disabled={analyzing}>
                  <Scissors size={13} /> Marcar final aquí ({fmtClock(currentTime)})
                </button>
              </div>
            </div>
            <div className="mark-summary">
              <span>
                <Timer size={14} /> Tiempo del solve: <b className="mono">{fmtClock(duration_s)}</b>
              </span>
              {computedMeta && moves.length > 0 && (
                <span>
                  {computedMeta.htm} movs · TPS <b className="mono">{computedMeta.tps.toFixed(2)}</b>
                </span>
              )}
              {startMark > 0 && <span className="muted">La reconstrucción se guarda con marcas de tiempo desde el inicio.</span>}
            </div>
          </div>

          {/* Export clip */}
          <div className={`export-panel ${exporting ? "is-exporting" : ""}`}>
            <div className="export-head">
              <span className="mark-label">
                <Download size={14} /> Exportar video
              </span>
              <span className="mark-value mono">
                {exportBounds ? `${fmtClock(exportBounds.end - exportBounds.start)}` : "—"}
              </span>
              <div className="export-options">
                <label className="check-inline">
                  <input type="checkbox" checked={exportTrim} onChange={(e) => setExportTrim(e.target.checked)} disabled={exporting} />
                  <span>Solo entre marcas ({fmtClock(startMark >= 0 ? startMark : 0)} – {fmtClock(endMark > 0 ? endMark : duration)})</span>
                </label>
                <label className="check-inline">
                  <input type="checkbox" checked={exportOverlay} onChange={(e) => setExportOverlay(e.target.checked)} disabled={exporting} />
                  <span>Tiempo y giros</span>
                </label>
                <label className="check-inline">
                  <input type="checkbox" checked={showBox} onChange={(e) => setShowBox(e.target.checked)} disabled={exporting} />
                  <span>Recuadro del cubo</span>
                </label>
              </div>
              <div className="export-actions">
                {!exporting ? (
                  <button className="btn ghost sm" onClick={() => void exportClip()} disabled={analyzing || !exportBounds}>
                    <Download size={14} /> Exportar clip
                  </button>
                ) : (
                  <button
                    className="btn danger-ghost sm"
                    onClick={() => {
                      exportCancelRef.current.cancelled = true;
                    }}
                  >
                    <Square size={12} /> Cancelar exportación
                  </button>
                )}
                <span className="hint-inline">Se renderiza en tiempo real y se descarga en MP4 o WebM según el navegador.</span>
              </div>
              {exporting && (
                <div className="analysis-progress">
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${Math.round(exportProgress * 100)}%` }} />
                  </div>
                  <span className="mono">{Math.round(exportProgress * 100)}%</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ---------- Right: panel ---------- */}
        <div className="editor-right">
          <section className="editor-block">
            <div className="section-label">
              <span>1 · Scramble del intento</span>
              <span className="section-hint">necesario para la visión</span>
            </div>
            <textarea
              className="input mono scramble-input"
              rows={cfg.id === "minx" ? 7 : 3}
              placeholder={`Pega o genera el scramble de ${cfg.name}…`}
              value={scramble}
              onChange={(e) => setScramble(e.target.value)}
              onBlur={() => {
                if ((video.scramble || "") !== scramble) onUpdateVideo(video.id, { scramble });
              }}
              disabled={analyzing}
            />
            <div className="editor-row">
              <button className="btn ghost sm" onClick={handleGenerateScramble} disabled={scrambleLoading || analyzing}>
                <RefreshCw size={14} className={scrambleLoading ? "spin" : ""} /> Generar scramble {cfg.short}
              </button>
              <button
                className="btn ghost sm"
                onClick={() => {
                  patchScramble("");
                  toast("info", "Scramble vaciado");
                }}
                disabled={!scramble || analyzing}
              >
                Limpiar
              </button>
              <span className="hint-inline">Usa el scramble exacto que aplicaste antes de grabar.</span>
            </div>
          </section>

          <section className="editor-block">
            <div className="section-label">
              <span>2 · Seguimiento de giros</span>
              <span className="section-hint">{visionCapable ? "beta" : "solo revisión"}</span>
            </div>
            {visionCapable ? (
              <>
                <div className="analyze-row">
                  {!analyzing ? (
                    <button
                      className="btn primary"
                      onClick={analyze}
                      disabled={!scramble.trim() || duration_s < 0.2 || exporting}
                      title={!scramble.trim() ? "Define primero el scramble" : "Analizar el video entre las marcas"}
                    >
                      <Wand2 size={16} /> Analizar movimientos
                    </button>
                  ) : (
                    <button
                      className="btn danger-ghost"
                      onClick={() => {
                        cancelRef.current = true;
                      }}
                    >
                      <X size={15} /> Cancelar análisis
                    </button>
                  )}
                  <span className="hint-inline">
                    {analyzing ? analysisInfo : "La visión lee las 3 caras calibradas y deduce cada giro comparándolo con el estado del scramble."}
                  </span>
                </div>
                {(analyzing || progress > 0) && (
                  <div className="analysis-progress">
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
                    </div>
                    <span className="mono">{Math.round(progress * 100)}%</span>
                  </div>
                )}
                {lostFrames !== null && lostFrames > 0 && !analyzing && (
                  <div className="inline-warn">
                    <AlertTriangle size={15} />
                    <span>
                      {lostFrames} fotogramas no encajaron con ningún giro (giros en caras ocultas, rotaciones del cubo o tapados por la mano). Corrige la secuencia a mano
                      más abajo.
                    </span>
                  </div>
                )}
                {solvedState !== null && !analyzing && (
                  solvedState ? (
                    <div className="inline-ok">
                      <CheckCircle2 size={15} />
                      <span>¡Cubo resuelto! El scramble y los movimientos {movesDirty ? "escritos" : "detectados"} devuelven el cubo a su estado resuelto.</span>
                    </div>
                  ) : (
                    <div className="inline-warn">
                      <AlertTriangle size={15} />
                      <span>
                        El estado final no está resuelto: puede faltar algún giro, sobrar uno o haberse detectado mal. Revisa la secuencia o el scramble antes de guardar.
                      </span>
                    </div>
                  )
                )}
              </>
            ) : (
              <div className="inline-warn">
                <AlertTriangle size={15} />
                <span>
                  El seguimiento automático de giros solo está disponible para 2x2, 3x3 y 3x3 OH. En {cfg.name} puedes revisar el video, marcar inicio y final, y guardar el
                  solve con su tiempo; también puedes añadir giros a mano si los necesitas para el análisis.
                </span>
              </div>
            )}
          </section>

          <section className="editor-block">
            <div className="section-label">
              <span>3 · Movimientos {moves.length > 0 ? `(${moves.length})` : ""}</span>
              <span className="section-hint">editable · corrige lo que la visión no vio</span>
            </div>
            {!visionCapable && moves.length === 0 && (
              <p className="fine-print" style={{ marginTop: 0 }}>
                Añade giros con el teclado o pega la solución si quieres análisis de fases, pausas y TPS. Sin giros se guardará solo el tiempo.
              </p>
            )}
            <textarea
              className="input mono moves-input"
              rows={3}
              placeholder={visionCapable ? "Los giros detectados aparecerán aquí y podrás editarlos…" : "Opcional: pega o escribe la solución separada por espacios…"}
              value={movesText}
              onChange={(e) => {
                setMovesText(e.target.value);
                setMovesDirty(true);
              }}
              disabled={analyzing}
            />
            <div className="editor-row">
              <button
                className="btn ghost sm"
                onClick={applyMovesText}
                disabled={analyzing || (!movesDirty && tokenizeAlg(movesText).length === moves.length)}
                title="Convierte el texto en la lista de movimientos. El tiempo se reparte de forma uniforme entre las marcas."
              >
                <Save size={14} /> Aplicar cambios
              </button>
              <button className="btn ghost sm" onClick={removeLastMove} disabled={analyzing || moves.length === 0}>
                Quitar último
              </button>
              <button
                className="btn ghost sm"
                onClick={() => {
                  setMoves([]);
                  setMovesText("");
                  setMovesDirty(false);
                  setLostFrames(null);
                  onUpdateVideo(video.id, { analysisMoves: [] });
                }}
                disabled={analyzing || (moves.length === 0 && !movesText.trim())}
              >
                Vaciar
              </button>
            </div>
            {cfg.cubic && (
              <div className="append-pad">
                <span className="mini-label">Añadir giro al final</span>
                <div className="append-keys">
                  {cfg.padMoves.slice(0, 8).map((base) => (
                    <span key={base} className="append-group">
                      <button className="pad-key sm" onClick={() => appendMove(base)} disabled={analyzing}>
                        {base}
                      </button>
                      <button className="pad-key sm" onClick={() => appendMove(`${base}'`)} disabled={analyzing}>
                        {base}'
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {moves.length > 0 && (
              <div className="detected-moves">
                <MoveStream moves={moves} compact showTimes autoScroll={false} />
              </div>
            )}
            {movesDirty && <p className="fine-print">Hay cambios sin aplicar en el texto: pulsa «Aplicar cambios» o se aplicarán solos al guardar el solve.</p>}
          </section>

          <section className="editor-block save-block">
            <div className="save-summary">
              <div>
                <span className="mini-label">Resultado</span>
                <b className="save-time mono">{fmtClock(duration_s)}</b>
              </div>
              <div className="save-facts">
                <span>
                  <b>{moves.length}</b> movimientos
                </span>
                <span>
                  <b>{computedMeta ? computedMeta.pauseCount : 0}</b> pausas
                </span>
                <span>
                  <b>{computedMeta ? computedMeta.tps.toFixed(2) : "0.00"}</b> TPS
                </span>
              </div>
            </div>
            <button className="btn primary save-btn" onClick={saveSolve} disabled={saving || Boolean(savedSolve) || duration_s < 0.05 || analyzing}>
              {saving ? <Loader2 size={16} className="spin" /> : savedSolve ? <CheckCircle2 size={16} /> : <Plus size={16} />}
              {savedSolve ? "Solve ya guardado" : saving ? "Guardando…" : `Guardar como solve de ${cfg.short}`}
            </button>
            <p className="fine-print">
              Se guarda en la sesión activa de {cfg.name} con fuente «Video», el scramble, los movimientos y el enlace a este video y sus marcas.
            </p>
            {!visionCapable && moves.length === 0 && (
              <p className="fine-print">
                <Sparkles size={12} style={{ verticalAlign: "-2px" }} /> Sin movimientos registrados el solve se guarda solo con su tiempo.
              </p>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
