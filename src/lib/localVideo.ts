import type { EventId, VideoRecord } from "../../shared/types";
import { uid } from "./format";

/**
 * Local video storage (IndexedDB) used when the TurnLab backend is not reachable — e.g. the
 * static Vercel deployment or offline mode. Videos stay on this device and remain fully
 * usable in Video Lab across reloads, so uploading no longer depends on the local server.
 */
const DB_NAME = "turnlab-videos";
const DB_VERSION = 1;
const STORE = "blobs";
const MARKER = "local-video:";

export function isLocalVideoId(id: string): boolean {
  return id.startsWith("local-");
}

/** Placeholder URL persisted in the metadata; resolved to a blob URL when hydrated. */
export function localVideoMarker(id: string): string {
  return `${MARKER}${id}`;
}

export function isLocalVideoMarker(url: string | null | undefined): boolean {
  return typeof url === "string" && url.startsWith(MARKER);
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function waitRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB error"));
  });
}

export async function storeLocalVideoBlob(id: string, blob: Blob): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, id);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("No se pudo guardar el video"));
      tx.onabort = () => reject(tx.error || new Error("No se pudo guardar el video"));
    });
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

async function loadBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE, "readonly");
    const result = await waitRequest<Blob | undefined>(tx.objectStore(STORE).get(id));
    return result instanceof Blob ? result : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

const objectUrls = new Map<string, string>();

function objectUrlFor(id: string, blob: Blob): string {
  const existing = objectUrls.get(id);
  if (existing) return existing;
  const url = URL.createObjectURL(blob);
  objectUrls.set(id, url);
  return url;
}

/** Saves a video into IndexedDB and returns its local record (with a playable blob URL). */
export async function saveLocalVideo(
  file: File,
  meta: { event: EventId; duration: number },
  onProgress?: (fraction: number) => void,
): Promise<VideoRecord> {
  const id = `local-${uid()}`;
  onProgress?.(0.05);
  const stored = await storeLocalVideoBlob(id, file);
  if (!stored) {
    throw new Error("El navegador no permite guardar videos en este dispositivo (almacenamiento lleno o bloqueado).");
  }
  onProgress?.(1);
  return {
    id,
    name: (file.name || "Solve video").slice(0, 160),
    mime: file.type || "video/mp4",
    size: file.size,
    event: meta.event,
    duration: meta.duration || 0,
    createdAt: Date.now(),
    url: objectUrlFor(id, file),
  };
}

/**
 * Replaces placeholders (or stale blob URLs from a previous page load) with playable blob
 * URLs from IndexedDB. Local videos whose blob is missing are dropped from the list so the
 * library never shows a broken player.
 */
export async function hydrateLocalVideos(videos: VideoRecord[]): Promise<VideoRecord[]> {
  const out: VideoRecord[] = [];
  for (const video of videos) {
    if (!isLocalVideoId(video.id)) {
      out.push(video);
      continue;
    }
    if (objectUrls.has(video.id)) {
      out.push({ ...video, url: objectUrls.get(video.id) as string });
      continue;
    }
    const blob = await loadBlob(video.id);
    if (blob) out.push({ ...video, url: objectUrlFor(video.id, blob) });
  }
  return out;
}

export async function removeLocalVideoBlob(id: string): Promise<void> {
  const url = objectUrls.get(id);
  if (url) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
    objectUrls.delete(id);
  }
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  } finally {
    db.close();
  }
}
