import { useCallback, useEffect, useRef, useState } from "react";
import type { EventId, MoveToken } from "../../shared/types";
import { RoomClient } from "../lib/bridge";

export interface MirrorState {
  active: boolean;
  startedAt: number | null;
  moves: MoveToken[];
  event: EventId;
  scramble: string;
  sourceName?: string;
  finalMs: number | null;
}

export type RoomRole = "source" | "viewer";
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

function defaultDeviceName(): string {
  try {
    const ua = navigator.userAgent || "";
    if (/Android|iPhone|iPad|Mobile/i.test(ua)) return "Móvil";
    return "Escritorio";
  } catch {
    return "Dispositivo";
  }
}

/**
 * Computer ↔ phone live bridge client. As "source" the local timer is broadcast to the
 * room; as "viewer" incoming events build a mirror of the remote solve.
 */
export function useRoom() {
  const [status, setStatus] = useState<RoomStatus>("idle");
  const [role, setRole] = useState<RoomRole | null>(null);
  const [roomCode, setRoomCode] = useState("");
  const [clients, setClients] = useState(0);
  const [mirror, setMirror] = useState<MirrorState>(EMPTY_MIRROR);
  const [deviceName] = useState(defaultDeviceName);
  const clientRef = useRef<RoomClient | null>(null);
  const roleRef = useRef<RoomRole | null>(null);

  const join = useCallback(
    (code: string, nextRole: RoomRole, name?: string) => {
      clientRef.current?.close();
      const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "LOBBY";
      const client = new RoomClient(clean, nextRole, (name || deviceName).slice(0, 30));
      clientRef.current = client;
      roleRef.current = nextRole;
      setRole(nextRole);
      setRoomCode(clean);
      setStatus("connecting");
      setClients(0);
      setMirror(EMPTY_MIRROR);

      client.connect({
        onStatus: (s) => {
          if (clientRef.current !== client) return;
          setStatus(s === "error" ? "closed" : s);
        },
        onRoom: (info) => {
          if (clientRef.current !== client) return;
          setClients(info.clients);
          if (roleRef.current !== "viewer") return;
          const st = info.state;
          if (!st) return;
          if (st.startedAt) {
            setMirror({
              active: true,
              startedAt: st.startedAt,
              moves: st.moves || [],
              event: (st.event as EventId) || "333",
              scramble: st.scramble || "",
              sourceName: st.sourceName,
              finalMs: null,
            });
          } else if (st.moves && st.moves.length > 0) {
            const lastT = st.moves[st.moves.length - 1]?.t || 0;
            setMirror({
              active: true,
              startedAt: Date.now() - lastT,
              moves: st.moves,
              event: (st.event as EventId) || "333",
              scramble: st.scramble || "",
              sourceName: st.sourceName,
              finalMs: null,
            });
          }
        },
        onPresence: (count) => {
          if (clientRef.current !== client) return;
          setClients(count);
        },
        onStart: (msg) => {
          if (clientRef.current !== client || roleRef.current !== "viewer") return;
          setMirror({
            active: true,
            startedAt: Number(msg.startedAt) || Date.now(),
            moves: Array.isArray(msg.moves) ? msg.moves : [],
            event: (msg.event as EventId) || "333",
            scramble: msg.scramble || "",
            sourceName: msg.sourceName || msg.from,
            finalMs: null,
          });
        },
        onMove: (move, t) => {
          if (clientRef.current !== client || roleRef.current !== "viewer") return;
          setMirror((m) => ({
            ...m,
            active: true,
            startedAt: m.startedAt ?? Date.now() - t,
            moves: m.finalMs !== null ? m.moves : [...m.moves, { move, t }],
          }));
        },
        onStop: (timeMs) => {
          if (clientRef.current !== client || roleRef.current !== "viewer") return;
          setMirror((m) => (m.active ? { ...m, finalMs: timeMs } : m));
        },
        onReset: () => {
          if (clientRef.current !== client || roleRef.current !== "viewer") return;
          setMirror(EMPTY_MIRROR);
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
    setMirror(EMPTY_MIRROR);
  }, []);

  const publishStart = useCallback((info: { event: EventId; scramble: string }) => {
    const c = clientRef.current;
    if (c && roleRef.current === "source") c.send({ type: "start", event: info.event, scramble: info.scramble });
  }, []);

  const publishMove = useCallback((move: string, t: number) => {
    const c = clientRef.current;
    if (c && roleRef.current === "source") c.send({ type: "move", move, t });
  }, []);

  const publishStop = useCallback((timeMs: number) => {
    const c = clientRef.current;
    if (c && roleRef.current === "source") c.send({ type: "stop", timeMs });
  }, []);

  const publishReset = useCallback(() => {
    const c = clientRef.current;
    if (c && roleRef.current === "source") c.send({ type: "reset" });
  }, []);

  const dismissMirror = useCallback(() => setMirror(EMPTY_MIRROR), []);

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
    mirror,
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
