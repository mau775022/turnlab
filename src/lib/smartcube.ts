/**
 * Smart cube connection layer built on cubing.js Bluetooth support.
 * Supports GAN (Gen1–4, i Carry, Mini), MoYu, QiYi, GoCube / Rubik's Connected,
 * Giiker and other cubes understood by `cubing/bluetooth`.
 *
 * Web Bluetooth only lets `requestDevice()` run while the page has a live user gesture.
 * `cubing/bluetooth` is a large lazy chunk (it bundles the 3D libraries), so the first
 * click used to wait for the download and the browser then rejected the chooser. The
 * module is preloaded as soon as the app starts (`preloadSmartCube`) and every helper
 * below is pure so the behaviour can be unit-tested without hardware.
 */

export interface SmartCubeConnection {
  name: string;
  disconnect(): void;
}

export interface SmartCubeConnectOptions {
  /** Show every nearby BLE device instead of only the known cube name prefixes. */
  acceptAllDevices?: boolean;
}

type CubingBluetooth = typeof import("cubing/bluetooth");

let modulePromise: Promise<CubingBluetooth> | null = null;

function loadCubingBluetooth(): Promise<CubingBluetooth> {
  if (!modulePromise) {
    modulePromise = import("cubing/bluetooth").catch((err) => {
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}

/** Starts downloading the cubing.js Bluetooth chunk ahead of the first click. */
export function preloadSmartCube(): Promise<void> {
  return loadCubingBluetooth().then(
    () => undefined,
    () => undefined,
  );
}

export function bluetoothSupported(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

/** Accepts standard face moves, wide/slice turns and rotations; rejects everything else. */
const MOVE_RE = /^(?:\d+)?[URFDLBMESxyzurfdlb]w?(?:2'?|'|’)?$/;

/**
 * Normalises a move emitted by a smart cube (`R`, `R'`, `R2`, `Rw'`, `x`…) or returns null
 * when the value is not a valid turn. Handles the typographic apostrophe some cubes use.
 */
export function normalizeSmartMove(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let text: string;
  try {
    text = String(raw).trim().replace(/’/g, "'");
  } catch {
    return null;
  }
  if (!text) return null;
  text = text.replace(/2'/g, "2");
  if (!MOVE_RE.test(text)) return null;
  return text;
}

/** Extracts and normalises the move carried by a cubing.js `algLeaf` event. */
export function readAlgLeafMove(event: unknown): string | null {
  const leaf = (event as { latestAlgLeaf?: unknown } | null | undefined)?.latestAlgLeaf;
  if (leaf === null || leaf === undefined) return null;
  // `Move` instances stringify to "R", "R'", "R2"…
  return normalizeSmartMove(leaf);
}

/**
 * Smart cubes report battery either as a 0..1 fraction or as a 0..100 percentage (GAN and
 * QiYi send the raw percentage byte). Normalises both to 0..1 and rejects garbage.
 */
export function normalizeBatteryLevel(level: unknown): number | null {
  if (level === null || level === undefined || typeof level === "boolean" || level === "") return null;
  const value = typeof level === "number" ? level : Number(level);
  if (!Number.isFinite(value) || value < 0) return null;
  const fraction = value > 1 ? value / 100 : value;
  return Math.round(Math.min(1, fraction) * 1000) / 1000;
}

/** Human-friendly explanation for the most common Web Bluetooth failures. */
export function bluetoothErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err
          ? String((err as { message: unknown }).message ?? "")
          : "";
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  const msg = raw.trim();
  const lower = msg.toLowerCase();
  if (name === "SecurityError" || /user gesture|permission policy|not allowed/i.test(lower)) {
    return "El navegador bloqueó el permiso de Bluetooth. Vuelve a pulsar «Conectar cubo por Bluetooth» y elige tu cubo en la ventana del sistema.";
  }
  if (name === "NotFoundError" || /user cancel|chooser|cancelled|canceled/i.test(lower)) {
    return "No se seleccionó ningún cubo en la ventana de Bluetooth.";
  }
  if (/unknown bluetooth devive|did not have a gatt/i.test(lower)) {
    return "El dispositivo elegido no usa un protocolo de cubo compatible. Prueba con «Buscar otros dispositivos» y un cubo GAN, MoYu/QiYi, GoCube o Giiker.";
  }
  if (name === "NetworkError" || /gatt|network|connection|connect/i.test(lower)) {
    return "No se pudo establecer la conexión con el cubo. Acércalo al dispositivo, actívalo girando una cara y vuelve a intentarlo.";
  }
  if (/adapter|bluetooth.*(off|unavailable|disabled)|not available/i.test(lower)) {
    return "El Bluetooth de este dispositivo está apagado o no disponible.";
  }
  return msg || "No se pudo conectar el cubo.";
}

function safeName(puzzle: any): string {
  try {
    return puzzle.name?.() || "Smart cube";
  } catch {
    return "Smart cube";
  }
}

/**
 * Opens the browser Bluetooth chooser and connects to a smart cube. Must be called from a
 * user gesture (click/tap): the chooser is requested right after the preloaded module
 * resolves, without any other await in between.
 */
export async function connectSmartCube(
  onMove: (move: string) => void,
  onDisconnect: () => void,
  onBattery?: (level: number) => void,
  options: SmartCubeConnectOptions = {},
): Promise<SmartCubeConnection> {
  if (!bluetoothSupported()) {
    throw new Error(
      "Web Bluetooth no está disponible aquí. Usa Chrome/Edge en Android o escritorio y abre la app en HTTPS o localhost.",
    );
  }
  const { connectSmartPuzzle } = await loadCubingBluetooth();
  // cubing.js falls back to showing all devices by itself after repeated failures; the
  // extra flag lets the UI offer that option explicitly on the first attempt.
  const puzzle: any = await connectSmartPuzzle(options.acceptAllDevices ? { acceptAllDevices: true } : undefined);

  let disconnected = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let batteryTimer: ReturnType<typeof setInterval> | null = null;
  let device: any = null;
  let gattListener: (() => void) | null = null;

  const handleMove = (event: unknown) => {
    const move = readAlgLeafMove(event);
    if (move) onMove(move);
  };
  puzzle.addAlgLeafListener?.(handleMove);

  // Battery reporting is only available on some cubes (GAN, QiYi).
  const readBattery = async () => {
    try {
      if (typeof puzzle.getBattery === "function") {
        const level = normalizeBatteryLevel(await puzzle.getBattery());
        if (level !== null) onBattery?.(level);
      }
    } catch {
      /* battery is optional */
    }
  };
  void readBattery();
  batteryTimer = setInterval(() => void readBattery(), 60000);

  const finish = () => {
    if (disconnected) return;
    disconnected = true;
    if (pollTimer) clearInterval(pollTimer);
    if (batteryTimer) clearInterval(batteryTimer);
    pollTimer = null;
    batteryTimer = null;
    try {
      if (device && gattListener) device.removeEventListener("gattserverdisconnected", gattListener);
    } catch {
      /* ignore */
    }
    onDisconnect();
  };

  // Disconnect detection: cubes that dispatch a "disconnect" event (GoCube, QiYi, HEYKUBE)
  // report it directly; for the rest, watch the GATT link and poll as a last resort.
  try {
    puzzle.addEventListener?.("disconnect", finish);
  } catch {
    /* ignore */
  }
  try {
    const server = puzzle.server;
    device = server?.device || null;
    if (device) {
      gattListener = finish;
      device.addEventListener("gattserverdisconnected", gattListener);
      pollTimer = setInterval(() => {
        try {
          if (device.gatt && !device.gatt.connected) finish();
        } catch {
          finish();
        }
      }, 1500);
    }
  } catch {
    /* ignore */
  }

  return {
    name: safeName(puzzle),
    disconnect() {
      disconnected = true;
      if (batteryTimer) clearInterval(batteryTimer);
      if (pollTimer) clearInterval(pollTimer);
      batteryTimer = null;
      pollTimer = null;
      try {
        if (device && gattListener) device.removeEventListener("gattserverdisconnected", gattListener);
      } catch {
        /* ignore */
      }
      try {
        puzzle.disconnect?.();
      } catch {
        /* ignore */
      }
    },
  };
}
