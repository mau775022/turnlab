import type { EventId, MoveToken } from "../../shared/types";
import { cleanCubePayload, type CubeScanPayload } from "./cubeScan";

export type RoomRole = "source" | "viewer" | "camera";

export interface RoomStatePayload {
  moves: MoveToken[];
  startedAt: number | null;
  event?: EventId;
  scramble?: string;
  sourceName?: string;
  updatedAt?: number;
}

export interface PresenceCounts {
  source: number;
  camera: number;
  viewer: number;
  cameraName?: string;
}

export type CameraPeerState =
  | "off"
  | "idle"
  | "calibrating"
  | "tracking"
  | "lost"
  | "unsupported"
  | "no_cube"
  | "low_confidence"
  | "paused_resync";

/** Presence lock shared with the computer (mirrors `PresenceState`). */
export type CameraLockState = "NO_CUBE" | "LOW_CONFIDENCE" | "LOCKED";

export interface CameraDeviceOption {
  id: string;
  label: string;
}

export interface CameraPeerStatus {
  state: CameraPeerState;
  active: boolean;
  calibrated?: boolean;
  moves?: number;
  /** Turns (HTM) counted by the phone's live analysis. */
  htm?: number;
  /** Pauses between detected turns (gaps ≥ 450 ms). */
  pauses?: number;
  /** Whole-cube rotations (x/y/z) present in the sequence. */
  rotations?: number;
  tps?: number;
  lastMove?: string;
  /** True once the tracked cube state is fully solved. */
  solved?: boolean;
  message?: string;
  event?: EventId;
  name?: string;
  /** Presence quality 0..1 and lock state (debounced). */
  confidence?: number;
  lock?: CameraLockState;
  /** Number of doubtful cells in the current cube readout. */
  doubtful?: number;
  /** Colour profile kind ("standard" · "auto" · "custom"). */
  profile?: string;
  /** Preview mirror flag (presentation only). */
  mirror?: boolean;
  /** Cameras available on the phone + selected index. */
  cameras?: CameraDeviceOption[];
  cameraIndex?: number;
  /** Authoritative / scanned cube readout, facelets and validation. */
  cube?: CubeScanPayload;
}

/** Commands sent from the computer (`/solve`) to the phone camera. */
export type CameraCommand =
  | { cmd: "pause" }
  | { cmd: "resume" }
  | { cmd: "resync" }
  | { cmd: "restart" }
  | { cmd: "mirror"; on: boolean }
  | { cmd: "camera"; index: number }
  | { cmd: "scan"; action: "start" | "cancel" | "apply" }
  | { cmd: "scan-target"; face: string | null }
  | { cmd: "correct"; face: string; index: number; color: number }
  | { cmd: "profile"; action: "auto" | "reset" };

export interface CameraCommandEvent {
  command: CameraCommand;
  nonce: number;
}

export function cleanCameraCommand(raw: any): CameraCommand | undefined {
  const cmd = String(raw?.cmd || "");
  const faces = ["U", "R", "F", "D", "L", "B"];
  switch (cmd) {
    case "pause":
    case "resume":
    case "resync":
    case "restart":
      return { cmd };
    case "mirror":
      return { cmd: "mirror", on: Boolean(raw?.on) };
    case "camera": {
      const index = Number(raw?.index);
      if (!Number.isFinite(index) || index < 0 || index > 15) return undefined;
      return { cmd: "camera", index: Math.floor(index) };
    }
    case "scan": {
      const action = String(raw?.action || "");
      if (action !== "start" && action !== "cancel" && action !== "apply") return undefined;
      return { cmd: "scan", action };
    }
    case "scan-target": {
      const face = raw?.face === null || raw?.face === undefined ? null : String(raw.face);
      if (face !== null && !faces.includes(face)) return undefined;
      return { cmd: "scan-target", face };
    }
    case "correct": {
      const face = String(raw?.face || "");
      const index = Number(raw?.index);
      const color = Number(raw?.color);
      if (!faces.includes(face)) return undefined;
      if (!Number.isFinite(index) || index < 0 || index > 63) return undefined;
      if (!Number.isFinite(color) || color < 0 || color > 5) return undefined;
      return { cmd: "correct", face, index: Math.floor(index), color: Math.floor(color) };
    }
    case "profile": {
      const action = String(raw?.action || "");
      if (action !== "auto" && action !== "reset") return undefined;
      return { cmd: "profile", action };
    }
    default:
      return undefined;
  }
}

export interface TransportInfo {
  kind: "local" | "cloud";
  label: string;
  detail?: string;
}

export interface RoomHandlers {
  onStatus?: (status: "connecting" | "open" | "closed" | "error", detail?: string) => void;
  onTransport?: (info: TransportInfo) => void;
  onRoom?: (info: { room: string; clients: number; state: RoomStatePayload; counts?: PresenceCounts }) => void;
  onPresence?: (clients: number, counts?: PresenceCounts) => void;
  onMove?: (move: string, t: number, from?: string) => void;
  onStart?: (state: RoomStatePayload & { from?: string }) => void;
  onStop?: (timeMs: number) => void;
  onReset?: () => void;
  onPrepare?: (info: { event: EventId; scramble: string }) => void;
  onCameraStatus?: (status: CameraPeerStatus) => void;
  onCameraFrame?: (dataUrl: string, ts?: number) => void;
  onCameraWatch?: (on: boolean) => void;
  onCameraCommand?: (command: CameraCommand) => void;
  onSerial?: (info: { status: string; path?: string; baud?: number }) => void;
}

/* ------------------------------------------------------------------ */
/* Backend detection + cloud relay configuration                       */
/* ------------------------------------------------------------------ */

const CLOUD_BROKERS = [
  { url: "wss://broker.emqx.io:8084/mqtt", label: "EMQX" },
  { url: "wss://broker.hivemq.com:8884/mqtt", label: "HiveMQ" },
];

const TOPIC_PREFIX = "turnlab/v3/rooms";
const PEER_TIMEOUT_MS = 10_500;
const HEARTBEAT_MS = 2_500;

let backendProbe: { at: number; value: boolean } | null = null;

/** True when TurnLab's own Node backend (Express + /ws) is reachable on this origin. */
export async function hasLocalBackend(): Promise<boolean> {
  if (backendProbe && Date.now() - backendProbe.at < 20_000) return backendProbe.value;
  let value = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const res = await fetch("/api/system", { signal: controller.signal, cache: "no-store" });
      if (res.ok) {
        const ct = res.headers.get("content-type") || "";
        if (ct.includes("json")) {
          const data = (await res.json()) as { ok?: boolean; rooms?: number };
          value = Boolean(data && data.ok === true && typeof data.rooms === "number");
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    value = false;
  }
  backendProbe = { at: Date.now(), value };
  return value;
}

export function wsUrl(room: string, role: RoomRole, name: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const q = new URLSearchParams({ room, role, name });
  return `${proto}//${window.location.host}/ws?${q.toString()}`;
}

export function roomInviteLink(code: string, role?: RoomRole): string {
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("room", cleanCode(code));
  if (role) url.searchParams.set("role", role);
  url.hash = "#/connect";
  return url.toString();
}

export function cleanCode(code: string): string {
  return String(code || "LOBBY")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12) || "LOBBY";
}

function randomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanState(raw: any): RoomStatePayload {
  return {
    moves: Array.isArray(raw?.moves) ? (raw.moves as MoveToken[]).filter((m) => m && typeof m.move === "string") : [],
    startedAt: typeof raw?.startedAt === "number" ? raw.startedAt : null,
    event: (raw?.event as EventId) || "333",
    scramble: typeof raw?.scramble === "string" ? raw.scramble : "",
    sourceName: typeof raw?.sourceName === "string" ? raw.sourceName : undefined,
    updatedAt: typeof raw?.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
}

const CAMERA_STATES: CameraPeerState[] = [
  "off",
  "idle",
  "calibrating",
  "tracking",
  "lost",
  "unsupported",
  "no_cube",
  "low_confidence",
  "paused_resync",
];
const CAMERA_LOCKS: CameraLockState[] = ["NO_CUBE", "LOW_CONFIDENCE", "LOCKED"];

function unitNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : undefined;
}

function cleanCameras(raw: unknown): CameraDeviceOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CameraDeviceOption[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.slice(0, 200) : "";
    const label = typeof item.label === "string" && item.label ? item.label.slice(0, 60) : "Cámara";
    out.push({ id, label });
  }
  return out.slice(0, 12);
}

export function cleanCameraStatus(raw: any, fallbackName?: string): CameraPeerStatus {
  const rawState = String(raw?.state || "idle");
  const state: CameraPeerState = CAMERA_STATES.includes(rawState as CameraPeerState) ? (rawState as CameraPeerState) : "idle";
  const confidence = unitNumber(raw?.confidence);
  const lock = CAMERA_LOCKS.includes(raw?.lock as CameraLockState) ? (raw.lock as CameraLockState) : undefined;
  const doubtfulRaw = Number(raw?.doubtful);
  const cameraIndexRaw = Number(raw?.cameraIndex);
  return {
    state,
    active: Boolean(raw?.active),
    calibrated: raw?.calibrated === undefined ? undefined : Boolean(raw.calibrated),
    moves: raw?.moves === undefined ? undefined : Number(raw.moves) || 0,
    htm: raw?.htm === undefined ? undefined : Number(raw.htm) || 0,
    pauses: raw?.pauses === undefined ? undefined : Number(raw.pauses) || 0,
    rotations: raw?.rotations === undefined ? undefined : Number(raw.rotations) || 0,
    tps: raw?.tps === undefined ? undefined : Number(raw.tps) || 0,
    lastMove: typeof raw?.lastMove === "string" && raw.lastMove ? raw.lastMove : undefined,
    solved: raw?.solved === undefined ? undefined : Boolean(raw.solved),
    message: typeof raw?.message === "string" && raw.message ? raw.message : undefined,
    event: raw?.event as EventId | undefined,
    name: (typeof raw?.name === "string" && raw.name) || fallbackName,
    confidence,
    lock,
    doubtful: Number.isFinite(doubtfulRaw) ? Math.max(0, Math.min(200, Math.round(doubtfulRaw))) : undefined,
    profile: typeof raw?.profile === "string" && raw.profile ? raw.profile.slice(0, 40) : undefined,
    mirror: raw?.mirror === undefined ? undefined : Boolean(raw.mirror),
    cameras: cleanCameras(raw?.cameras),
    cameraIndex: Number.isFinite(cameraIndexRaw) && cameraIndexRaw >= 0 ? Math.min(15, Math.floor(cameraIndexRaw)) : undefined,
    cube: cleanCubePayload(raw?.cube),
  };
}

interface Peer {
  role: RoomRole;
  name: string;
  lastSeen: number;
}

/**
 * Resilient realtime client for the computer ↔ phone room.
 *
 * - With TurnLab's Node backend (local / any Node host) it uses the native WebSocket at /ws.
 * - On static hosting such as Vercel it automatically switches to a keyless cloud relay
 *   (MQTT over WSS through two public brokers with automatic redundancy).
 */
export class RoomClient {
  readonly clientId = randomId("tl");
  private roomCode: string;
  private role: RoomRole;
  private name: string;

  private transport: "local" | "cloud" | null = null;
  private ws: WebSocket | null = null;
  private wsOpened = false;
  private mqttClients = new Map<string, any>();
  private mqttConnected = new Set<string>();
  private topic = "";

  private closedManually = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private cloudWatchTimer: ReturnType<typeof setInterval> | null = null;

  private seen = new Set<string>();
  private seq = 0;
  private peers = new Map<string, Peer>();
  private lastPresenceKey = "";
  private lastStateKey = "";

  private stateProvider: (() => RoomStatePayload) | null = null;
  private cameraStatus: CameraPeerStatus | null = null;
  private lastPrepare: { event: EventId; scramble: string } | null = null;
  private watchOn = false;

  public connected = false;
  handlers: RoomHandlers = {};

  constructor(room: string, role: RoomRole, name: string) {
    this.roomCode = cleanCode(room);
    this.role = role;
    this.name = name;
    this.topic = `${TOPIC_PREFIX}/${this.roomCode}/bus`;
  }

  setStateProvider(fn: () => RoomStatePayload) {
    this.stateProvider = fn;
  }

  connect(handlers: RoomHandlers) {
    this.handlers = handlers;
    this.closedManually = false;
    void this.open();
  }

  private async open() {
    this.handlers.onStatus?.("connecting");
    const local = await hasLocalBackend();
    if (this.closedManually) return;
    if (local) this.openLocal();
    else void this.openCloud();
  }

  /* ------------------------------------------------------------------ */
  /* Local WebSocket transport                                           */
  /* ------------------------------------------------------------------ */

  private openLocal() {
    this.transport = "local";
    this.handlers.onTransport?.({ kind: "local", label: "Sala local", detail: "WebSocket de TurnLab" });
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(this.roomCode, this.role, this.name));
    } catch (err) {
      this.fallbackToCloud(String(err));
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.wsOpened = true;
      this.connected = true;
      this.handlers.onStatus?.("open");
      this.clearLocalTimers();
      this.pingTimer = setInterval(() => {
        if (this.ws === ws) this.send({ type: "ping", t: Date.now() });
      }, 20000);
      if (this.role === "source" && this.watchOn) this.send({ type: "camera-watch", on: true });
      if (this.role === "camera" && this.cameraStatus) this.publishTo("source", { type: "camera-status", ...this.cameraStatus });
    };
    ws.onmessage = (event) => {
      let msg: any;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.handleLocalMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.clearLocalTimers();
      if (this.closedManually) return;
      this.handlers.onStatus?.("closed");
      if (!this.wsOpened) {
        // The server is reachable over HTTP but /ws does not answer: use the cloud relay.
        this.fallbackToCloud("WebSocket local no disponible");
        return;
      }
      this.ws = null;
      this.scheduleLocalRetry();
    };
    ws.onerror = () => {
      this.handlers.onStatus?.("error");
    };
  }

  private fallbackToCloud(reason: string) {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.wsOpened = false;
    if (this.closedManually) return;
    console.warn("[room] usando relay en la nube:", reason);
    void this.openCloud();
  }

  private scheduleLocalRetry() {
    if (this.closedManually) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closedManually && this.transport === "local" && !this.ws) this.openLocal();
    }, 2500);
  }

  private clearLocalTimers() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pingTimer = null;
    this.retryTimer = null;
  }

  private handleLocalMessage(msg: any) {
    switch (msg?.type) {
      case "room":
        this.handlers.onRoom?.({
          room: msg.room || this.roomCode,
          clients: Number(msg.clients) || 0,
          state: cleanState(msg.state),
          counts: msg.counts as PresenceCounts | undefined,
        });
        break;
      case "presence":
        this.handlers.onPresence?.(Number(msg.clients) || 0, msg.counts as PresenceCounts | undefined);
        break;
      case "move":
        this.handlers.onMove?.(String(msg.move), Number(msg.t) || 0, msg.from);
        break;
      case "start":
        this.handlers.onStart?.({ ...cleanState(msg), from: msg.from });
        break;
      case "stop":
        this.handlers.onStop?.(Number(msg.timeMs) || 0);
        break;
      case "reset":
        this.handlers.onReset?.();
        break;
      case "prepare":
        this.handlers.onPrepare?.({ event: (msg.event as EventId) || "333", scramble: String(msg.scramble || "") });
        break;
      case "camera-status":
        this.handlers.onCameraStatus?.(cleanCameraStatus(msg, msg.from));
        break;
      case "camera-frame":
        if (typeof msg.data === "string") this.handlers.onCameraFrame?.(msg.data, typeof msg.ts === "number" ? msg.ts : undefined);
        break;
      case "camera-watch":
        this.handlers.onCameraWatch?.(Boolean(msg.on));
        if (Boolean(msg.on) && this.role === "camera" && this.cameraStatus) {
          this.publishTo("source", { type: "camera-status", ...this.cameraStatus });
        }
        break;
      case "camera-cmd": {
        if (msg.to && msg.to !== this.role) break;
        if (this.role !== "camera") break;
        const command = cleanCameraCommand(msg);
        if (command) this.handlers.onCameraCommand?.(command);
        break;
      }
      case "serial":
        this.handlers.onSerial?.(msg);
        break;
      default:
        break;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Cloud relay transport (MQTT over secure WebSocket, keyless)         */
  /* ------------------------------------------------------------------ */

  private async openCloud() {
    if (this.closedManually) return;
    this.transport = "cloud";
    this.handlers.onTransport?.({
      kind: "cloud",
      label: "Sala en la nube",
      detail: "Relay seguro entre dispositivos",
    });
    let mqtt: any;
    try {
      mqtt = await import("mqtt");
    } catch (err) {
      this.handlers.onStatus?.("error", String(err));
      this.handlers.onStatus?.("closed");
      return;
    }
    if (this.closedManually || this.transport !== "cloud") return;
    if (this.mqttClients.size > 0) return;
    this.startCloudTimers();
    CLOUD_BROKERS.forEach((broker, index) => {
      if (this.closedManually) return;
      const key = broker.url;
      let client: any;
      try {
        client = mqtt.connect(broker.url, {
          clientId: `${this.clientId}_${index}`.slice(0, 60),
          clean: true,
          keepalive: 30,
          reconnectPeriod: 4000,
          connectTimeout: 9000,
          protocolVersion: 4,
        });
      } catch (err) {
        console.warn("[room] broker no disponible:", broker.label, err);
        return;
      }
      this.mqttClients.set(key, client);
      client.on("connect", () => {
        if (this.closedManually) return;
        this.mqttConnected.add(key);
        client.subscribe(this.topic, { qos: 0 }, (err: unknown) => {
          if (err) console.warn("[room] suscripción fallida:", broker.label, err);
        });
        this.markCloudOpen();
        // Announce ourselves on every broker so peers connected to any broker hear us.
        this.publishHello();
        this.publishPresence();
        if (this.role === "source") {
          this.publishState(true);
          if (this.lastPrepare) this.publish(this.lastPrepare, "prepare");
          if (this.watchOn) this.broadcastWatch();
        }
        if (this.role === "camera" && this.cameraStatus) {
          this.publishTo("source", { type: "camera-status", ...this.cameraStatus });
        }
      });
      client.on("message", (_topic: string, payload: Uint8Array) => {
        if (this.closedManually) return;
        this.handleCloudMessage(BufferLike.toString(payload));
      });
      client.on("close", () => {
        this.mqttConnected.delete(key);
        this.updateCloudStatus();
      });
      client.on("offline", () => {
        this.mqttConnected.delete(key);
        this.updateCloudStatus();
      });
      client.on("error", () => {
        this.mqttConnected.delete(key);
        this.updateCloudStatus();
      });
    });
  }

  private markCloudOpen() {
    const was = this.connected;
    this.connected = true;
    const names = CLOUD_BROKERS.filter((b) => this.mqttConnected.has(b.url)).map((b) => b.label);
    this.handlers.onTransport?.({
      kind: "cloud",
      label: "Sala en la nube",
      detail: names.length ? `Relay seguro · ${names.join(" + ")}` : "Relay seguro",
    });
    if (!was) this.handlers.onStatus?.("open");
  }

  private updateCloudStatus() {
    if (this.closedManually || this.transport !== "cloud") return;
    if (this.mqttConnected.size === 0) {
      if (this.connected) {
        this.connected = false;
        this.handlers.onStatus?.("closed");
      }
    } else {
      this.markCloudOpen();
    }
  }

  private startCloudTimers() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.connected) return;
      this.publishPresence();
      if (this.role === "source") {
        this.publishState();
        if (this.lastPrepare) this.publish(this.lastPrepare, "prepare");
        if (this.watchOn) this.broadcastWatch();
      }
      if (this.role === "camera" && this.cameraStatus) {
        // Re-announce the camera status in case the source joined after us.
        this.cloudPublishText(JSON.stringify(this.buildEnvelope({ type: "camera-status", to: "source", ...this.cameraStatus })));
      }
    }, HEARTBEAT_MS);
    this.pruneTimer = setInterval(() => this.prunePeers(), HEARTBEAT_MS);
  }

  private clearCloudTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    if (this.cloudWatchTimer) clearInterval(this.cloudWatchTimer);
    this.heartbeatTimer = null;
    this.pruneTimer = null;
    this.cloudWatchTimer = null;
  }

  private cloudPublishText(text: string) {
    for (const client of this.mqttClients.values()) {
      try {
        if (client.connected) client.publish(this.topic, text, { qos: 0 });
      } catch {
        /* ignore broker hiccups */
      }
    }
  }

  private buildEnvelope(data: Record<string, unknown>): Record<string, unknown> {
    return {
      ...data,
      id: `${this.clientId}:${++this.seq}`,
      from: this.clientId,
      role: this.role,
      name: this.name,
    };
  }

  private publishHello() {
    this.cloudPublishText(JSON.stringify(this.buildEnvelope({ type: "hello", role: this.role, name: this.name })));
  }

  private publishPresence() {
    const data: Record<string, unknown> = { type: "presence", name: this.name };
    if (this.role === "camera" && this.cameraStatus) data.cameraState = this.cameraStatus;
    if (this.role === "source" && this.watchOn) data.watch = true;
    this.cloudPublishText(JSON.stringify(this.buildEnvelope(data)));
  }

  private publishState(force = false) {
    if (!this.stateProvider) return;
    const state = this.stateProvider();
    const key = `${state.startedAt ?? ""}|${state.moves.length}|${state.event || ""}|${state.scramble || ""}|${state.sourceName || ""}`;
    if (!force && key === this.lastStateKey) return;
    this.lastStateKey = key;
    this.cloudPublishText(JSON.stringify(this.buildEnvelope({ type: "state", state })));
  }

  private broadcastWatch() {
    if (this.role !== "source") return;
    this.cloudPublishText(JSON.stringify(this.buildEnvelope({ type: "camera-watch", on: this.watchOn })));
  }

  private handleCloudMessage(text: string) {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || !msg.type) return;
    if (msg.from === this.clientId) return;
    if (typeof msg.id === "string") {
      if (this.seen.has(msg.id)) return;
      this.seen.add(msg.id);
      if (this.seen.size > 800) {
        const first = this.seen.values().next().value;
        if (first) this.seen.delete(first);
      }
    }
    if (msg.from) this.markPeer(String(msg.from), msg.role, msg.name);

    // Point-to-point messages (camera → source or source → camera) are filtered by target role.
    if (msg.to && msg.to !== this.role) return;

    switch (msg.type) {
      case "hello":
        if (this.role === "source") {
          this.publishState(true);
          if (this.lastPrepare) this.publish(this.lastPrepare, "prepare");
          if (this.watchOn) this.broadcastWatch();
        } else if (this.role === "camera" && this.cameraStatus) {
          this.publishTo("source", { type: "camera-status", ...this.cameraStatus });
        }
        break;
      case "state":
        if (this.role !== "source" && msg.role === "source") {
          this.handlers.onRoom?.({
            room: this.roomCode,
            clients: this.totalPeers(),
            state: cleanState(msg.state),
          });
        }
        break;
      case "presence":
        if (this.role === "source" && msg.role === "camera" && msg.cameraState && typeof msg.cameraState === "object") {
          this.handlers.onCameraStatus?.(cleanCameraStatus(msg.cameraState, msg.name));
        }
        break;
      case "move":
        // Accepted camera proposals (source) and broadcast moves (viewers) are role-checked.
        if (this.role === "source" && msg.role !== "camera") break;
        if (this.role === "viewer" && msg.role !== "source") break;
        if (this.role === "camera") break;
        this.handlers.onMove?.(String(msg.move || ""), Number(msg.t) || 0, msg.name || msg.from);
        break;
      case "start":
        if (this.role !== "source" && msg.role === "source") this.handlers.onStart?.({ ...cleanState(msg), from: msg.from });
        break;
      case "stop":
        if (this.role !== "source" && msg.role === "source") this.handlers.onStop?.(Number(msg.timeMs) || 0);
        break;
      case "reset":
        if (this.role !== "source" && msg.role === "source") this.handlers.onReset?.();
        break;
      case "prepare":
        if (this.role === "camera" && msg.role === "source") this.handlers.onPrepare?.({ event: (msg.event as EventId) || "333", scramble: String(msg.scramble || "") });
        break;
      case "camera-status":
        if (this.role === "source" && msg.role === "camera") this.handlers.onCameraStatus?.(cleanCameraStatus(msg, msg.name || msg.from));
        break;
      case "camera-frame":
        if (this.role === "source" && msg.role === "camera" && typeof msg.data === "string") {
          this.handlers.onCameraFrame?.(msg.data, typeof msg.ts === "number" ? msg.ts : undefined);
        }
        break;
      case "camera-watch":
        if (this.role === "source" || msg.role !== "source") break;
        this.handlers.onCameraWatch?.(Boolean(msg.on));
        if (Boolean(msg.on) && this.role === "camera" && this.cameraStatus) {
          this.publishTo("source", { type: "camera-status", ...this.cameraStatus });
        }
        break;
      case "camera-cmd": {
        if (this.role !== "camera" || msg.role !== "source") break;
        const command = cleanCameraCommand(msg);
        if (command) this.handlers.onCameraCommand?.(command);
        break;
      }
      case "bye":
        if (typeof msg.from === "string") {
          this.peers.delete(msg.from);
          this.notifyPresence(true);
        }
        break;
      default:
        break;
    }
  }

  private markPeer(id: string, role: unknown, name: unknown) {
    if (!id) return;
    const cleanRole: RoomRole = role === "source" || role === "camera" ? role : "viewer";
    const prev = this.peers.get(id);
    const next: Peer = {
      role: cleanRole,
      name: typeof name === "string" && name ? name : prev?.name || "Dispositivo",
      lastSeen: Date.now(),
    };
    this.peers.set(id, next);
    if (!prev || prev.role !== next.role || (prev.name !== next.name && cleanRole === "camera")) {
      this.notifyPresence(true);
    }
  }

  private prunePeers() {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) this.notifyPresence(true);
  }

  private totalPeers(): number {
    return this.peers.size + 1;
  }

  private counts(): PresenceCounts {
    const counts: PresenceCounts = {
      source: this.role === "source" ? 1 : 0,
      camera: this.role === "camera" ? 1 : 0,
      viewer: this.role === "viewer" ? 1 : 0,
    };
    if (this.role === "camera") counts.cameraName = this.name;
    for (const peer of this.peers.values()) {
      counts[peer.role] += 1;
      if (peer.role === "camera" && !counts.cameraName) counts.cameraName = peer.name;
    }
    return counts;
  }

  private notifyPresence(force = false) {
    const counts = this.counts();
    const key = `${counts.source}|${counts.camera}|${counts.viewer}|${counts.cameraName || ""}|${this.totalPeers()}`;
    if (!force && key === this.lastPresenceKey) return;
    this.lastPresenceKey = key;
    this.handlers.onPresence?.(this.totalPeers(), counts);
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  send(data: Record<string, unknown>) {
    if (this.transport === "cloud") {
      this.cloudPublishText(JSON.stringify(this.buildEnvelope(data)));
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
  }

  /** Publishes a message with a restricted target role in the cloud relay. */
  private publishTo(target: RoomRole, data: Record<string, unknown>) {
    if (this.transport === "cloud") {
      this.cloudPublishText(JSON.stringify(this.buildEnvelope({ ...data, to: target })));
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
  }

  publishPrepare(info: { event: EventId; scramble: string }) {
    this.lastPrepare = { event: info.event, scramble: info.scramble };
    this.publish({ type: "prepare", event: info.event, scramble: info.scramble });
  }

  publishCameraStatus(status: CameraPeerStatus) {
    this.cameraStatus = status;
    this.publishTo("source", { type: "camera-status", ...status });
  }

  publishCameraFrame(dataUrl: string, ts = Date.now()) {
    this.publishTo("source", { type: "camera-frame", data: dataUrl, ts });
  }

  publishCameraMove(move: string, t: number) {
    this.publishTo("source", { type: "move", move, t });
  }

  /** Source → camera control command (pause, resync, mirror, camera switch, scan, fix…). */
  publishCameraCommand(command: CameraCommand) {
    this.publishTo("camera", { type: "camera-cmd", ...command });
  }

  setCameraWatch(on: boolean) {
    this.watchOn = on;
    if (this.cloudWatchTimer) {
      clearInterval(this.cloudWatchTimer);
      this.cloudWatchTimer = null;
    }
    this.send({ type: "camera-watch", on });
    if (on) {
      // Repeat the request so a phone that connects or reconnects later starts streaming
      // the preview without waiting for the timer to toggle it again.
      this.cloudWatchTimer = setInterval(() => {
        if (this.transport === "cloud") {
          if (this.connected) this.broadcastWatch();
        } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.send({ type: "camera-watch", on: true });
        }
      }, HEARTBEAT_MS);
    }
  }

  /** Alias of send used for explicit event publishes. */
  private publish(data: Record<string, unknown>, type?: string) {
    this.send(type ? { ...data, type } : data);
  }

  close() {
    this.closedManually = true;
    if (this.transport === "cloud") {
      try {
        if (this.role === "source" && this.watchOn) this.send({ type: "camera-watch", on: false });
        this.cloudPublishText(JSON.stringify(this.buildEnvelope({ type: "bye" })));
      } catch {
        /* ignore */
      }
    }
    this.clearLocalTimers();
    this.clearCloudTimers();
    this.connected = false;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    for (const client of this.mqttClients.values()) {
      try {
        client.end(true);
      } catch {
        /* ignore */
      }
    }
    this.mqttClients.clear();
    this.mqttConnected.clear();
  }
}

/** Minimal UTF-8 decoder for MQTT payloads that works in every browser. */
const BufferLike = {
  toString(payload: Uint8Array): string {
    if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(payload);
    let out = "";
    for (let i = 0; i < payload.length; i++) out += String.fromCharCode(payload[i]);
    return out;
  },
};
