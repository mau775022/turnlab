import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bluetooth,
  ChevronDown,
  Film,
  History,
  PlugZap,
  Radio,
  Settings as SettingsIcon,
  Timer,
  Usb,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { EventId, Penalty, Session, Solve, VideoRecord } from "../shared/types";
import type { Cube3DHandle } from "./components/Cube3D";
import { Logo } from "./components/Logo";
import { EventPicker } from "./components/EventPicker";
import { SolveDetailModal } from "./components/SolveDetailModal";
import { ToastHost, type ToastItem } from "./components/Toast";
import { useConnections } from "./hooks/useConnections";
import { useDataStore } from "./hooks/useDataStore";
import { useHoldStart } from "./hooks/useHoldStart";
import { useRoom } from "./hooks/useRoom";
import { useSettings } from "./hooks/useSettings";
import { useSolver, type LocalSource } from "./hooks/useSolver";
import { analyzeMoves } from "./lib/analysis";
import { api, uploadVideo, type SystemInfo } from "./lib/api";
import { saveLocalVideo } from "./lib/localVideo";
import { getEvent } from "./lib/events";
import { formatSolveTime, uid } from "./lib/format";
import { generateScramble } from "./lib/scramble";
import { improvementMs, sessionStats } from "./lib/stats";
import type { Page, ToastFn } from "./lib/ui";
import { ConnectPage } from "./pages/ConnectPage";
import { SessionsPage, buildManualSolve, type LogSolveInput } from "./pages/SessionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SolvePage } from "./pages/SolvePage";
import { VideoLab } from "./pages/VideoLab";

const EVENT_KEY = "turnlab.event.v1";
const ACTIVE_KEY = "turnlab.active-sessions.v1";

const PAGES: Page[] = ["solve", "sessions", "video", "connect", "settings"];
const EMPTY_MOVES: string[] = [];

function pageFromHash(): Page {
  const h = window.location.hash.replace(/^#\/?/, "").split("?")[0] as Page;
  return PAGES.includes(h) ? h : "solve";
}

function loadEvent(): EventId {
  try {
    const saved = localStorage.getItem(EVENT_KEY);
    if (saved && getEvent(saved).id === saved) return saved as EventId;
  } catch {
    /* ignore */
  }
  return "333";
}

function loadActiveMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
    }
  } catch {
    /* ignore */
  }
  return {};
}

function MirrorSolve(m: { moves: Solve["moves"]; event: EventId; scramble: string }, timeMs: number): Solve {
  const meta = analyzeMoves(m.moves, m.event, timeMs, m.scramble);
  return {
    id: uid(),
    sessionId: "",
    event: m.event,
    scramble: m.scramble,
    moves: m.moves,
    timeMs,
    source: "bridge",
    penalty: "OK",
    createdAt: Date.now(),
    phases: meta.phases,
    meta,
  };
}

export default function App() {
  /* ------------------------------------------------------------------ */
  /* Core state                                                          */
  /* ------------------------------------------------------------------ */
  const store = useDataStore();
  const { settings, update: updateSetting, reset: resetSettings } = useSettings();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toast = useCallback<ToastFn>((kind, title, message) => {
    const id = uid();
    setToasts((prev) => [...prev.slice(-3), { id, kind, title, message }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4800);
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const [page, setPage] = useState<Page>(() => pageFromHash());
  const [event, setEventState] = useState<EventId>(() => loadEvent());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [activeMap, setActiveMap] = useState<Record<string, string>>(() => loadActiveMap());
  const [scrambles, setScrambles] = useState<Partial<Record<EventId, string>>>({});
  const [scrambleLoadingEvent, setScrambleLoadingEvent] = useState<EventId | null>(null);
  const [cubeResetNonce, setCubeResetNonce] = useState(0);
  const cubeRef = useRef<Cube3DHandle>(null);
  /**
   * Moves applied to the visual cube while idle/inspection (e.g. turns made on a Bluetooth
   * cube before pressing Start). They are kept with the scramble they belong to so the 3D
   * cube can be rebuilt on the Solve page after navigating away (Connect → Solve). When a
   * solve stops the finished solve's moves are stored so the solved cube survives navigation
   * until the next scramble arrives.
   */
  const [cubePreview, setCubePreview] = useState<{ key: string; moves: string[] }>({ key: "", moves: [] });

  const cfg = getEvent(event);
  const scramble = scrambles[event] || "";

  const pageRef = useRef(page);
  pageRef.current = page;
  const eventRef = useRef(event);
  eventRef.current = event;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const scramblesRef = useRef(scrambles);
  scramblesRef.current = scrambles;
  const previewKeyRef = useRef("");
  previewKeyRef.current = `${event}|${scramble}`;
  const activeMapRef = useRef(activeMap);
  activeMapRef.current = activeMap;
  const storeRef = useRef(store);
  storeRef.current = store;
  const loadingEventsRef = useRef<Set<EventId>>(new Set());
  const solverRef = useRef<ReturnType<typeof useSolver> | null>(null);

  const {
    createSession,
    addSolve,
    updateSolve,
    deleteSolve,
    deleteSession,
    addVideo,
    updateVideo,
    deleteVideo,
    importData,
    updateSession,
  } = store;

  /* ------------------------------------------------------------------ */
  /* Navigation                                                          */
  /* ------------------------------------------------------------------ */
  const navigate = useCallback((next: Page) => {
    if (window.location.hash !== `#/${next}`) window.location.hash = `#/${next}`;
    setPage(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.title = page === "solve" ? `Solve · ${cfg.short} — TurnLab` : `${pageTitle(page)} — TurnLab`;
  }, [page, cfg.short]);

  /* ------------------------------------------------------------------ */
  /* Sessions                                                            */
  /* ------------------------------------------------------------------ */
  const setActiveFor = useCallback((ev: EventId, id: string) => {
    setActiveMap((prev) => {
      const next = { ...prev, [ev]: id };
      try {
        localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const activeSession: Session | null = useMemo(() => {
    const list = store.db.sessions.filter((s) => s.event === event).sort((a, b) => b.createdAt - a.createdAt);
    const wanted = activeMap[event];
    return list.find((s) => s.id === wanted) || list[0] || null;
  }, [store.db.sessions, event, activeMap]);

  const sessionSolves = useMemo(() => {
    if (!activeSession) return [];
    return store.db.solves.filter((s) => s.sessionId === activeSession.id).sort((a, b) => b.createdAt - a.createdAt);
  }, [store.db.solves, activeSession]);

  const stats = useMemo(() => sessionStats(sessionSolves), [sessionSolves]);
  const improvement = useMemo(() => improvementMs(sessionSolves), [sessionSolves]);
  const lastSolve = sessionSolves[0] || null;
  const lastSolveRef = useRef<Solve | null>(lastSolve);
  lastSolveRef.current = lastSolve;

  const solvesBySession = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of store.db.solves) map[s.sessionId] = (map[s.sessionId] || 0) + 1;
    return map;
  }, [store.db.solves]);

  const ensureSessionFor = useCallback(
    async (ev: EventId): Promise<Session> => {
      const db = storeRef.current.dbRef.current;
      const list = db.sessions.filter((s) => s.event === ev).sort((a, b) => b.createdAt - a.createdAt);
      const wanted = activeMapRef.current[ev];
      const existing = list.find((s) => s.id === wanted) || list[0];
      if (existing) {
        if (wanted !== existing.id) setActiveFor(ev, existing.id);
        return existing;
      }
      const evCfg = getEvent(ev);
      const session = await createSession({ name: `${evCfg.short} · Sesión ${list.length + 1}`, event: ev });
      setActiveFor(ev, session.id);
      return session;
    },
    [createSession, setActiveFor],
  );

  /* ------------------------------------------------------------------ */
  /* Scrambles                                                           */
  /* ------------------------------------------------------------------ */
  const ensureScramble = useCallback(async (ev: EventId, force = false) => {
    if (!force && scramblesRef.current[ev]) return;
    if (loadingEventsRef.current.has(ev)) return;
    loadingEventsRef.current.add(ev);
    setScrambleLoadingEvent(ev);
    try {
      const text = await generateScramble(ev);
      setScrambles((prev) => {
        const next = { ...prev, [ev]: text };
        scramblesRef.current = next;
        return next;
      });
    } finally {
      loadingEventsRef.current.delete(ev);
      setScrambleLoadingEvent((cur) => (cur === ev ? null : cur));
    }
  }, []);

  useEffect(() => {
    ensureScramble(eventRef.current);
  }, [ensureScramble]);

  const switchEvent = useCallback(
    (ev: EventId): boolean => {
      if (solverRef.current && solverRef.current.phase !== "idle") {
        toast("info", "Timer en marcha", "Termina o reinicia el solve actual antes de cambiar de evento.");
        return false;
      }
      if (ev === eventRef.current) return true;
      setEventState(ev);
      try {
        localStorage.setItem(EVENT_KEY, ev);
      } catch {
        /* ignore */
      }
      ensureScramble(ev);
      setCubeResetNonce((n) => n + 1);
      return true;
    },
    [ensureScramble, toast],
  );

  const handleNewScramble = useCallback(() => {
    if (solverRef.current && solverRef.current.phase !== "idle") {
      toast("info", "Timer en marcha", "No puedes generar un scramble nuevo mientras resuelves.");
      return;
    }
    ensureScramble(eventRef.current, true);
  }, [ensureScramble, toast]);

  /* ------------------------------------------------------------------ */
  /* Bridge room + solver + connections                                  */
  /* ------------------------------------------------------------------ */
  const room = useRoom();

  const handleSolve = useCallback(
    async (raw: Solve) => {
      // Keep the solved cube state in the preview so returning to Solve still shows it.
      setCubePreview({ key: `${raw.event}|${raw.scramble}`, moves: raw.moves.map((m) => m.move) });
      const session = await ensureSessionFor(raw.event);
      await addSolve({ ...raw, sessionId: session.id });
      if (settingsRef.current.autoNextScramble) {
        // A fresh scramble for the next attempt; keeps the finished cube visible until it arrives.
        ensureScramble(raw.event, true);
      }
    },
    [ensureSessionFor, addSolve, ensureScramble],
  );

  const solver = useSolver({
    event,
    scramble,
    inspection: settings.inspection,
    sound: settings.sound,
    callbacks: {
      onSolve: handleSolve,
      onBegin: () => {
        // A fresh run starts from the scrambled state: drop any idle preview moves.
        setCubePreview({ key: previewKeyRef.current, moves: [] });
        setCubeResetNonce((n) => n + 1);
      },
      onStart: (info) => room.publishStart(info),
      onMove: (move, t) => room.publishMove(move, t),
      onStop: (timeMs) => room.publishStop(timeMs),
      onReset: () => room.publishReset(),
    },
  });
  solverRef.current = solver;
  const { addMove } = solver;

  /* ------------------------------------------------------------------ */
  /* Timer trigger (hold-to-start, csTimer style)                        */
  /* ------------------------------------------------------------------ */
  const handleTimerAction = useCallback(() => {
    const s = solverRef.current;
    if (!s) return;
    if (s.phase === "running") s.stop();
    else s.start();
  }, []);

  const {
    hold: holdState,
    press: holdPress,
    release: holdRelease,
    cancel: holdCancel,
    tap: holdTap,
  } = useHoldStart({
    enabled: settings.holdToStart,
    holdMs: settings.holdTimeMs,
    running: solver.phase === "running",
    sound: settings.sound,
    onTrigger: handleTimerAction,
  });
  const cameraMoveCursor = useRef(0);
  useEffect(() => {
    if (room.role !== "source") { cameraMoveCursor.current = 0; return; }
    if (room.cameraMoves.length < cameraMoveCursor.current) cameraMoveCursor.current = 0;
    const pending = room.cameraMoves.slice(cameraMoveCursor.current);
    cameraMoveCursor.current = room.cameraMoves.length;
    for (const token of pending) {
      // Timestamp with the laptop's own high-resolution timer: phone clocks may be skewed.
      if (addMove(token.move, "vision")) {
        const evCfg = getEvent(eventRef.current);
        if (evCfg.cubic) cubeRef.current?.applyMove(token.move, true);
      }
    }
  }, [room.cameraMoves, room.role, addMove]);

  // Ask the phone camera for its live preview while the timer page is visible.
  useEffect(() => {
    room.setCameraWatch(room.role === "source" && room.status === "open" && page === "solve");
  }, [room.role, room.status, room.setCameraWatch, page]);

  // Share the current scramble while idle so the phone can pre-align the cube and
  // calibrate colours before Start, instead of racing to calibrate as the solve begins.
  useEffect(() => {
    if (room.role !== "source" || room.status !== "open" || solver.phase !== "idle" || !scramble) return;
    room.publishPrepare({ event, scramble });
  }, [room.role, room.status, room.publishPrepare, room.counts.camera, solver.phase, event, scramble]);

  const handleCubeMove = useCallback(
    (move: string, source: LocalSource) => {
      const evCfg = getEvent(eventRef.current);
      const phase = solverRef.current?.phase ?? "idle";
      if (phase !== "running") {
        // Idle / inspection: the move is not part of a timed solve, but the cube should
        // still react (and remember it if we are on another page) so the 3D view on the
        // timer page matches the physical cube.
        const key = previewKeyRef.current;
        setCubePreview((prev) => ({ key, moves: [...(prev.key === key ? prev.moves : []), move] }));
        if (evCfg.cubic) cubeRef.current?.applyMove(move, true);
        return;
      }
      if (!addMove(move, source)) return;
      if (evCfg.cubic) cubeRef.current?.applyMove(move, true);
    },
    [addMove],
  );

  const connections = useConnections({
    onMove: (move, source) => handleCubeMove(move, source),
    onToast: toast,
  });

  const handlePadMove = useCallback(
    (move: string) => {
      const evCfg = getEvent(eventRef.current);
      if (!addMove(move, "manual")) {
        toast("info", "El pad solo está activo durante el solve", "Pulsa Start para empezar y luego toca los giros.");
        return;
      }
      if (evCfg.cubic) cubeRef.current?.applyMove(move, true);
    },
    [addMove, toast],
  );

  /* ------------------------------------------------------------------ */
  /* Penalties, deletes, details                                         */
  /* ------------------------------------------------------------------ */
  const handlePenaltyLast = useCallback(
    (penalty: Penalty) => {
      const last = lastSolveRef.current;
      if (!last) return;
      updateSolve(last.id, { penalty });
    },
    [updateSolve],
  );

  const handleDeleteSolve = useCallback(
    async (solve: Solve) => {
      await deleteSolve(solve.id);
      if (detailId === solve.id) setDetailId(null);
      toast("info", "Solve eliminado");
    },
    [deleteSolve, detailId, toast],
  );

  const handleDeleteSolveRef = useRef(handleDeleteSolve);
  handleDeleteSolveRef.current = handleDeleteSolve;

  const handleDeleteSession = useCallback(
    async (id: string) => {
      const target = storeRef.current.dbRef.current.sessions.find((s) => s.id === id);
      await deleteSession(id);
      if (target) {
        setActiveMap((prev) => {
          if (prev[target.event] !== id) return prev;
          const next = { ...prev };
          delete next[target.event];
          try {
            localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
          } catch {
            /* ignore */
          }
          return next;
        });
      }
      toast("info", "Sesión eliminada");
    },
    [deleteSession, toast],
  );

  const handleCreateSession = useCallback(async () => {
    const ev = eventRef.current;
    const evCfg = getEvent(ev);
    const count = storeRef.current.dbRef.current.sessions.filter((s) => s.event === ev).length;
    const name = window.prompt("Nombre de la nueva sesión:", `${evCfg.short} · Sesión ${count + 1}`);
    if (name === null) return;
    const session = await createSession({ name: name.trim().slice(0, 60) || `${evCfg.short} · Sesión ${count + 1}`, event: ev });
    setActiveFor(ev, session.id);
    toast("success", "Sesión creada", session.name);
  }, [createSession, setActiveFor, toast]);

  const handleRenameSession = useCallback(
    async (id: string, name: string) => {
      await updateSession(id, { name });
      toast("success", "Sesión renombrada");
    },
    [updateSession, toast],
  );

  const handleLogSolve = useCallback(
    async (input: LogSolveInput): Promise<boolean> => {
      try {
        const solve = buildManualSolve(input);
        const session = await ensureSessionFor(input.event);
        await addSolve({ ...solve, sessionId: session.id });
        toast("success", "Solve registrado", `${getEvent(input.event).short} · ${formatSolveTime(solve)}`);
        return true;
      } catch (err) {
        toast("error", "No se pudo registrar el solve", err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [ensureSessionFor, addSolve, toast],
  );

  /* ------------------------------------------------------------------ */
  /* Video                                                               */
  /* ------------------------------------------------------------------ */
  const handleUploadVideo = useCallback(
    async (file: File, meta: { event: EventId; duration: number }, onProgress: (f: number) => void): Promise<VideoRecord | null> => {
      // Prefer the local backend when it is (or just became) reachable; otherwise — or if the
      // upload fails mid-way — keep the video in this browser (IndexedDB) so Video Lab always
      // works, including on the static Vercel deployment.
      let serverUp = storeRef.current.online;
      if (!serverUp) serverUp = await storeRef.current.checkServer();
      if (serverUp) {
        try {
          const record = await uploadVideo(file, { event: meta.event, duration: meta.duration }, onProgress);
          addVideo(record);
          toast("success", "Video subido", record.name);
          return record;
        } catch {
          toast("info", "Servidor no disponible", "Guardando el video en este navegador.");
        }
      }
      try {
        const record = await saveLocalVideo(file, meta, onProgress);
        addVideo(record);
        toast("success", "Video guardado en este dispositivo", `${record.name} · disponible en este navegador`);
        return record;
      } catch (err) {
        toast("error", "No se pudo guardar el video", err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [addVideo, toast],
  );

  const handleSaveVideoSolve = useCallback(
    async (solve: Solve): Promise<Solve | null> => {
      try {
        const session = await ensureSessionFor(solve.event);
        return await addSolve({ ...solve, sessionId: session.id });
      } catch (err) {
        toast("error", "No se pudo guardar el solve", err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [ensureSessionFor, addSolve, toast],
  );

  /* ------------------------------------------------------------------ */
  /* Data import / export                                                */
  /* ------------------------------------------------------------------ */
  const handleExportJson = useCallback(async () => {
    try {
      const data = await api.exportDb();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `turnlab-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast("success", "Backup exportado", `${data.solves.length} solves · ${data.sessions.length} sesiones`);
    } catch {
      toast("error", "No se pudo exportar", "El servidor local no está disponible.");
    }
  }, [toast]);

  const handleImport = useCallback(
    async (data: unknown) => {
      const ok = await importData(data as Partial<Parameters<typeof importData>[0]>);
      if (!ok) toast("info", "Importado en modo local", "El servidor no está disponible: los datos se han fusionado en este navegador.");
    },
    [importData, toast],
  );

  /* ------------------------------------------------------------------ */
  /* Mirror (room viewer)                                                */
  /* ------------------------------------------------------------------ */
  const handleSaveMirror = useCallback(async () => {
    const m = room.mirror;
    if (!m.active) return;
    const timeMs = Math.round(m.finalMs ?? (m.startedAt ? Date.now() - m.startedAt : 0));
    if (timeMs < 50 && m.moves.length === 0) {
      toast("info", "Todavía no hay nada que guardar");
      return;
    }
    const solve = MirrorSolve(m, Math.max(0, timeMs));
    const session = await ensureSessionFor(m.event);
    const saved = await addSolve({ ...solve, sessionId: session.id });
    room.dismissMirror();
    toast("success", "Solve del espejo guardado", `${getEvent(m.event).short} · ${formatSolveTime(saved)}`);
    if (m.event !== eventRef.current) {
      setEventState(m.event);
      try {
        localStorage.setItem(EVENT_KEY, m.event);
      } catch {
        /* ignore */
      }
      ensureScramble(m.event);
      setCubeResetNonce((n) => n + 1);
    }
  }, [room, ensureSessionFor, addSolve, toast, ensureScramble]);

  /* ------------------------------------------------------------------ */
  /* Keyboard shortcuts (Solve page)                                     */
  /* ------------------------------------------------------------------ */
  const actionsRef = useRef({ newScramble: handleNewScramble, penaltyLast: handlePenaltyLast });
  actionsRef.current = { newScramble: handleNewScramble, penaltyLast: handlePenaltyLast };

  useEffect(() => {
    const isTyping = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKey = (e: KeyboardEvent) => {
      if (pageRef.current !== "solve") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector(".modal-backdrop")) return;
      if (room.mirror.active) return;
      if (isTyping(e.target)) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (e.repeat) return;
        (document.activeElement as HTMLElement | null)?.blur?.();
        // Starts the hold timer (or stops at once while running / when hold is disabled).
        holdPress();
        return;
      }
      if (e.repeat) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        actionsRef.current.newScramble();
      } else if (e.key === "2" || e.key === "+") {
        e.preventDefault();
        const last = lastSolveRef.current;
        if (last) actionsRef.current.penaltyLast(last.penalty === "+2" ? "OK" : "+2");
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        const last = lastSolveRef.current;
        if (last) actionsRef.current.penaltyLast(last.penalty === "DNF" ? "OK" : "DNF");
      }
    };
    // Releasing Space completes (or cancels) the hold started on keydown.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (isTyping(e.target)) return;
      holdRelease();
    };
    // Losing focus while holding must never leave the timer armed.
    const onBlur = () => holdCancel();
    const onVisibility = () => {
      if (document.hidden) holdCancel();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [room.mirror.active, holdPress, holdRelease, holdCancel]);

  // Navigating away or entering mirror mode cancels a pending hold.
  useEffect(() => {
    holdCancel();
  }, [page, room.mirror.active, holdCancel]);

  // Warn before closing while a solve is running.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (solverRef.current?.phase === "running") {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  /* ------------------------------------------------------------------ */
  /* Derived UI helpers                                                  */
  /* ------------------------------------------------------------------ */
  const btOn = connections.bluetooth.status === "connected";
  const wsOn = connections.webSerial.status === "connected";
  const srvOn = connections.serverSerial.isOpen;
  const connected = btOn || wsOn || srvOn;
  const connectionKind: "ble" | "usb" | "bridge" | null = btOn ? "ble" : wsOn ? "usb" : srvOn ? "bridge" : null;
  const deviceName = btOn
    ? connections.bluetooth.name || "Cubo Bluetooth"
    : wsOn
      ? `USB directo · ${connections.webSerial.baud} baud`
      : srvOn
        ? `Puente USB · ${connections.serverSerial.path}`
        : undefined;
  const connectionLabel = deviceName || "Cubo conectado";

  const serverInfo: SystemInfo | null = store.serverInfo;
  const storageMode: "server" | "local" = serverInfo ? "server" : "local";
  // Moves the 3D cube must show when the Solve page (re)mounts: the live solve's moves
  // while running, or the idle preview / finished solve moves otherwise.
  const previewKey = `${event}|${scramble}`;
  const idlePreviewMoves = cubePreview.key === previewKey ? cubePreview.moves : EMPTY_MOVES;
  const cubePreviewMoves = solver.phase === "running" ? solver.moves.map((m) => m.move) : idlePreviewMoves;

  const cameraConnected = room.role === "source" && room.counts.camera > 0;
  const cameraInfo = {
    connected: cameraConnected,
    status: room.cameraStatus,
    frame: room.cameraFrame,
    name: room.counts.cameraName,
    command: room.cameraCommand,
    sendCommand: room.publishCameraCommand,
  };

  const detailSolve = detailId ? store.db.solves.find((s) => s.id === detailId) || null : null;
  const detailSession = detailSolve ? store.db.sessions.find((s) => s.id === detailSolve.sessionId) : undefined;
  const detailVideo = detailSolve?.videoId ? store.db.videos.find((v) => v.id === detailSolve.videoId) || null : null;

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "solve", label: "Solve", icon: <Timer size={18} /> },
    { id: "sessions", label: "Sesiones", icon: <History size={18} /> },
    { id: "video", label: "Video Lab", icon: <Film size={18} /> },
    { id: "connect", label: "Conectar", icon: <PlugZap size={18} /> },
    { id: "settings", label: "Ajustes", icon: <SettingsIcon size={18} /> },
  ];

  const connIcon = connectionKind === "usb" ? <Usb size={15} /> : connectionKind === "bridge" ? <Radio size={15} /> : <Bluetooth size={15} />;

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */
  return (
    <div className="app-shell" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      <a className="skip-link" href="#main">
        Saltar al contenido
      </a>

      {/* ---------------- Sidebar (desktop) ---------------- */}
      <aside className="sidebar">
        <button className="brand" onClick={() => navigate("solve")} title="Ir a Solve">
          <Logo size={38} />
          <span className="brand-text">
            <span className="brand-name">
              Turn<span>Lab</span>
            </span>
            <span className="brand-tag">Smart Cube Lab</span>
          </span>
        </button>

        <nav className="nav" aria-label="Navegación principal">
          <span className="nav-label">Entrenar</span>
          {navItems.map((item, i) => (
            <button
              key={item.id}
              className={`nav-item ${page === item.id ? "active" : ""} ${i === 2 ? "nav-gap" : ""}`}
              onClick={() => navigate(item.id)}
              aria-current={page === item.id ? "page" : undefined}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-text">{item.label}</span>
              {item.id === "video" && <span className="nav-badge">BETA</span>}
              {item.id === "connect" && connected && <span className="nav-live" title="Dispositivo conectado" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="side-card">
            <div className="side-card-head">
              <span className="side-card-icon">
                <Film size={15} />
              </span>
              <b>¿Grabaste tu solve?</b>
            </div>
            <p>Analiza un MP4 y recupera tiempos, giros y pausas automáticamente.</p>
            <button className="btn ghost sm full" onClick={() => navigate("video")}>
              Abrir Video Lab
            </button>
          </div>
          <button className={`side-conn ${connected ? "on" : ""}`} onClick={() => navigate("connect")}>
            <span className="side-conn-icon">{connIcon}</span>
            <span className="side-conn-text">
              <b>{connected ? deviceName || "Cubo conectado" : "Sin cubo conectado"}</b>
              <span>{connected ? "Transmitiendo en vivo" : "Bluetooth · USB · Puente"}</span>
            </span>
            <ChevronDown size={14} style={{ transform: "rotate(-90deg)", opacity: 0.5 }} />
          </button>
        </div>
      </aside>

      {/* ---------------- Main column ---------------- */}
      <div className="main-col">
        <header className="topbar">
          <button className="topbar-event" onClick={() => setPickerOpen(true)} title="Cambiar de evento WCA">
            <span className="event-pill" style={{ background: cfg.accent }}>
              {cfg.short}
            </span>
            <span className="topbar-event-name">{cfg.name}</span>
            <ChevronDown size={15} />
          </button>
          <div className="topbar-right">
            <span className={`net-pill ${store.online ? "on" : "off"}`} title={store.online ? "Conectado al servidor local de TurnLab" : "Sin servidor: los datos se guardan en este navegador"}>
              {store.online ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>{store.online ? "Servidor" : "Modo local"}</span>
            </span>
            <button className={`topbar-conn ${connected ? "on" : ""}`} onClick={() => navigate("connect")} title="Gestionar conexiones">
              {connected ? <span className="status-dot on" /> : connIcon}
              <span>{connected ? deviceName || "Conectado" : "Conectar cubo"}</span>
            </button>
          </div>
        </header>

        <main className="content" id="main">
          {!store.ready ? (
            <div className="app-loading">
              <Logo size={52} />
              <span className="app-loading-bar">
                <i />
              </span>
              <p>Cargando TurnLab…</p>
            </div>
          ) : page === "solve" ? (
            <SolvePage
              cfg={cfg}
              scramble={scramble}
              scrambleLoading={scrambleLoadingEvent === event}
              onNewScramble={handleNewScramble}
              phase={solver.phase}
              elapsedMs={solver.elapsedMs}
              inspectionPenalty={solver.inspectionPenalty}
              liveMoves={solver.moves}
              liveMeta={solver.liveMeta}
              lastSolve={lastSolve}
              solves={sessionSolves}
              stats={stats}
              improvement={improvement}
              session={activeSession}
              settings={settings}
              onToggleSetting={updateSetting}
              previewMoves={cubePreviewMoves}
              holdState={holdState}
              onHoldPress={holdPress}
              onHoldRelease={holdRelease}
              onHoldCancel={holdCancel}
              onTimerTap={holdTap}
              onReset={() => {
                solver.reset();
                setCubePreview({ key: previewKeyRef.current, moves: [] });
                setCubeResetNonce((n) => n + 1);
              }}
              onLogManualSolve={handleLogSolve}
              onPadMove={handlePadMove}
              onOpenSolve={(s) => setDetailId(s.id)}
              onDeleteSolve={handleDeleteSolve}
              onViewSessions={() => navigate("sessions")}
              onOpenEventPicker={() => setPickerOpen(true)}
              connected={connected}
              cameraConnected={cameraConnected}
              camera={cameraInfo}
              connectionLabel={connectionLabel}
              connectionKind={connectionKind}
              deviceName={deviceName}
              onOpenConnect={() => navigate("connect")}
              cubeRef={cubeRef}
              resetNonce={cubeResetNonce}
              onPenaltyLast={handlePenaltyLast}
              mirror={room.mirror}
              mirrorRoomCode={room.roomCode}
              onSaveMirror={handleSaveMirror}
              onDismissMirror={room.dismissMirror}
              toast={toast}
            />
          ) : page === "sessions" ? (
            <SessionsPage
              event={event}
              cfg={cfg}
              sessions={store.db.sessions}
              solvesBySession={solvesBySession}
              activeSession={activeSession}
              solves={sessionSolves}
              stats={stats}
              settings={settings}
              onSelectEvent={(ev) => {
                switchEvent(ev);
              }}
              onSelectSession={(id) => setActiveFor(event, id)}
              onCreateSession={handleCreateSession}
              onRenameSession={handleRenameSession}
              onDeleteSession={handleDeleteSession}
              onOpenSolve={(s) => setDetailId(s.id)}
              onDeleteSolve={handleDeleteSolve}
              onUpdateSolve={(id, patch) => {
                updateSolve(id, patch);
              }}
              onLogSolve={handleLogSolve}
              onImport={handleImport}
              toast={toast}
            />
          ) : page === "video" ? (
            <VideoLab
              videos={store.db.videos}
              event={event}
              online={store.online}
              solves={store.db.solves}
              onUpload={handleUploadVideo}
              onUpdateVideo={(id, patch) => {
                updateVideo(id, patch);
              }}
              onDeleteVideo={(id) => {
                deleteVideo(id);
              }}
              onSaveSolve={handleSaveVideoSolve}
              toast={toast}
            />
          ) : page === "connect" || room.role === "camera" ? (
            <ConnectPage connections={connections} room={room} onGoSolve={() => navigate("solve")} toast={toast} />
          ) : (
            <SettingsPage
              settings={settings}
              onChange={updateSetting}
              onReset={() => {
                resetSettings();
                toast("success", "Ajustes restablecidos");
              }}
              summary={{ sessions: store.db.sessions.length, solves: store.db.solves.length, videos: store.db.videos.length }}
              storageMode={storageMode}
              serverInfo={serverInfo}
              online={store.online}
              onExportJson={handleExportJson}
              onImport={handleImport}
              toast={toast}
            />
          )}
        </main>
      </div>

      {/* ---------------- Mobile bottom navigation ---------------- */}
      <nav className="mobile-nav" aria-label="Navegación">
        {navItems.map((item) => (
          <button key={item.id} className={`mobile-nav-item ${page === item.id ? "active" : ""}`} onClick={() => navigate(item.id)} aria-current={page === item.id ? "page" : undefined}>
            <span className="mobile-nav-icon">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {/* ---------------- Overlays ---------------- */}
      <EventPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        value={event}
        onSelect={(ev) => {
          switchEvent(ev);
        }}
      />

      {detailSolve && (
        <SolveDetailModal
          solve={detailSolve}
          sessionName={detailSession?.name}
          video={detailVideo}
          onClose={() => setDetailId(null)}
          onUpdate={(id, patch) => {
            updateSolve(id, patch);
          }}
          onDelete={(s) => {
            handleDeleteSolve(s);
          }}
          toast={toast}
        />
      )}

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
      <span className="sr-only" aria-live="polite">
        {solver.phase === "running" ? "Timer en marcha" : solver.phase === "inspection" ? "Inspección en curso" : ""}
      </span>
    </div>
  );
}

function pageTitle(page: Page): string {
  switch (page) {
    case "sessions":
      return "Sesiones";
    case "video":
      return "Video Lab";
    case "connect":
      return "Conectar";
    case "settings":
      return "Ajustes";
    default:
      return "Solve";
  }
}
