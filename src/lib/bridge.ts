import type { EventId, MoveToken } from "../../shared/types";

export interface RoomStatePayload {
  moves: MoveToken[];
  startedAt: number | null;
  event?: EventId;
  scramble?: string;
  sourceName?: string;
}

export interface RoomHandlers {
  onStatus?: (status: "connecting" | "open" | "closed" | "error", detail?: string) => void;
  onRoom?: (info: { room: string; clients: number; state: RoomStatePayload }) => void;
  onPresence?: (clients: number) => void;
  onMove?: (move: string, t: number, from?: string) => void;
  onStart?: (state: RoomStatePayload & { from?: string }) => void;
  onStop?: (timeMs: number) => void;
  onReset?: () => void;
  onSerial?: (info: { status: string; path?: string; baud?: number }) => void;
}

export function wsUrl(room: string, role: "source" | "viewer", name: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const q = new URLSearchParams({ room, role, name });
  return `${proto}//${window.location.host}/ws?${q.toString()}`;
}

/** Resilient WebSocket client for the computer ↔ phone live bridge. */
export class RoomClient {
  private ws: WebSocket | null = null;
  private closedManually = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  public connected = false;
  handlers: RoomHandlers = {};

  constructor(
    public room: string,
    public role: "source" | "viewer",
    public name: string,
  ) {}

  connect(handlers: RoomHandlers) {
    this.handlers = handlers;
    this.closedManually = false;
    this.open();
  }

  private open() {
    this.handlers.onStatus?.("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(this.room, this.role, this.name));
    } catch (err) {
      this.handlers.onStatus?.("error", String(err));
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.handlers.onStatus?.("open");
      this.pingTimer = setInterval(() => this.send({ type: "ping", t: Date.now() }), 20000);
    };
    ws.onmessage = (event) => {
      let msg: any;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      switch (msg.type) {
        case "room":
          this.handlers.onRoom?.(msg);
          break;
        case "presence":
          this.handlers.onPresence?.(msg.clients);
          break;
        case "move":
          this.handlers.onMove?.(String(msg.move), Number(msg.t) || 0, msg.from);
          break;
        case "start":
          this.handlers.onStart?.(msg);
          break;
        case "stop":
          this.handlers.onStop?.(Number(msg.timeMs) || 0);
          break;
        case "reset":
          this.handlers.onReset?.();
          break;
        case "serial":
          this.handlers.onSerial?.(msg);
          break;
        default:
          break;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.clearTimers();
      this.handlers.onStatus?.("closed");
      if (!this.closedManually) this.scheduleRetry();
    };
    ws.onerror = () => {
      this.handlers.onStatus?.("error");
    };
  }

  private scheduleRetry() {
    if (this.closedManually) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), 2500);
  }

  private clearTimers() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pingTimer = null;
    this.retryTimer = null;
  }

  send(data: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
  }

  close() {
    this.closedManually = true;
    this.clearTimers();
    this.connected = false;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }
}
