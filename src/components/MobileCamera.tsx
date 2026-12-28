import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, CameraOff, CircleAlert, RefreshCw, RotateCcw, ScanLine, Wifi } from "lucide-react";
import { applyAlgToSolved, type CubeState } from "../lib/cubeState";
import { tokenizeAlg } from "../lib/notation";
import {
  VisionTracker,
  bilinear,
  calibratePalette,
  calibrationQuality,
  classifyFaceSamples,
  liveCameraCalibration,
  sampleCalibrationRGB,
  type Quad,
  type RGB,
} from "../lib/vision";
import type { CameraPeerState, CameraPeerStatus } from "../lib/bridge";
import type { RoomApi } from "../hooks/useRoom";
import type { MoveToken } from "../../shared/types";

const TRACK_N = 3;
const SAMPLE_INTERVAL_MS = 110;
const FRAME_INTERVAL_MS = 1000;

function cameraErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Permiso de cámara denegado. Permite la cámara en los ajustes del navegador y vuelve a intentarlo.";
      case "NotFoundError":
      case "OverconstrainedError":
        return "No se encontró ninguna cámara en este dispositivo.";
      case "NotReadableError":
        return "La cámara está siendo usada por otra aplicación. Ciérrala y reinténtalo.";
      default:
        break;
    }
  }
  return err instanceof Error ? err.message : "No se pudo acceder a la cámara.";
}

/** SVG overlay matching the three sampled face quads (U, F, R). */
function CameraGuide({ aspect, faded }: { aspect: number; faded: boolean }) {
  const faces = useMemo(() => liveCameraCalibration(), []);
  const h = 100 / aspect;
  const grid = useMemo(() => {
    const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (const face of faces) {
      const quad = face.quad as Quad;
      for (let i = 1; i < TRACK_N; i++) {
        const u = i / TRACK_N;
        const a = bilinear(quad, u, 0);
        const b = bilinear(quad, u, 1);
        lines.push({ x1: a[0] * 100, y1: a[1] * h, x2: b[0] * 100, y2: b[1] * h });
        const c = bilinear(quad, 0, u);
        const d = bilinear(quad, 1, u);
        lines.push({ x1: c[0] * 100, y1: c[1] * h, x2: d[0] * 100, y2: d[1] * h });
      }
    }
    return lines;
  }, [faces, h]);
  return (
    <svg className={`camera-calib ${faded ? "faded" : ""}`} viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {faces.map((face) => {
        const quad = face.quad as Quad;
        const points = quad.map(([x, y]) => `${x * 100},${y * h}`).join(" ");
        const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
        const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
        return (
          <g key={face.face}>
            <polygon points={points} />
            <text x={cx * 100} y={cy * h + 1.2} textAnchor="middle">
              {face.face}
            </text>
          </g>
        );
      })}
      {grid.map((l, i) => (
        <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
      ))}
    </svg>
  );
}

/** Phone camera input. The computer supplies the active scramble through the room. */
export function MobileCamera({ room }: { room: RoomApi }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const trackerRef = useRef<VisionTracker | null>(null);
  const paletteRef = useRef<RGB[] | null>(null);
  const expectedRef = useRef<CubeState | null>(null);
  const lastSampleRef = useRef(0);
  const calibFramesRef = useRef(0);
  const activeRef = useRef(false);
  const mountedRef = useRef(true);
  const phaseRef = useRef<CameraPeerState>("idle");
  const calibratedRef = useRef(false);
  const movesCountRef = useRef(0);
  const lastMoveRef = useRef<string | undefined>(undefined);
  const syncRef = useRef(room.cameraStart);
  syncRef.current = room.cameraStart;

  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState<CameraPeerState>("idle");
  const [status, setStatus] = useState("Conecta este móvil a la sala como Cámara y pulsa «Activar cámara».");
  const [error, setError] = useState("");
  const [moves, setMoves] = useState<MoveToken[]>([]);
  const [aspect, setAspect] = useState(16 / 9);

  const applyStatus = useCallback(
    (state: CameraPeerState, text: string, extra?: { calibrated?: boolean; moves?: number; lastMove?: string | null; message?: string }) => {
      if (extra?.calibrated !== undefined) calibratedRef.current = extra.calibrated;
      if (extra?.moves !== undefined) movesCountRef.current = extra.moves;
      if (extra && "lastMove" in extra) lastMoveRef.current = extra.lastMove || undefined;
      phaseRef.current = state;
      setPhase(state);
      setStatus(text);
      const payload: CameraPeerStatus = {
        state,
        active: activeRef.current,
        calibrated: calibratedRef.current,
        moves: movesCountRef.current,
        lastMove: lastMoveRef.current,
        message: extra?.message,
        event: syncRef.current?.event,
        name: room.deviceName,
      };
      room.publishCameraStatus(payload);
    },
    [room.publishCameraStatus, room.deviceName],
  );

  const stop = useCallback(
    (nextText = "Cámara detenida. Pulsa «Activar cámara» para reanudar.") => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      activeRef.current = false;
      calibratedRef.current = false;
      if (videoRef.current) videoRef.current.srcObject = null;
      if (mountedRef.current) setActive(false);
      if (room.role === "camera" && room.status === "open") applyStatus("idle", nextText, { calibrated: false, moves: movesCountRef.current });
    },
    [applyStatus, room.role, room.status],
  );

  /* Announce camera presence / clean up on unmount or room change. */
  useEffect(() => {
    mountedRef.current = true;
    if (room.role === "camera" && room.status === "open" && !activeRef.current) {
      applyStatus("idle", "Cámara lista. Pulsa «Activar cámara» para empezar.", { calibrated: false });
    }
    return () => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      activeRef.current = false;
      calibratedRef.current = false;
      if (room.role === "camera") {
        room.publishCameraStatus({
          state: "off",
          active: false,
          calibrated: false,
          moves: movesCountRef.current,
          lastMove: lastMoveRef.current,
          name: room.deviceName,
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.role, room.status]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const start = async () => {
    setError("");
    if (room.role !== "camera" || room.status !== "open") {
      setError("Primero conecta este teléfono a la sala usando el modo Cámara.");
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = "La cámara requiere HTTPS (o localhost) y un navegador compatible.";
      setError(msg);
      applyStatus("unsupported", msg, { message: msg });
      return;
    }
    try {
      stop();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          aspectRatio: { ideal: 16 / 9 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      if (video.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight);
      const track = stream.getVideoTracks()[0];
      track?.addEventListener("ended", () => {
        if (activeRef.current) {
          stop("La cámara se detuvo inesperadamente.");
          setError("La cámara del móvil se detuvo. Pulsa «Activar cámara» para reanudar.");
        }
      });
      activeRef.current = true;
      calibratedRef.current = false;
      movesCountRef.current = 0;
      lastMoveRef.current = undefined;
      setMoves([]);
      setActive(true);
      const sync = syncRef.current;
      applyStatus(
        sync ? "calibrating" : "idle",
        sync
          ? "Solve en curso en el ordenador. Mantén el cubo quieto dentro del recuadro para calibrar."
          : "Cámara activa. Esperando a que pulses Start en el ordenador.",
        { calibrated: false, moves: 0, lastMove: null },
      );
    } catch (e) {
      const msg = cameraErrorMessage(e);
      stop();
      setError(msg);
      applyStatus("unsupported", msg, { message: msg });
    }
  };

  const restartTracking = () => {
    const sync = syncRef.current;
    if (!sync || !activeRef.current) return;
    const faces = liveCameraCalibration();
    trackerRef.current = new VisionTracker(TRACK_N, faces.map((f) => f.face), sync.scramble);
    paletteRef.current = null;
    expectedRef.current = applyAlgToSolved(TRACK_N, tokenizeAlg(sync.scramble));
    calibratedRef.current = false;
    calibFramesRef.current = 0;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    setMoves([]);
    applyStatus("calibrating", "Seguimiento reiniciado. Mantén el cubo en la posición del scramble dentro del recuadro…", {
      calibrated: false,
      moves: 0,
      lastMove: null,
    });
  };

  const recalibrate = () => {
    const tracker = trackerRef.current;
    if (!tracker || !activeRef.current) return;
    paletteRef.current = null;
    expectedRef.current = tracker.state.clone();
    calibratedRef.current = false;
    calibFramesRef.current = 0;
    applyStatus("calibrating", "Recalibrando colores con el estado actual del cubo. Mantenlo quieto en el recuadro…", { calibrated: false });
  };

  /* Tracking loop bound to the active solve sent by the computer. */
  useEffect(() => {
    const sync = room.cameraStart;
    if (!active || !sync || !videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setError("No se pudo iniciar el análisis de imagen.");
      return;
    }
    const faces = liveCameraCalibration();
    const tracker = new VisionTracker(TRACK_N, faces.map((f) => f.face), sync.scramble);
    trackerRef.current = tracker;
    paletteRef.current = null;
    expectedRef.current = applyAlgToSolved(TRACK_N, tokenizeAlg(sync.scramble));
    calibratedRef.current = false;
    calibFramesRef.current = 0;
    lastSampleRef.current = 0;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    syncRef.current = sync;
    setMoves([]);
    applyStatus("calibrating", "Solve iniciado en el ordenador. Coloca el cubo quieto dentro del recuadro (caras U, F y R visibles)…", {
      calibrated: false,
      moves: 0,
      lastMove: null,
    });

    const tick = (now: number) => {
      if (!activeRef.current || !streamRef.current) return;
      rafRef.current = requestAnimationFrame(tick);
      if (!video.videoWidth || !video.videoHeight) return;
      if (now - lastSampleRef.current < SAMPLE_INTERVAL_MS) return;
      lastSampleRef.current = now;

      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.max(64, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(64, Math.round(video.videoHeight * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);

      const tr = trackerRef.current;
      if (!tr) return;
      const raw = sampleCalibrationRGB(image, faces, TRACK_N);

      if (!paletteRef.current) {
        calibFramesRef.current++;
        const expected = expectedRef.current;
        if (!expected) return;
        const palette = calibratePalette(TRACK_N, faces, expected, raw);
        const classified = classifyFaceSamples(raw, palette);
        const quality = calibrationQuality(classified, tr.state, faces.map((f) => f.face), TRACK_N);
        const visible = quality.known >= Math.ceil(quality.total * 0.75);
        if (visible && quality.ratio >= 0.8) {
          paletteRef.current = palette;
          calibratedRef.current = true;
          applyStatus("tracking", "Colores calibrados. Gira el cubo con normalidad: cada giro se envía al ordenador.", { calibrated: true });
        } else if (calibFramesRef.current === 12) {
          applyStatus(
            "calibrating",
            "Aún no se reconoce el cubo: colócalo mezclado según el scramble y pulsa «Reiniciar seguimiento».",
            { calibrated: false },
          );
        }
        return;
      }

      const result = tr.process(classifyFaceSamples(raw, paletteRef.current), now);
      if (result.moves.length > 0) {
        movesCountRef.current += result.moves.length;
        const last = result.moves[result.moves.length - 1].move;
        lastMoveRef.current = last;
        setMoves((old) => [...old, ...result.moves]);
        // The laptop timestamps each move with its own clock; the phone time is not used.
        for (const m of result.moves) room.publishCameraMove(m.move, 0);
        applyStatus("tracking", `Giro detectado: ${result.moves.map((m) => m.move).join(" ")}`, {
          calibrated: true,
          moves: movesCountRef.current,
          lastMove: last,
        });
      } else if (result.lost && phaseRef.current !== "lost") {
        applyStatus("lost", "Seguimiento perdido: reorienta el cubo o pulsa «Reiniciar seguimiento».", { calibrated: true });
      } else if (!result.lost && phaseRef.current === "lost" && result.matched) {
        applyStatus("tracking", "Seguimiento recuperado. Los giros se envían al ordenador.", { calibrated: true });
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      calibratedRef.current = false;
      if (activeRef.current && mountedRef.current && room.role === "camera" && room.status === "open") {
        applyStatus("idle", "Solve detenido en el ordenador. Listo para el siguiente: pulsa Start allí.", { calibrated: false });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, room.cameraStart?.nonce]);

  /* Lightweight live preview for the computer, independent from the solve tracking. */
  useEffect(() => {
    if (!active || !room.cameraWatch) return;
    const sendFrame = () => {
      const video = videoRef.current;
      const frameCanvas = frameCanvasRef.current;
      if (!video || !frameCanvas || !video.videoWidth) return;
      const fctx = frameCanvas.getContext("2d");
      if (!fctx) return;
      const fw = 320;
      const fh = Math.max(120, Math.round((fw * video.videoHeight) / video.videoWidth));
      if (frameCanvas.width !== fw || frameCanvas.height !== fh) {
        frameCanvas.width = fw;
        frameCanvas.height = fh;
      }
      fctx.drawImage(video, 0, 0, fw, fh);
      try {
        room.publishCameraFrame(frameCanvas.toDataURL("image/jpeg", 0.5));
      } catch {
        /* ignore encoder hiccups */
      }
    };
    sendFrame();
    const timer = window.setInterval(sendFrame, FRAME_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active, room.cameraWatch, room.publishCameraFrame]);

  const isSync = Boolean(room.cameraStart);
  const phaseLabel =
    phase === "tracking" ? "En vivo" : phase === "calibrating" ? "Calibrando" : phase === "lost" ? "Perdido" : phase === "unsupported" ? "No disponible" : active ? "Cámara activa" : "Lista";

  return (
    <section className="card mobile-camera-card">
      <header className="conn-head">
        <span className="conn-icon ble">
          <ScanLine size={20} />
        </span>
        <div>
          <h2>Cámara del móvil · seguimiento en directo</h2>
          <p>El ordenador controla el timer; este móvil enfoca el cubo, detecta los giros y los transmite.</p>
        </div>
        <span className={`conn-badge ${active ? (phase === "lost" || phase === "unsupported" ? "connecting" : "connected") : "idle"}`}>{phaseLabel}</span>
      </header>
      <div className="mobile-camera-body">
        <div className="camera-preview" style={{ aspectRatio: String(aspect) }}>
          <video ref={videoRef} muted playsInline />
          {active && <CameraGuide aspect={aspect} faded={phase === "tracking" || phase === "lost"} />}
          {!active && (
            <div className="camera-placeholder">
              <Camera size={28} />
              <b>Vista previa de cámara</b>
              <small>Se solicitará permiso al activarla.</small>
            </div>
          )}
          {active && (
            <span className="camera-live-chip">
              <i /> {room.cameraWatch ? "El ordenador está viendo esta cámara" : isSync ? "Solve sincronizado" : "Esperando al ordenador"}
            </span>
          )}
        </div>
        <div className="camera-actions">
          {active ? (
            <>
              <button className="btn danger-ghost" onClick={() => stop()}>
                <CameraOff size={15} /> Detener cámara
              </button>
              {isSync && phase !== "calibrating" && (
                <button className="btn ghost" onClick={recalibrate} title="Volver a calibrar los colores del cubo con la imagen actual">
                  <RefreshCw size={15} /> Recalibrar colores
                </button>
              )}
              {isSync && (
                <button className="btn ghost" onClick={restartTracking} title="Reiniciar el seguimiento desde el estado del scramble">
                  <RotateCcw size={15} /> Reiniciar seguimiento
                </button>
              )}
            </>
          ) : (
            <button className="btn primary" onClick={start}>
              <Camera size={15} /> Activar cámara
            </button>
          )}
          <span className="camera-status">{status}</span>
        </div>
        {error && (
          <p className="camera-error">
            <CircleAlert size={14} />
            {error}
          </p>
        )}
        {room.role !== "camera" && (
          <p className="camera-error">
            <Wifi size={14} />
            Conecta primero este teléfono a la sala en modo Cámara.
          </p>
        )}
        <div className="camera-moves">
          <b>Movimientos detectados</b>
          <code>{moves.length ? moves.map((m) => m.move).join(" ") : "—"}</code>
          <small>
            {moves.length} giros · seguimiento experimental 3×3 · {room.cameraStart ? `scramble sincronizado (${room.cameraStart.event.toUpperCase()})` : "sin solve activo"}
          </small>
        </div>
        <p className="camera-note">
          No hace falta escribir el scramble en el teléfono: viaja automáticamente al pulsar Start en el ordenador. Mantén el cubo centrado en el recuadro con las caras
          superior (U), frontal (F) y derecha (R) visibles, con buena luz y sin tapar pegatinas con los dedos. Si el seguimiento se pierde, reorienta el cubo o pulsa
          «Reiniciar seguimiento». La detección visual es experimental y puede necesitar correcciones.
        </p>
        <canvas ref={canvasRef} hidden />
        <canvas ref={frameCanvasRef} hidden />
      </div>
    </section>
  );
}
