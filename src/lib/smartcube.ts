/**
 * Smart cube connection layer built on cubing.js Bluetooth support.
 * Supports GAN (Gen1–4, i Carry, Mini), MoYu, QiYi, GoCube / Rubik's Connected,
 * Giiker and other cubes understood by `cubing/bluetooth`.
 */

export interface SmartCubeConnection {
  name: string;
  disconnect(): void;
}

export function bluetoothSupported(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

const MOVE_RE = /^(?:\d+)?[URFDLBMESxyzurfdlb]w?(?:2'?|'|’)?$/;

export async function connectSmartCube(
  onMove: (move: string) => void,
  onDisconnect: () => void,
  onBattery?: (level: number) => void,
): Promise<SmartCubeConnection> {
  if (!bluetoothSupported()) {
    throw new Error(
      "Web Bluetooth no está disponible aquí. Usa Chrome/Edge en Android o escritorio y abre la app en HTTPS o localhost.",
    );
  }
  const { connectSmartPuzzle } = await import("cubing/bluetooth");
  const puzzle: any = await connectSmartPuzzle();

  let disconnected = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let batteryTimer: ReturnType<typeof setInterval> | null = null;

  const handleMove = (event: any) => {
    const leaf = event?.latestAlgLeaf;
    if (!leaf) return;
    let move = "";
    try {
      move = String(leaf.toString()).trim().replace(/’/g, "'");
    } catch {
      return;
    }
    if (!move || !MOVE_RE.test(move)) return;
    onMove(move);
  };

  puzzle.addAlgLeafListener(handleMove);

  // Battery reporting is only available on some cubes (GAN, MoYu…).
  const readBattery = async () => {
    try {
      if (typeof puzzle.getBattery === "function") {
        const level = await puzzle.getBattery();
        if (typeof level === "number" && Number.isFinite(level)) onBattery?.(level);
      }
    } catch {
      /* battery is optional */
    }
  };
  readBattery();
  batteryTimer = setInterval(readBattery, 60000);

  const finish = () => {
    if (disconnected) return;
    disconnected = true;
    if (pollTimer) clearInterval(pollTimer);
    if (batteryTimer) clearInterval(batteryTimer);
    onDisconnect();
  };

  // cubing.js doesn't emit a public disconnect event, so watch the GATT link.
  try {
    const server = puzzle.server;
    const device = server?.device;
    if (device) {
      device.addEventListener("gattserverdisconnected", finish);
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

  let name = "Smart cube";
  try {
    name = puzzle.name?.() || name;
  } catch {
    /* ignore */
  }

  return {
    name,
    disconnect() {
      if (batteryTimer) clearInterval(batteryTimer);
      if (pollTimer) clearInterval(pollTimer);
      disconnected = true;
      try {
        puzzle.disconnect?.();
      } catch {
        /* ignore */
      }
    },
  };
}
