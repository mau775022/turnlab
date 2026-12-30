import { useCallback, useEffect, useRef, useState } from "react";
import type { DB, EventId, Session, Solve, VideoRecord } from "../../shared/types";
import { api, loadLocalDB, saveLocalDB, type SystemInfo } from "../lib/api";
import { uid } from "../lib/format";
import { hydrateLocalVideos, isLocalVideoId, removeLocalVideoBlob } from "../lib/localVideo";

const EMPTY: DB = { sessions: [], solves: [], videos: [] };

/** Merges locally stored videos (IndexedDB) with the server's video list, newest first. */
function mergeLocalVideos(remote: VideoRecord[], localVideos: VideoRecord[]): VideoRecord[] {
  const seen = new Set(remote.map((v) => v.id));
  const merged = [...remote, ...localVideos.filter((v) => !seen.has(v.id))];
  return merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/**
 * Central data store. Talks to the TurnLab API and transparently falls back to
 * localStorage when the backend is unreachable (offline mode).
 */
export function useDataStore() {
  const [db, setDb] = useState<DB>(EMPTY);
  const dbRef = useRef<DB>(EMPTY);
  const [ready, setReady] = useState(false);
  const [online, setOnline] = useState(true);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const [serverInfo, setServerInfo] = useState<SystemInfo | null>(null);

  const apply = useCallback((updater: DB | ((prev: DB) => DB)) => {
    const next = typeof updater === "function" ? (updater as (prev: DB) => DB)(dbRef.current) : updater;
    dbRef.current = next;
    setDb(next);
    saveLocalDB(next);
  }, []);

  /** Probes the local backend; also used to recover from transient disconnects. */
  const checkServer = useCallback(async (): Promise<boolean> => {
    try {
      const info = await api.system();
      setServerInfo(info);
      setOnline(true);
      return true;
    } catch {
      setOnline(false);
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let nextDb: DB = loadLocalDB();
      let reachable = false;
      try {
        const remote = await api.getDb();
        // Push solves/sessions created while offline up to the server.
        const local = loadLocalDB();
        const remoteSessionIds = new Set(remote.sessions.map((s) => s.id));
        const remoteSolveIds = new Set(remote.solves.map((s) => s.id));
        const missingSessions = local.sessions.filter((s) => !remoteSessionIds.has(s.id));
        const missingSolves = local.solves.filter((s) => !remoteSolveIds.has(s.id));
        let merged = remote;
        if ((missingSessions.length > 0 || missingSolves.length > 0) && local.solves.length + local.sessions.length > 0) {
          try {
            merged = await api.importDb({ sessions: missingSessions, solves: missingSolves });
          } catch {
            merged = remote;
          }
        }
        // Videos saved in this browser (no backend) must survive a server-backed reload.
        nextDb = { ...merged, videos: mergeLocalVideos(merged.videos, local.videos.filter((v) => isLocalVideoId(v.id))) };
        reachable = true;
      } catch {
        nextDb = loadLocalDB();
      }
      const resolved = await hydrateLocalVideos(nextDb.videos);
      if (cancelled) return;
      apply({ ...nextDb, videos: resolved });
      setOnline(reachable);
      setReady(true);
      if (reachable) void checkServer();
    })();
    return () => {
      cancelled = true;
    };
  }, [apply, checkServer]);

  /*
   * Keep the backend status fresh. Previously a single failed request (or a reload while
   * the server was still starting) left `online` false forever, so Video Lab kept saying
   * "el servidor local no responde" even after the backend was back.
   */
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let failures = 0;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      if (!cancelled) timer = window.setTimeout(tick, ms);
    };
    const tick = () => {
      if (cancelled) return;
      if (document.hidden) {
        schedule(8000);
        return;
      }
      void checkServer().then((up) => {
        failures = up ? 0 : failures + 1;
        // Back off while the backend stays unreachable (static Vercel deploy), but keep probing.
        const next = up ? 20000 : Math.min(90000, 10000 * 2 ** Math.min(4, failures - 1));
        schedule(next);
      });
    };
    schedule(6000);
    const onWake = () => {
      if (!document.hidden) {
        window.clearTimeout(timer);
        failures = 0;
        tick();
      }
    };
    window.addEventListener("online", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [checkServer]);

  const createSession = useCallback(
    async (input: { name: string; event: EventId }): Promise<Session> => {
      let session: Session;
      try {
        session = await api.createSession(input);
        setOnline(true);
      } catch {
        setOnline(false);
        const now = Date.now();
        session = { id: `local-${uid()}`, name: input.name, event: input.event, createdAt: now, updatedAt: now };
      }
      apply((prev) => ({ ...prev, sessions: [session, ...prev.sessions] }));
      return session;
    },
    [apply],
  );

  const updateSession = useCallback(
    async (id: string, patch: Partial<Session>) => {
      const prev = dbRef.current.sessions.find((s) => s.id === id);
      if (!prev) return;
      apply((d) => ({
        ...d,
        sessions: d.sessions.map((s) => (s.id === id ? { ...s, ...patch, updatedAt: Date.now() } : s)),
      }));
      try {
        await api.updateSession(id, patch);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const deleteSession = useCallback(
    async (id: string) => {
      apply((d) => ({
        ...d,
        sessions: d.sessions.filter((s) => s.id !== id),
        solves: d.solves.filter((s) => s.sessionId !== id),
      }));
      try {
        await api.deleteSession(id);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const addSolve = useCallback(
    async (solve: Solve): Promise<Solve> => {
      apply((d) => ({ ...d, solves: [solve, ...d.solves.filter((s) => s.id !== solve.id)] }));
      try {
        const saved = await api.createSolve(solve);
        setOnline(true);
        return saved;
      } catch {
        setOnline(false);
        return solve;
      }
    },
    [apply],
  );

  const updateSolve = useCallback(
    async (id: string, patch: Partial<Solve>) => {
      let merged: Solve | null = null;
      apply((d) => ({
        ...d,
        solves: d.solves.map((s) => {
          if (s.id !== id) return s;
          merged = { ...s, ...patch, id: s.id };
          return merged;
        }),
      }));
      if (!merged) return;
      try {
        await api.updateSolve(id, patch);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const deleteSolve = useCallback(
    async (id: string) => {
      apply((d) => ({ ...d, solves: d.solves.filter((s) => s.id !== id) }));
      try {
        await api.deleteSolve(id);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const addVideo = useCallback(
    (video: VideoRecord) => {
      apply((d) => ({ ...d, videos: [video, ...d.videos.filter((v) => v.id !== video.id)] }));
    },
    [apply],
  );

  const updateVideo = useCallback(
    async (id: string, patch: Partial<VideoRecord>) => {
      const existing = dbRef.current.videos.find((v) => v.id === id);
      if (!existing) return;
      const fromServer = !existing.id.startsWith("local-");
      apply((d) => ({ ...d, videos: d.videos.map((v) => (v.id === id ? { ...v, ...patch } : v)) }));
      if (!fromServer) return;
      try {
        await api.updateVideo(id, patch);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const deleteVideo = useCallback(
    async (id: string) => {
      apply((d) => ({ ...d, videos: d.videos.filter((v) => v.id !== id) }));
      if (id.startsWith("local-")) {
        // Locally stored video (IndexedDB): drop its blob too.
        void removeLocalVideoBlob(id);
        return;
      }
      try {
        await api.deleteVideo(id);
      } catch {
        setOnline(false);
      }
    },
    [apply],
  );

  const importData = useCallback(
    async (incoming: Partial<DB>) => {
      try {
        const merged = await api.importDb(incoming);
        apply(merged);
        return true;
      } catch {
        setOnline(false);
        apply((d) => {
          const sessionIds = new Set(d.sessions.map((s) => s.id));
          const solveIds = new Set(d.solves.map((s) => s.id));
          return {
            sessions: [...d.sessions, ...(incoming.sessions || []).filter((s) => !sessionIds.has(s.id))],
            solves: [...(incoming.solves || []).filter((s) => !solveIds.has(s.id)), ...d.solves],
            videos: d.videos,
          };
        });
        return false;
      }
    },
    [apply],
  );

  return {
    db,
    dbRef,
    ready,
    online,
    serverInfo,
    checkServer,
    createSession,
    updateSession,
    deleteSession,
    addSolve,
    updateSolve,
    deleteSolve,
    addVideo,
    updateVideo,
    deleteVideo,
    importData,
  };
}

export type DataStore = ReturnType<typeof useDataStore>;
