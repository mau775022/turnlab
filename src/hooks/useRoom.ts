import { useCallback, useEffect, useRef, useState } from "react";
import type { EventId, MoveToken } from "../../shared/types";
import {
  RoomClient,
  type CameraCommand,
  type CameraCommandEvent,
  type CameraPeerStatus,
  type PresenceCounts,
  type RoomRole,
  type RoomStatePayload,
  type TransportInfo,
} from "../lib/bridge";

export type { RoomRole };

export interface MirrorState {
  active: boolean;
  startedAt: number | null;
  moves: MoveToken[];
  event: EventId;
  scramble: string;
  sourceName?: string;
  finalMs: number | null;
}

export interface CameraStartInfo {
  event: EventId;
  scramble: string;
  startedAt: number;
  nonce: number;
}

export type RoomStatus = "idle" | "connecting" | "open" | "closed";

const EMPTY_MIRROR: MirrorState = {
  active: false,
  startedAt: null,
  moves: [],
  event: "333",
  scramble: "",
  sourceName: undefined,
  finalMs: null,
};

const EMPTY_COUNTS: PresenceCounts = { source: 0, camera: 0, viewer: 0 };

function defaultDeviceName(): string {
  try {
    const ua = navigator.userAgent || "";
    if (/Android|iPhone|iPad|Mobile/i.test(ua)) return "Móvil";
    return "Escritorio";
  } catch {
    return "Dispositivo";
  }
}

function countsReset(role: RoomRole): PresenceCounts {
  return { source: role === "source" ? 1 : 0, camera: role === "camera" ? 1 : 0, viewer: role === "viewer" ? 1 : 0 };
}

/**
 * Computer ↔ phone live bridge client.
 *
 * - `source`: the laptop timer broadcast to the room; accepts moves detected by a `camera`.
 * - `camera`: the phone camera that analyses turns and streams them to the source.
 * - `viewer`: spectators mirroring the solve in real time.
 */
export function useRoom() {
  const [status, setStatus] = useState<RoomStatus>("idle");
  const [role, setRole] = useState<RoomRole | null>(null);
  const [roomCode, setRoomCode] = useState("");
  const [clients, setClients] = useState(0);
  const [counts, setCounts] = useState<PresenceCounts>(EMPTY_COUNTS);
  const [transport, setTransport] = useState<TransportInfo | null>(null);
  const [mirror, setMirror] = useState<MirrorState>(EMPTY_MIRROR);
  const [cameraStart, setCameraStart] = useState<CameraStartInfo | null>(null);
  const [prepared, setPrepared] = useState<{ event: EventId; scramble: string } | null>(null);
  const [cameraMoves, setCameraMoves] = useState<MoveToken[]>([]);
  const [cameraStatus, setCameraStatus] = useState<CameraPeerStatus | null>(null);
  const [cameraFrame, setCameraFrame] = useState<string | null>(null);
  const [cameraWatch, setCameraWatchState] = useState(false);
  const [cameraCommand, setCameraCommand] = useState<CameraCommandEvent | null>(null);
  const cameraCommandSeqRef = useRef(0);
  const [deviceName] = useState(defaultDeviceName);
  const clientRef = useRef<RoomClient | null>(null);
  const roleRef = useRef<RoomRole | null>(null);
  const nameRef = useRef(deviceName);
  const sourceStateRef = useRef<RoomStatePayload>({ moves: [], startedAt: null, event: "333", scramble: "", sourceName: deviceName });
  /** Newest camera frame timestamp already shown; older (late/queued) frames are dropped. */
  const lastCameraFrameTsRef = useRef(0);

  const join = useCallback(
    (code: string, nextRole: RoomRole, name?: string) => {
      clientRef.current?.close();
      const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "LOBBY";
      const cleanName = (name || deviceName).slice(0, 30);
      const client = new RoomClient(clean, nextRole, cleanName);
      clientRef.current = client;
      roleRef.current = nextRole;
      nameRef.current = cleanName;
      sourceStateRef.current = { moves: [], startedAt: null, event: "333", scramble: "", sourceName: cleanName };
      client.setStateProvider(() => sourceStateRef.current);
      setRole(nextRole);
      setRoomCode(clean);
      setStatus("connecting");
      setClients(1);
      setCounts(countsReset(nextRole));
      setTransport(null);
      setMirror(EMPTY_MIRROR);
      setCameraStart(null);
      setPrepared(null);
      setCameraMoves([]);
      setCameraStatus(null);
      setCameraFrame(null);
      setCameraWatchState(false);
      setCameraCommand(null);
      lastCameraFrameTsRef.current = 0;

      client.connect({
        onStatus: (s) => {
          if (clientRef.current !== client) return;
          setStatus(s === "error" ? "closed" : s);
        },
        onTransport: (info) => {
          if (clientRef.current !== client) return;
          setTransport(info);
        },
        onRoom: (info) => {
          if (clientRef.current !== client) return;
          setClients(info.clients);
          const st = info.state;
          if (roleRef.current === "camera") {
            if (st?.startedAt && st.scramble) {
              const nonce = st.startedAt;
              const scramble = st.scramble;
              const event = (st.event as EventId) || "333";
              setCameraStart((prev) =>
                prev && prev.nonce === nonce && prev.scramble === scramble && prev.event === event
                  ? prev
                  : { event, scramble, startedAt: nonce, nonce },
              );
            } else {
              setCameraStart((prev) => (prev ? null : prev));
            }
            return;
          }
          if (roleRef.current !== "viewer" || !st) return;
          const incoming = st.moves || [];
          setMirror((m) => {
            if (st.startedAt) {
              const lastT = incoming.length ? incoming[incoming.length - 1].t || 0 : 0;
              if (!m.active) {
                return {
                  active: true,
                  startedAt: Date.now() - lastT,
                  moves: incoming,
                  event: (st.event as EventId) || "333",
                  scramble: st.scramble || "",
                  sourceName: st.sourceName,
                  finalMs: null,
                };
              }
              if (incoming.length > m.moves.length) {
                return {
                  ...m,
                  moves: incoming,
                  event: (st.event as EventId) || m.event,
                  scramble: st.scramble || m.scramble,
                  sourceName: st.sourceName || m.sourceName,
                };
              }
              return m;
            }
            if (!m.active && incoming.length > 0) {
              const lastT = incoming[incoming.length - 1].t || 0;
              return {
                active: true,
                startedAt: Date.now() - lastT,
                moves: incoming,
                event: (st.event as EventId) || "333",
                scramble: st.scramble || "",
                sourceName: st.sourceName,
                finalMs: null,
              };
            }
            return m;
          });
        },
        onPresence: (count, nextCounts) => {
          if (clientRef.current !== client) return;
          setClients(count);
          if (nextCounts) {
            setCounts(nextCounts);
            if (nextCounts.camera === 0) {
              lastCameraFrameTsRef.current = 0;
              setCameraStatus((prev) => (prev ? null : prev));
              setCameraFrame((prev) => (prev ? null : prev));
            }
          }
        },
        onStart: (msg) => {
          if (clientRef.current !== client) return;
          if (roleRef.current === "camera") {
            if (msg.scramble) {
              const nonce = Number(msg.startedAt) || Date.now();
              setCameraStart({ event: (msg.event as EventId) || "333", scramble: msg.scramble, startedAt: nonce, nonce });
            }
            return;
          }
          if (roleRef.current !== "viewer") return;
          setMirror({
            active: true,
            startedAt: Date.now(),
            moves: Array.isArray(msg.moves) ? msg.moves : [],
            event: (msg.event as EventId) || "333",
            scramble: msg.scramble || "",
            sourceName: msg.sourceName || msg.from,
            finalMs: null,
          });
        },
        onPrepare: (info) => {
          if (clientRef.current !== client) return;
          if (roleRef.current !== "camera" || !info.scramble) return;
          setPrepared((prev) => (prev && prev.event === info.event && prev.scramble === info.scramble ? prev : info));
        },
        onMove: (move, t) => {
          if (clientRef.current !== client) return;
          if (roleRef.current === "source") {
            setCameraMoves((old) => [...old, { move, t }]);
            return;
          }
          if (roleRef.current !== "viewer") return;
          setMirror((m) => ({
            ...m,
            active: true,
            startedAt: m.startedAt ?? Date.now() - t,
            moves: m.finalMs !== null ? m.moves : [...m.moves, { move, t }],
          }));
        },
        onStop: (timeMs) => {
          if (clientRef.current !== client) return;
          if (roleRef.current === "camera") {
            setCameraStart(null);
            return;
          }
          if (roleRef.current !== "viewer") return;
          setMirror((m) => (m.active ? { ...m, finalMs: timeMs } : m));
        },
        onReset: () => {
          if (clientRef.current !== client) return;
          if (roleRef.current === "camera") {
            setCameraStart(null);
            return;
          }
          if (roleRef.current !== "viewer") return;
          setMirror(EMPTY_MIRROR);
        },
        onCameraStatus: (next) => {
          if (clientRef.current !== client) return;
          if (roleRef.current !== "source") return;
          setCameraStatus((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        },
        onCameraFrame: (dataUrl, ts) => {
          if (clientRef.current !== client) return;
          if (roleRef.current !== "source") return;
          // The relay can deliver frames slightly out of order or late after a stall; only
          // newer frames are shown so the preview never jumps back to a stale image.
          if (typeof ts === "number") {
            const last = lastCameraFrameTsRef.current;
            // Drop out-of-order frames, but accept a large backwards jump as a phone clock reset.
            if (ts < last && last - ts < 5000) return;
            lastCameraFrameTsRef.current = ts;
          } else {
            lastCameraFrameTsRef.current += 1;
          }
          setCameraFrame(dataUrl);
        },
        onCameraWatch: (on) => {
          if (clientRef.current !== client) return;
          if (roleRef.current !== "camera") return;
          setCameraWatchState(on);
        },
        onCameraCommand: (command) => {
          if (clientRef.current !== client) return;
          if (roleRef.current !== "camera") return;
          cameraCommandSeqRef.current += 1;
          setCameraCommand({ command, nonce: cameraCommandSeqRef.current });
        },
      });
    },
    [deviceName],
  );

  const leave = useCallback(() => {
    clientRef.current?.close();
    clientRef.current = null;
    roleRef.current = null;
    setRole(null);
    setStatus("idle");
    setClients(0);
    setCounts(EMPTY_COUNTS);
    setTransport(null);
    setMirror(EMPTY_MIRROR);
    setCameraStart(null);
    setPrepared(null);
    setCameraMoves([]);
    setCameraStatus(null);
    setCameraFrame(null);
    setCameraWatchState(false);
    setCameraCommand(null);
    lastCameraFrameTsRef.current = 0;
  }, []);

  const publishStart = useCallback((info: { event: EventId; scramble: string }) => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    const startedAt = Date.now();
    sourceStateRef.current = {
      moves: [],
      startedAt,
      event: info.event,
      scramble: info.scramble,
      sourceName: nameRef.current,
      updatedAt: startedAt,
    };
    setCameraMoves([]);
    c.send({ type: "start", event: info.event, scramble: info.scramble, startedAt });
  }, []);

  const publishMove = useCallback((move: string, t: number) => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    const state = sourceStateRef.current;
    const moves = [...state.moves, { move, t }];
    if (moves.length > 800) moves.splice(0, moves.length - 800);
    sourceStateRef.current = { ...state, moves, updatedAt: Date.now() };
    c.send({ type: "move", move, t });
  }, []);

  const publishStop = useCallback((timeMs: number) => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    sourceStateRef.current = { ...sourceStateRef.current, startedAt: null, updatedAt: Date.now() };
    c.send({ type: "stop", timeMs });
  }, []);

  const publishReset = useCallback(() => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    sourceStateRef.current = { ...sourceStateRef.current, moves: [], startedAt: null, updatedAt: Date.now() };
    c.send({ type: "reset" });
  }, []);

  const dismissMirror = useCallback(() => setMirror(EMPTY_MIRROR), []);

  const publishPrepare = useCallback((info: { event: EventId; scramble: string }) => {
    const c = clientRef.current;
    if (c && roleRef.current === "source" && info.scramble) c.publishPrepare(info);
  }, []);

  const publishCameraMove = useCallback((move: string, t: number) => {
    const c = clientRef.current;
    if (c && roleRef.current === "camera") c.publishCameraMove(move, t);
  }, []);

  const publishCameraStatus = useCallback((next: CameraPeerStatus) => {
    const c = clientRef.current;
    if (c && roleRef.current === "camera") c.publishCameraStatus(next);
  }, []);

  const publishCameraFrame = useCallback((dataUrl: string, ts?: number) => {
    const c = clientRef.current;
    if (c && roleRef.current === "camera") c.publishCameraFrame(dataUrl, ts);
  }, []);

  const setCameraWatch = useCallback((on: boolean) => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    setCameraWatchState(on);
    c.setCameraWatch(on);
  }, []);

  const publishCameraCommand = useCallback((command: CameraCommand) => {
    const c = clientRef.current;
    if (!c || roleRef.current !== "source") return;
    c.publishCameraCommand(command);
  }, []);

  useEffect(() => {
    return () => {
      clientRef.current?.close();
      clientRef.current = null;
    };
  }, []);

  return {
    status,
    role,
    roomCode,
    clients,
    counts,
    transport,
    mirror,
    cameraStart,
    prepared,
    cameraMoves,
    cameraStatus,
    cameraFrame,
    cameraWatch,
    cameraCommand,
    publishPrepare,
    publishCameraMove,
    publishCameraStatus,
    publishCameraFrame,
    setCameraWatch,
    publishCameraCommand,
    deviceName,
    join,
    leave,
    publishStart,
    publishMove,
    publishStop,
    publishReset,
    dismissMirror,
  };
}

export type RoomApi = ReturnType<typeof useRoom>;
