import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { DB, Session, Solve, VideoRecord } from "../shared/types.ts";

const dataDir = path.join(process.cwd(), "data");
const uploadsDir = path.join(dataDir, "uploads");
const dbFile = path.join(dataDir, "db.json");

fs.mkdirSync(uploadsDir, { recursive: true });

let db: DB = { sessions: [], solves: [], videos: [] };

function load() {
  try {
    if (fs.existsSync(dbFile)) {
      const raw = JSON.parse(fs.readFileSync(dbFile, "utf8")) as Partial<DB>;
      db = {
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
        solves: Array.isArray(raw.solves) ? raw.solves : [],
        videos: Array.isArray(raw.videos) ? raw.videos : [],
      };
    }
  } catch (err) {
    console.error("[store] could not read db.json, starting fresh:", err);
    db = { sessions: [], solves: [], videos: [] };
  }
  if (db.sessions.length === 0) {
    const now = Date.now();
    db.sessions.push({
      id: crypto.randomUUID(),
      name: "Main session",
      event: "333",
      createdAt: now,
      updatedAt: now,
    });
    persist();
  }
}

function persist() {
  const tmp = `${dbFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, dbFile);
}

load();

export function getDB(): DB {
  return db;
}

export function createSession(input: Partial<Session>): Session {
  const now = Date.now();
  const session: Session = {
    id: crypto.randomUUID(),
    name: String(input.name || "New session").slice(0, 80),
    event: (input.event || "333") as Session["event"],
    createdAt: now,
    updatedAt: now,
  };
  db.sessions.unshift(session);
  persist();
  return session;
}

export function updateSession(id: string, patch: Partial<Session>): Session | null {
  const session = db.sessions.find((s) => s.id === id);
  if (!session) return null;
  if (patch.name !== undefined) session.name = String(patch.name).slice(0, 80);
  if (patch.event !== undefined) session.event = patch.event;
  session.updatedAt = Date.now();
  persist();
  return session;
}

export function deleteSession(id: string): boolean {
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.id !== id);
  db.solves = db.solves.filter((s) => s.sessionId !== id);
  const changed = db.sessions.length !== before;
  if (changed) persist();
  return changed;
}

export function createSolve(input: Partial<Solve>): Solve {
  const now = Date.now();
  const solve: Solve = {
    id: input.id || crypto.randomUUID(),
    sessionId: input.sessionId || "",
    event: (input.event || "333") as Solve["event"],
    scramble: String(input.scramble || ""),
    moves: Array.isArray(input.moves) ? input.moves.slice(0, 5000) : [],
    timeMs: Number(input.timeMs) || 0,
    inspectionMs: input.inspectionMs,
    source: input.source || "manual",
    penalty: input.penalty || "OK",
    createdAt: input.createdAt || now,
    notes: input.notes,
    videoId: input.videoId,
    videoStart: input.videoStart,
    videoEnd: input.videoEnd,
    phases: input.phases,
    meta: input.meta,
  };
  db.solves.unshift(solve);
  if (db.solves.length > 20000) db.solves.length = 20000;
  const session = db.sessions.find((s) => s.id === solve.sessionId);
  if (session) session.updatedAt = now;
  persist();
  return solve;
}

export function updateSolve(id: string, patch: Partial<Solve>): Solve | null {
  const solve = db.solves.find((s) => s.id === id);
  if (!solve) return null;
  Object.assign(solve, {
    ...patch,
    id: solve.id,
    sessionId: patch.sessionId ?? solve.sessionId,
  });
  persist();
  return solve;
}

export function deleteSolve(id: string): boolean {
  const before = db.solves.length;
  db.solves = db.solves.filter((s) => s.id !== id);
  const changed = db.solves.length !== before;
  if (changed) persist();
  return changed;
}

export function createVideo(input: {
  name: string;
  mime: string;
  size: number;
  event: VideoRecord["event"];
  duration: number;
  buffer: Buffer;
}): VideoRecord {
  const id = crypto.randomUUID();
  const ext = input.mime.includes("webm") ? "webm" : input.mime.includes("quicktime") ? "mov" : "mp4";
  const fileName = `${id}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, fileName), input.buffer);
  const video: VideoRecord = {
    id,
    name: input.name.slice(0, 160) || "Solve video",
    mime: input.mime,
    size: input.size,
    event: input.event,
    duration: input.duration,
    createdAt: Date.now(),
    url: `/media/${fileName}`,
  };
  db.videos.unshift(video);
  persist();
  return video;
}

export function updateVideo(id: string, patch: Partial<VideoRecord>): VideoRecord | null {
  const video = db.videos.find((v) => v.id === id);
  if (!video) return null;
  if (patch.name !== undefined) video.name = String(patch.name).slice(0, 160);
  if (patch.event !== undefined) video.event = patch.event;
  if (patch.notes !== undefined) video.notes = String(patch.notes).slice(0, 2000);
  if (patch.calibration !== undefined) video.calibration = patch.calibration;
  if (patch.scramble !== undefined) video.scramble = String(patch.scramble).slice(0, 2000);
  if (patch.startMark !== undefined) video.startMark = Number(patch.startMark) || 0;
  if (patch.endMark !== undefined) video.endMark = Number(patch.endMark) || 0;
  if (patch.analysisMoves !== undefined) video.analysisMoves = patch.analysisMoves.slice(0, 5000);
  if (patch.solveId !== undefined) video.solveId = patch.solveId;
  persist();
  return video;
}

export function deleteVideo(id: string): boolean {
  const video = db.videos.find((v) => v.id === id);
  if (!video) return false;
  db.videos = db.videos.filter((v) => v.id !== id);
  const file = path.join(uploadsDir, path.basename(video.url));
  try {
    fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
  persist();
  return true;
}

export function importDB(incoming: Partial<DB>): DB {
  const sessionIds = new Set(db.sessions.map((s) => s.id));
  for (const s of incoming.sessions || []) {
    if (!sessionIds.has(s.id)) db.sessions.push(s);
  }
  const solveIds = new Set(db.solves.map((s) => s.id));
  for (const s of incoming.solves || []) {
    if (!solveIds.has(s.id)) db.solves.push(s);
  }
  persist();
  return db;
}

export const paths = { dataDir, uploadsDir, dbFile };
