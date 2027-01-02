import express from "express";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { WebSocketServer, WebSocket } from "ws";
import * as selfsigned from "selfsigned";
import type { EventId, MoveToken, VideoRecord } from "../shared/types.ts";
import {
  createSession,
  createSolve,
  createVideo,
  deleteSession,
  deleteSolve,
  deleteVideo,
  getDB,
  importDB,
  paths,
  updateSession,
  updateSolve,
  updateVideo,
} from "./store.ts";

const PORT = Number(process.env.PORT || 8787);
const WANT_HTTPS = process.env.HTTPS === "1";
const app = express();

app.use(express.json({ limit: "60mb" }));

/* ------------------------------------------------------------------ */
/* Rooms + WebSocket bridge                                            */
/* ------------------------------------------------------------------ */

interface RoomState {
  moves: MoveToken[];
  startedAt: number | null;
  event?: EventId;
  scramble?: string;
  sourceName?: string;
  updatedAt: number;
}

type RoomRole = "source" | "viewer" | "camera";

interface ClientMeta {
  role: RoomRole;
  name: string;
}

interface Room {
  code: string;
  clients: Set<WebSocket>;
  meta: Map<WebSocket, ClientMeta>;
  state: RoomState;
  /** True while a source on the timer page is asking phones to stream the live preview. */
  watching: boolean;
  /** Scramble announced by the timer while idle so phones can pre-align the cube. */
  prepared: { event: EventId; scramble: string } | null;
}

const rooms = new Map<string, Room>();

function cleanRole(raw: unknown): RoomRole {
  return raw === "source" || raw === "camera" ? raw : "viewer";
}

function cleanRoomCode(code: unknown): string {
  return String(code || "LOBBY").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "LOBBY";
}

function getRoom(code: string): Room {
  const clean = cleanRoomCode(code);
  let room = rooms.get(clean);
  if (!room) {
    room = {
      code: clean,
      clients: new Set(),
      meta: new Map(),
      state: { moves: [], startedAt: null, updatedAt: Date.now() },
      watching: false,
      prepared: null,
    };
    rooms.set(clean, room);
  }
  return room;
}

function send(ws: WebSocket, data: unknown) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function broadcast(room: Room, data: unknown, except?: WebSocket) {
  for (const client of room.clients) {
    if (client !== except) send(client, data);
  }
}

function countsFor(room: Room) {
  const counts: { source: number; camera: number; viewer: number; cameraName?: string } = { source: 0, camera: 0, viewer: 0 };
  for (const meta of room.meta.values()) {
    counts[meta.role] += 1;
    if (meta.role === "camera" && !counts.cameraName) counts.cameraName = meta.name;
  }
  return counts;
}

function sendToRole(room: Room, role: RoomRole, data: unknown) {
  for (const [client, meta] of room.meta) {
    if (meta.role === role) send(client, data);
  }
}

function broadcastPresence(room: Room) {
  broadcast(room, { type: "presence", clients: room.clients.size, room: room.code, counts: countsFor(room) });
}

function roomPayload(room: Room) {
  return { type: "room", room: room.code, clients: room.clients.size, state: room.state, counts: countsFor(room) };
}

function attachWebSocketHandlers(target: WebSocketServer) {
  target.on("connection", (ws, req) => {
    const url = new URL(req.url || "/ws", "http://localhost");
    const room = getRoom(url.searchParams.get("room") || "LOBBY");
    const role = cleanRole(url.searchParams.get("role"));
    const name = (url.searchParams.get("name") || "device").slice(0, 40);
    room.clients.add(ws);
    room.meta.set(ws, { role, name });
    send(ws, { ...roomPayload(room), role, name });
    broadcastPresence(room);
    if (role === "source") {
      // Ask cameras to announce their status to the newly connected source.
      sendToRole(room, "camera", { type: "camera-watch", on: room.watching });
    }
    if (role === "camera" && room.watching) {
      // A phone that joins after the timer opened must still know its preview is wanted;
      // otherwise it never sends frames and the laptop stays on "Esperando imagen…".
      send(ws, { type: "camera-watch", on: true });
    }
    if (role === "camera" && room.prepared) {
      send(ws, { type: "prepare", ...room.prepared });
    }

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      const type = String(msg.type || "");
      if (type === "ping") {
        send(ws, { type: "pong", t: Date.now() });
        return;
      }
      if (type === "hello") {
        send(ws, roomPayload(room));
        return;
      }
      if (type === "move") {
        const move = String(msg.move || "").slice(0, 16);
        if (!move) return;
        const t = Math.max(0, Number(msg.t) || 0);
        if (role === "camera") {
          // Camera moves are proposals: only the source accepts and republishes them.
          sendToRole(room, "source", { type: "move", move, t, from: name });
          return;
        }
        if (role !== "source") return;
        room.state.moves.push({ move, t });
        if (room.state.moves.length > 800) room.state.moves.splice(0, room.state.moves.length - 800);
        room.state.updatedAt = Date.now();
        broadcast(room, { type: "move", move, t, from: name }, ws);
        return;
      }
      if (type === "prepare") {
        if (role !== "source") return;
        const scramble = String(msg.scramble || "");
        if (!scramble) return;
        room.prepared = { event: (msg.event as EventId) || "333", scramble };
        sendToRole(room, "camera", { type: "prepare", ...room.prepared });
        return;
      }
      if (type === "start") {
        if (role !== "source") return;
        room.prepared = null;
        room.state = {
          moves: [],
          startedAt: Date.now(),
          event: msg.event as EventId,
          scramble: String(msg.scramble || ""),
          sourceName: name,
          updatedAt: Date.now(),
        };
        broadcast(room, { type: "start", ...room.state, from: name }, ws);
        return;
      }
      if (type === "stop") {
        if (role !== "source") return;
        room.state.startedAt = null;
        room.state.updatedAt = Date.now();
        broadcast(room, { type: "stop", timeMs: Number(msg.timeMs) || 0, from: name }, ws);
        return;
      }
      if (type === "reset") {
        if (role !== "source") return;
        room.state.moves = [];
        room.state.startedAt = null;
        room.state.updatedAt = Date.now();
        broadcast(room, { type: "reset", from: name }, ws);
        return;
      }
      if (type === "camera-status") {
        if (role !== "camera") return;
        const clean: Record<string, unknown> = { type: "camera-status", from: name };
        for (const key of [
          "state",
          "active",
          "calibrated",
          "moves",
          "htm",
          "pauses",
          "rotations",
          "tps",
          "lastMove",
          "solved",
          "message",
          "event",
          "confidence",
          "lock",
          "doubtful",
          "profile",
          "mirror",
          "cameras",
          "cameraIndex",
          "cube",
        ]) {
          if (msg[key] !== undefined) clean[key] = msg[key];
        }
        sendToRole(room, "source", clean);
        return;
      }
      if (type === "camera-cmd") {
        if (role !== "source") return;
        const clean: Record<string, unknown> = { type: "camera-cmd", from: name, to: "camera", cmd: String(msg.cmd || "").slice(0, 24) };
        for (const key of ["on", "index", "action", "face", "color"]) {
          if (msg[key] !== undefined) clean[key] = msg[key];
        }
        sendToRole(room, "camera", clean);
        return;
      }
      if (type === "camera-frame") {
        if (role !== "camera" || typeof msg.data !== "string") return;
        if (msg.data.length > 400_000) return;
        sendToRole(room, "source", { type: "camera-frame", data: msg.data, ts: typeof msg.ts === "number" ? msg.ts : undefined, from: name });
        return;
      }
      if (type === "camera-watch") {
        if (role !== "source") return;
        room.watching = Boolean(msg.on);
        sendToRole(room, "camera", { type: "camera-watch", on: room.watching });
        return;
      }
    });

    ws.on("close", () => {
      const meta = room.meta.get(ws);
      room.clients.delete(ws);
      room.meta.delete(ws);
      broadcastPresence(room);
      if (meta?.role === "camera") {
        sendToRole(room, "source", { type: "camera-status", state: "off", active: false, from: meta.name, name: meta.name });
      }
      if (meta?.role === "source" && room.watching && ![...room.meta.values()].some((m) => m.role === "source")) {
        // The timer page went away: stop asking phones to stream preview frames.
        room.watching = false;
        sendToRole(room, "camera", { type: "camera-watch", on: false });
      }
      if (room.clients.size === 0) {
        setTimeout(() => {
          const current = rooms.get(room.code);
          if (current && current.clients.size === 0) rooms.delete(room.code);
        }, 10 * 60_000);
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* USB / serial bridge (optional native module)                        */
/* ------------------------------------------------------------------ */

interface SerialState {
  port: any;
  path: string;
  baud: number;
  room: string;
  openedAt: number;
}

let serialState: SerialState | null = null;

async function loadSerial(): Promise<any> {
  return import("serialport");
}

function looksLikeMove(token: string): boolean {
  return /^(?:\d+)?[URFDLBMESxyzurfdlb]w?(?:['2]|2'?)?$/.test(token);
}

function parseSerialLine(line: string): { move: string; t?: number } | null {
  const clean = line.replace(/#.*$/, "").trim();
  if (!clean) return null;
  const parts = clean.split(/[\s,;]+/).filter(Boolean);
  let t: number | undefined;
  let move: string | undefined;
  for (const part of parts) {
    if (/^-?\d+$/.test(part) && t === undefined) {
      t = Number(part);
    } else if (looksLikeMove(part)) {
      move = part;
    }
  }
  if (!move) return null;
  return { move, t };
}

function broadcastSerialMove(move: string, t: number) {
  if (!serialState) return;
  const room = getRoom(serialState.room);
  // The serial bridge has no explicit "start" line: the first move opens a new live run.
  if (room.state.startedAt === null || room.state.moves.length === 0) {
    room.state = {
      moves: [],
      startedAt: Date.now() - t,
      event: room.state.event,
      scramble: room.state.scramble,
      sourceName: "usb-bridge",
      updatedAt: Date.now(),
    };
    broadcast(room, { type: "start", ...room.state, from: "usb-bridge" });
  }
  room.state.moves.push({ move, t });
  if (room.state.moves.length > 800) room.state.moves.splice(0, room.state.moves.length - 800);
  room.state.updatedAt = Date.now();
  broadcast(room, { type: "move", move, t, from: "usb-bridge" });
}

async function closeSerial(): Promise<void> {
  const current = serialState;
  serialState = null;
  if (!current) return;
  await new Promise<void>((resolve) => {
    try {
      current.port.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

app.get("/api/system", async (_req, res) => {
  let serialAvailable = false;
  try {
    await loadSerial();
    serialAvailable = true;
  } catch {
    serialAvailable = false;
  }
  res.json({
    ok: true,
    version: "1.0.0",
    https: WANT_HTTPS,
    serialAvailable,
    dataDir: paths.dataDir,
    rooms: rooms.size,
    uptime: process.uptime(),
  });
});

/* ------------------------------------------------------------------ */
/* WCA scrambles (cubing.js random-state, generated on the server)      */
/* ------------------------------------------------------------------ */

const SCRAMBLE_EVENTS = new Set<EventId>([
  "222",
  "333",
  "444",
  "555",
  "666",
  "777",
  "333oh",
  "333bf",
  "333fm",
  "333mbf",
  "444bf",
  "555bf",
  "clock",
  "minx",
  "pyram",
  "skewb",
  "sq1",
]);

type RandomScrambler = (eventID: EventId) => Promise<{ toString(): string }>;
let cubingScrambler: RandomScrambler | null = null;
let cubingScramblerError: string | null = null;

async function getScrambler(): Promise<RandomScrambler> {
  if (cubingScrambler) return cubingScrambler;
  if (cubingScramblerError) throw new Error(cubingScramblerError);
  try {
    const mod = await import("cubing/scramble");
    cubingScrambler = (eventID: EventId) => mod.randomScrambleForEvent(eventID as Parameters<typeof mod.randomScrambleForEvent>[0]);
    return cubingScrambler;
  } catch (err) {
    cubingScramblerError = String(err);
    throw err;
  }
}

async function generateScrambleText(event: EventId): Promise<string> {
  const generate = await getScrambler();
  const alg = await generate(event);
  const text = alg.toString().trim();
  if (!text) throw new Error("scramble vacío");
  return text;
}

/** One pre-generated scramble per event so repeat requests answer instantly. */
const scramblePool = new Map<EventId, Promise<string>>();

function prefetchScramble(event: EventId): void {
  if (scramblePool.has(event)) return;
  const pending = generateScrambleText(event).catch((err) => {
    scramblePool.delete(event);
    throw err;
  });
  pending.catch(() => {
    /* consumed by the next request (or ignored) */
  });
  scramblePool.set(event, pending);
}

app.get("/api/scramble", async (req, res) => {
  const event = String(req.query.event || "333") as EventId;
  if (!SCRAMBLE_EVENTS.has(event)) {
    res.status(400).json({ ok: false, error: `Evento no válido: ${event}` });
    return;
  }
  try {
    const pooled = scramblePool.get(event);
    scramblePool.delete(event);
    const scramble = await (pooled ?? generateScrambleText(event));
    prefetchScramble(event);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, event, scramble, source: "cubing-random-state" });
  } catch (err) {
    res.status(503).json({
      ok: false,
      event,
      error: "No se pudo generar el scramble con cubing.js.",
      detail: String(err),
    });
  }
});

// Warm up the cubing.js worker in the background so the first scrambles are instant.
setTimeout(() => {
  for (const ev of ["333", "222", "444", "333oh"] as EventId[]) prefetchScramble(ev);
}, 250);

app.get("/api/serial/ports", async (_req, res) => {
  try {
    const { SerialPort } = await loadSerial();
    const ports = await SerialPort.list();
    res.json({ ok: true, ports });
  } catch (err) {
    res.status(501).json({
      ok: false,
      error: "serialport no está disponible en este equipo.",
      hint: "Ejecuta `npm install serialport` y reinicia el servidor.",
      detail: String(err),
    });
  }
});

app.get("/api/serial/status", (_req, res) => {
  res.json({
    ok: true,
    open: Boolean(serialState),
    path: serialState?.path,
    baud: serialState?.baud,
    room: serialState?.room,
    openedAt: serialState?.openedAt,
  });
});

app.post("/api/serial/open", async (req, res) => {
  try {
    const { SerialPort } = await loadSerial();
    const portPath = String(req.body?.path || "");
    const baud = Number(req.body?.baud) || 115200;
    const roomCode = cleanRoomCode(req.body?.room);
    if (!portPath) {
      res.status(400).json({ ok: false, error: "Falta el puerto serie." });
      return;
    }
    await closeSerial();
    const port = new SerialPort({ path: portPath, baudRate: baud, autoOpen: false });
    await new Promise<void>((resolve, reject) => {
      port.open((err: Error | null) => (err ? reject(err) : resolve()));
    });
    const openedAt = Date.now();
    serialState = { port, path: portPath, baud, room: roomCode, openedAt };
    let buffer = "";
    port.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        const parsed = parseSerialLine(line);
        if (parsed) {
          const t = parsed.t ?? Date.now() - openedAt;
          broadcastSerialMove(parsed.move, Math.max(0, t));
        }
        index = buffer.indexOf("\n");
      }
      if (buffer.length > 4000) buffer = buffer.slice(-1000);
    });
    port.on("close", () => {
      if (serialState?.port === port) serialState = null;
    });
    port.on("error", (err: Error) => console.error("[serial]", err.message));
    const room = getRoom(roomCode);
    broadcast(room, { type: "serial", status: "open", path: portPath, baud });
    res.json({ ok: true, path: portPath, baud, room: roomCode });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.post("/api/serial/close", async (_req, res) => {
  await closeSerial();
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Data API                                                            */
/* ------------------------------------------------------------------ */

app.get("/api/db", (_req, res) => {
  res.json(getDB());
});

app.post("/api/sessions", (req, res) => {
  res.status(201).json(createSession(req.body || {}));
});

app.patch("/api/sessions/:id", (req, res) => {
  const session = updateSession(req.params.id, req.body || {});
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(session);
});

app.delete("/api/sessions/:id", (req, res) => {
  res.json({ ok: deleteSession(req.params.id) });
});

app.post("/api/solves", (req, res) => {
  res.status(201).json(createSolve(req.body || {}));
});

app.patch("/api/solves/:id", (req, res) => {
  const solve = updateSolve(req.params.id, req.body || {});
  if (!solve) {
    res.status(404).json({ error: "Solve not found" });
    return;
  }
  res.json(solve);
});

app.delete("/api/solves/:id", (req, res) => {
  res.json({ ok: deleteSolve(req.params.id) });
});

app.get("/api/videos", (_req, res) => {
  res.json(getDB().videos);
});

app.post("/api/videos", express.raw({ type: () => true, limit: "600mb" }), (req, res) => {
  const body = req.body as Buffer;
  if (!Buffer.isBuffer(body) || body.length === 0) {
    res.status(400).json({ error: "Empty upload" });
    return;
  }
  const rawName = String(req.headers["x-file-name"] || "solve.mp4");
  let name = "solve.mp4";
  try {
    name = decodeURIComponent(rawName);
  } catch {
    name = rawName;
  }
  const mime = String(req.headers["content-type"] || "video/mp4");
  const event = String(req.headers["x-event"] || "333") as VideoRecord["event"];
  const duration = Number(req.headers["x-duration"]) || 0;
  const video = createVideo({ name, mime, size: body.length, event, duration, buffer: body });
  res.status(201).json(video);
});

app.patch("/api/videos/:id", (req, res) => {
  const video = updateVideo(req.params.id, req.body || {});
  if (!video) {
    res.status(404).json({ error: "Video not found" });
    return;
  }
  res.json(video);
});

app.delete("/api/videos/:id", (req, res) => {
  res.json({ ok: deleteVideo(req.params.id) });
});

app.get("/api/export", (_req, res) => {
  res.setHeader("Content-Disposition", 'attachment; filename="turnlab-export.json"');
  res.json(getDB());
});

app.post("/api/import", (req, res) => {
  res.json(importDB(req.body || {}));
});

app.use("/media", express.static(paths.uploadsDir, { maxAge: "1h", acceptRanges: true }));

/* ------------------------------------------------------------------ */
/* Static frontend + HTTPS                                             */
/* ------------------------------------------------------------------ */

const distDir = path.join(process.cwd(), "dist");
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.path.startsWith("/media")) {
      next();
      return;
    }
    if (req.accepts("html")) res.sendFile(path.join(distDir, "index.html"));
    else next();
  });
}

app.use((req, res) => {
  res.status(404).json({ error: `Not found: ${req.method} ${req.path}` });
});

const baseServer = http.createServer(app);
let activeServer: http.Server | https.Server = baseServer;

if (WANT_HTTPS) {
  try {
    const certDir = path.join(paths.dataDir, "certs");
    fs.mkdirSync(certDir, { recursive: true });
    const keyFile = path.join(certDir, "key.pem");
    const certFile = path.join(certDir, "cert.pem");
    let key: string;
    let cert: string;
    if (fs.existsSync(keyFile) && fs.existsSync(certFile)) {
      key = fs.readFileSync(keyFile, "utf8");
      cert = fs.readFileSync(certFile, "utf8");
    } else {
      const altNames: { type: 2 | 7; value?: string; ip?: string }[] = [
        { type: 2, value: "localhost" },
        { type: 7, ip: "127.0.0.1" },
      ];
      for (const nets of Object.values(os.networkInterfaces())) {
        for (const net of nets || []) {
          if (net.family === "IPv4" && !net.internal) altNames.push({ type: 7, ip: net.address });
        }
      }
      const pems = await selfsigned.generate([{ name: "commonName", value: "localhost" }], {
        notAfterDate: new Date(Date.now() + 3650 * 86400000),
        keySize: 2048,
        extensions: [{ name: "subjectAltName", altNames }],
      });
      key = pems.private;
      cert = pems.cert;
      fs.writeFileSync(keyFile, key);
      fs.writeFileSync(certFile, cert);
    }
    activeServer = https.createServer({ key, cert }, app);
  } catch (err) {
    console.error("[https] no se pudo crear el certificado, usando HTTP:", err);
  }
}

const wss = new WebSocketServer({ server: activeServer, path: "/ws" });
attachWebSocketHandlers(wss);

activeServer.listen(PORT, () => {
  const protocol = activeServer instanceof https.Server ? "https" : "http";
  console.log(`\n  TurnLab API  ${protocol}://localhost:${PORT}`);
  console.log(`  Data         ${paths.dataDir}`);
  console.log(`  WebSocket    ${protocol === "https" ? "wss" : "ws"}://localhost:${PORT}/ws\n`);
});

process.on("SIGINT", async () => {
  await closeSerial();
  process.exit(0);
});
