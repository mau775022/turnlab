import { useEffect, useState, type RefObject } from "react";
import { Box, Grid3x3, Radio, ScanEye } from "lucide-react";
import type { CubeState } from "../lib/cubeState";
import type { EventConfig } from "../lib/events";
import { Cube3D, type Cube3DHandle } from "./Cube3D";
import { Net2D } from "./Net2D";
import { PuzzleArt } from "./PuzzleArt";

interface CubeStageProps {
  cfg: EventConfig;
  cubeRef: RefObject<Cube3DHandle | null>;
  state: CubeState | null;
  stateVersion: number;
  phase: "idle" | "inspection" | "running";
  autoRotate: boolean;
  connected: boolean;
  cameraConnected?: boolean;
  deviceName?: string;
  hasScramble: boolean;
}

export function CubeStage({
  cfg,
  cubeRef,
  state,
  stateVersion,
  phase,
  autoRotate,
  connected,
  cameraConnected = false,
  deviceName,
  hasScramble,
}: CubeStageProps) {
  const [showNet, setShowNet] = useState(false);
  const [showLive, setShowLive] = useState(false);

  useEffect(() => {
    setShowNet(false);
    setShowLive(false);
  }, [cfg.id]);

  const statusText =
    phase === "running"
      ? "Resolviendo"
      : phase === "inspection"
        ? "Inspección"
        : cameraConnected
          ? "Cámara móvil conectada"
          : connected
            ? "Cubo conectado"
            : hasScramble
              ? "Listo"
              : "Sin scramble";

  return (
    <div className="cube-viewport" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      {cfg.cubic ? (
        <>
          <div className="cube3d-layer" style={{ visibility: showNet ? "hidden" : "visible" }}>
            <Cube3D ref={cubeRef} n={cfg.n!} autoRotate={autoRotate} />
          </div>
          {showNet && state && (
            <div className="net-layer">
              <Net2D state={state} />
            </div>
          )}
          {cameraConnected && state && (
            <div className="camera-cube-corner">
              <b>Estado del cubo · en vivo</b>
              <Net2D state={state} />
            </div>
          )}
          <div className="viewport-badges">
            <span className="vp-badge">
              <Box size={13} /> {cfg.short} · {cfg.n}x{cfg.n}
            </span>
            <span className={`vp-status ${phase}`}>
              <i /> {statusText}
            </span>
          </div>
          <div className="viewport-actions">
            {(connected || cameraConnected) && (
              <button
                className={`vp-chip ${showLive ? "on" : ""}`}
                onClick={() => setShowLive((v) => !v)}
                title={cameraConnected ? "Cámara móvil conectada" : deviceName || "Dispositivo conectado"}
              >
                <Radio size={13} /> {showLive ? "Ocultar sensor" : cameraConnected ? "Cámara" : "Sensor"}
              </button>
            )}
            <button className="vp-chip" onClick={() => setShowNet((v) => !v)}>
              {showNet ? <ScanEye size={13} /> : <Grid3x3 size={13} />}
              {showNet ? "Cubo 3D" : "Net 2D"}
            </button>
          </div>
          {showLive && (
            <div className="sensor-overlay">
              <div className="sensor-title">
                <Radio size={14} /> {cameraConnected ? "Cámara móvil · seguimiento visual" : deviceName || "Cubo inteligente"}
              </div>
              <div className="sensor-rings">
                <span />
                <span />
                <span />
              </div>
              <div className="sensor-sub">{cameraConnected ? "Los giros detectados se reflejan en este cubo 3D" : "Transmitiendo giros en tiempo real"}</div>
            </div>
          )}
          {!showNet && (
            <div className="viewport-hint">
              <span>Arrastra para girar</span>
              <span>·</span>
              <span>Scroll para zoom</span>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="viewport-badges">
            <span className="vp-badge">
              <Box size={13} /> {cfg.short}
            </span>
            <span className={`vp-status ${phase}`}>
              <i /> {statusText}
            </span>
          </div>
          <PuzzleArt kind={cfg.puzzle} accent={cfg.accent} />
        </>
      )}
      <span className="sr-only" data-state-version={stateVersion} />
    </div>
  );
}
