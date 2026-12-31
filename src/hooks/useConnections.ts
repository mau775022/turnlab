import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { connectWebSerial, parseSerialLine, serialSupported, type SerialConnection } from "../lib/serial";
import {
  bluetoothErrorMessage,
  bluetoothSupported,
  connectSmartCube,
  preloadSmartCube,
  type SmartCubeConnection,
} from "../lib/smartcube";

export type ConnStatus = "disconnected" | "connecting" | "connected";

export interface BluetoothState {
  status: ConnStatus;
  name?: string;
  battery?: number | null;
}

export interface WebSerialState {
  status: ConnStatus;
  baud?: number;
  detail?: string;
}

export interface ServerSerialState {
  open: boolean;
  path?: string;
  baud?: number;
  room?: string;
}

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  vendorId?: string;
  productId?: string;
  serialNumber?: string;
  pnpId?: string;
  friendlyName?: string;
}

export interface LastSignal {
  move: string;
  at: number;
  source: "Bluetooth" | "USB";
}

type ToastFn = (kind: "success" | "error" | "info", title: string, message?: string) => void;

interface Options {
  onMove: (move: string, source: "smartcube" | "serial") => void;
  onToast: ToastFn;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function isUserCancel(err: unknown): boolean {
  const msg = errorText(err);
  return /cancel|denied|chosen|no device/i.test(msg) || (err as { name?: string })?.name === "NotFoundError";
}

/**
 * Owns every physical connection (Web Bluetooth, Web Serial and the server-side serial
 * bridge). Lives at App level so navigating between pages never drops a device.
 */
export function useConnections(options: Options) {
  const handlersRef = useRef(options);
  handlersRef.current = options;

  /* ---------------- Bluetooth smart cube ---------------- */
  const [bluetooth, setBluetooth] = useState<BluetoothState>({ status: "disconnected" });
  const btRef = useRef<SmartCubeConnection | null>(null);
  const btSupported = bluetoothSupported();

  const [lastSignal, setLastSignal] = useState<LastSignal | null>(null);
  const signal = useCallback((move: string, source: "smartcube" | "serial") => {
    setLastSignal({ move, at: Date.now(), source: source === "smartcube" ? "Bluetooth" : "USB" });
  }, []);

  const btBusyRef = useRef(false);
  const connectBluetooth = useCallback(
    async (opts?: { acceptAllDevices?: boolean }) => {
      if (btRef.current || btBusyRef.current) return;
      if (!btSupported) {
        handlersRef.current.onToast(
          "error",
          "Web Bluetooth no disponible",
          "Usa Chrome o Edge (Android o escritorio) y abre la app en localhost o HTTPS.",
        );
        return;
      }
      btBusyRef.current = true;
      setBluetooth({ status: "connecting" });
      try {
        // `cubing/bluetooth` is preloaded on mount, so the chooser opens inside this click.
        const conn = await connectSmartCube(
          (move) => {
            signal(move, "smartcube");
            handlersRef.current.onMove(move, "smartcube");
          },
          () => {
            if (!btRef.current) return;
            btRef.current = null;
            setBluetooth({ status: "disconnected" });
            handlersRef.current.onToast("info", "Cubo desconectado", "La conexión Bluetooth se ha cerrado.");
          },
          (level) => {
            setBluetooth((b) => (b.status === "connected" ? { ...b, battery: level } : b));
          },
          { acceptAllDevices: Boolean(opts?.acceptAllDevices) },
        );
        btRef.current = conn;
        setBluetooth({ status: "connected", name: conn.name, battery: null });
        handlersRef.current.onToast("success", "Cubo conectado", `${conn.name} listo. Pulsa Start y empieza a resolver.`);
      } catch (err) {
        btRef.current = null;
        setBluetooth({ status: "disconnected" });
        if (!isUserCancel(err)) {
          handlersRef.current.onToast("error", "No se pudo conectar el cubo", bluetoothErrorMessage(err));
        }
      } finally {
        btBusyRef.current = false;
      }
    },
    [btSupported, signal],
  );

  const disconnectBluetooth = useCallback(() => {
    const conn = btRef.current;
    btRef.current = null;
    try {
      conn?.disconnect();
    } catch {
      /* ignore */
    }
    setBluetooth({ status: "disconnected" });
  }, []);

  /* ---------------- Web Serial (this browser) ---------------- */
  const [webSerial, setWebSerial] = useState<WebSerialState>({ status: "disconnected" });
  const wsRef = useRef<SerialConnection | null>(null);
  const wsSupported = serialSupported();

  const connectWebSerialDevice = useCallback(
    async (baud: number) => {
      if (!wsSupported) {
        handlersRef.current.onToast(
          "error",
          "Web Serial no disponible",
          "Este navegador no soporta Web Serial. Usa Chrome o Edge en escritorio, o el puente serie del servidor.",
        );
        return;
      }
      if (wsRef.current) {
        const prev = wsRef.current;
        wsRef.current = null;
        await prev.close().catch(() => {});
      }
      setWebSerial({ status: "connecting", baud });
      try {
        const conn = await connectWebSerial(
          baud,
          (line) => {
            const parsed = parseSerialLine(line);
            if (!parsed) return;
            signal(parsed.move, "serial");
            handlersRef.current.onMove(parsed.move, "serial");
          },
          (reason) => {
            if (wsRef.current !== conn) return;
            wsRef.current = null;
            setWebSerial({ status: "disconnected" });
            if (reason && reason !== "closed") {
              handlersRef.current.onToast("info", "Conexión USB cerrada", reason);
            }
          },
        );
        wsRef.current = conn;
        setWebSerial({ status: "connected", baud });
        handlersRef.current.onToast("success", "Puerto USB conectado", `Leyendo movimientos a ${baud} baudios.`);
      } catch (err) {
        wsRef.current = null;
        setWebSerial({ status: "disconnected" });
        if (!isUserCancel(err)) {
          handlersRef.current.onToast("error", "No se pudo abrir el puerto USB", errorText(err));
        }
      }
    },
    [wsSupported, signal],
  );

  const disconnectWebSerial = useCallback(async () => {
    const conn = wsRef.current;
    wsRef.current = null;
    setWebSerial({ status: "disconnected" });
    if (conn) await conn.close().catch(() => {});
  }, []);

  /* ---------------- Server serial bridge ---------------- */
  const [serverSerial, setServerSerial] = useState<ServerSerialState>({ open: false });
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [portsLoading, setPortsLoading] = useState(false);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [serialBusy, setSerialBusy] = useState(false);

  const refreshSerialStatus = useCallback(async () => {
    try {
      const s = await api.serialStatus();
      setServerSerial(s.open ? { open: true, path: s.path, baud: s.baud, room: s.room } : { open: false });
    } catch {
      /* server offline */
    }
  }, []);

  const refreshPorts = useCallback(async () => {
    setPortsLoading(true);
    setPortsError(null);
    try {
      const res = await api.serialPorts();
      setPorts(res.ports || []);
      if (!res.ok) setPortsError(res.error || "El puente serie no está disponible.");
    } catch {
      setPortsError("No se pudo consultar el servidor (¿está encendido el backend?).");
      setPorts([]);
    } finally {
      setPortsLoading(false);
    }
  }, []);

  const openServerSerial = useCallback(
    async (path: string, baud: number, room: string) => {
      setSerialBusy(true);
      try {
        const res = await api.serialOpen({ path, baud, room });
        if (res.ok) {
          setServerSerial({ open: true, path, baud, room });
          handlersRef.current.onToast("success", "Puente serie abierto", `${path} → sala ${room}. Abre la app en otro dispositivo como espectador.`);
        } else {
          handlersRef.current.onToast("error", "No se pudo abrir el puerto", res.error || "Error desconocido");
        }
      } catch (err) {
        handlersRef.current.onToast("error", "No se pudo abrir el puerto serie", errorText(err));
      } finally {
        setSerialBusy(false);
        refreshSerialStatus();
      }
    },
    [refreshSerialStatus],
  );

  const closeServerSerial = useCallback(async () => {
    setSerialBusy(true);
    try {
      await api.serialClose();
      setServerSerial({ open: false });
      handlersRef.current.onToast("info", "Puente serie cerrado");
    } catch (err) {
      handlersRef.current.onToast("error", "No se pudo cerrar el puerto", errorText(err));
    } finally {
      setSerialBusy(false);
    }
  }, []);

  useEffect(() => {
    refreshSerialStatus();
    // Warm the Bluetooth chunk so the first "connect" click opens the chooser instantly
    // instead of losing the user gesture while the big module downloads.
    if (btSupported) void preloadSmartCube();
    return () => {
      try {
        btRef.current?.disconnect();
      } catch {
        /* ignore */
      }
      btRef.current = null;
      const conn = wsRef.current;
      wsRef.current = null;
      conn?.close().catch(() => {});
    };
  }, [refreshSerialStatus]);

  return {
    bluetooth: {
      ...bluetooth,
      supported: btSupported,
      connect: connectBluetooth,
      disconnect: disconnectBluetooth,
    },
    webSerial: {
      ...webSerial,
      supported: wsSupported,
      connect: connectWebSerialDevice,
      disconnect: disconnectWebSerial,
    },
    serverSerial: {
      ...serverSerial,
      isOpen: serverSerial.open,
      ports,
      portsLoading,
      portsError,
      busy: serialBusy,
      refreshPorts,
      refreshStatus: refreshSerialStatus,
      open: openServerSerial,
      close: closeServerSerial,
    },
    lastSignal,
  };
}

export type ConnectionsApi = ReturnType<typeof useConnections>;
