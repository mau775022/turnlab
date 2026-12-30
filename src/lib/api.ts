import type { DB, Session, Solve, VideoRecord } from "../../shared/types";
import { localVideoMarker } from "./localVideo";

const LOCAL_KEY = "turnlab.db.v1";

const EMPTY_DB: DB = { sessions: [], solves: [], videos: [] };

export function loadLocalDB(): DB {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return { ...EMPTY_DB };
    const parsed = JSON.parse(raw) as Partial<DB>;
    return {
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      solves: Array.isArray(parsed.solves) ? parsed.solves : [],
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
    };
  } catch {
    return { ...EMPTY_DB };
  }
}

export function saveLocalDB(db: DB) {
  try {
    // Local videos are stored in IndexedDB; persist a stable marker instead of a blob URL
    // (blob URLs die with the page and cannot be restored after a reload).
    const persistable: DB = {
      ...db,
      videos: db.videos.map((v) => (v.id.startsWith("local-") ? { ...v, url: localVideoMarker(v.id) } : v)),
    };
    localStorage.setItem(LOCAL_KEY, JSON.stringify(persistable));
  } catch {
    /* storage may be full or blocked */
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = "";
    try {
      detail = JSON.stringify(await res.json());
    } catch {
      detail = await res.text().catch(() => "");
    }
    throw new Error(`${res.status} ${res.statusText} ${detail}`.trim());
  }
  return (await res.json()) as T;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export interface SystemInfo {
  ok: boolean;
  version: string;
  https: boolean;
  serialAvailable: boolean;
  dataDir: string;
  rooms: number;
  uptime: number;
}

export const api = {
  getDb: () => request<DB>("/api/db"),
  system: () => request<SystemInfo>("/api/system"),
  createSession: (input: Partial<Session>) => request<Session>("/api/sessions", json("POST", input)),
  updateSession: (id: string, patch: Partial<Session>) =>
    request<Session>(`/api/sessions/${id}`, json("PATCH", patch)),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, json("DELETE")),
  createSolve: (solve: Solve) => request<Solve>("/api/solves", json("POST", solve)),
  updateSolve: (id: string, patch: Partial<Solve>) =>
    request<Solve>(`/api/solves/${id}`, json("PATCH", patch)),
  deleteSolve: (id: string) => request<{ ok: boolean }>(`/api/solves/${id}`, json("DELETE")),
  updateVideo: (id: string, patch: Partial<VideoRecord>) =>
    request<VideoRecord>(`/api/videos/${id}`, json("PATCH", patch)),
  deleteVideo: (id: string) => request<{ ok: boolean }>(`/api/videos/${id}`, json("DELETE")),
  exportDb: () => request<DB>("/api/export"),
  importDb: (data: Partial<DB>) => request<DB>("/api/import", json("POST", data)),
  serialPorts: () =>
    request<{ ok: boolean; ports: { path: string; manufacturer?: string; vendorId?: string; productId?: string }[]; error?: string; hint?: string }>(
      "/api/serial/ports",
    ),
  serialOpen: (body: { path: string; baud: number; room: string }) =>
    request<{ ok: boolean; error?: string }>("/api/serial/open", json("POST", body)),
  serialClose: () => request<{ ok: boolean }>("/api/serial/close", json("POST")),
  serialStatus: () => request<{ ok: boolean; open: boolean; path?: string; baud?: number; room?: string }>("/api/serial/status"),
};

/** Uploads a video with progress reporting. Works on LAN and localhost. */
export function uploadVideo(
  file: File,
  meta: { event: string; duration: number },
  onProgress?: (fraction: number) => void,
): Promise<VideoRecord> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/videos");
    xhr.setRequestHeader("Content-Type", file.type || "video/mp4");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.setRequestHeader("x-event", meta.event);
    xhr.setRequestHeader("x-duration", String(meta.duration || 0));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as VideoRecord);
        } catch (err) {
          reject(err);
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status}): ${xhr.responseText.slice(0, 200)}`));
      }
    };
    xhr.onerror = () => reject(new Error("No se pudo subir el video. ¿Está corriendo el servidor?"));
    xhr.onabort = () => reject(new Error("Subida cancelada"));
    xhr.send(file);
  });
}

export function getRoomCode(length = 5): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
