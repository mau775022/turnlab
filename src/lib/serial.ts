/** Web Serial helpers + serial line parsing shared by the UI and the USB panel. */

export function serialSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export interface SerialConnection {
  close(): Promise<void>;
  write(text: string): Promise<void>;
  port: any;
}

/**
 * Reads newline-delimited move tokens from a USB serial device.
 * Protocol: one move per line (`R`, `U'`, `Rw2`), optionally followed or preceded by
 * a millisecond timestamp (`R,1234` or `1234 R`). `#` starts a comment.
 */
export async function connectWebSerial(
  baudRate: number,
  onLine: (line: string) => void,
  onClose?: (reason?: string) => void,
): Promise<SerialConnection> {
  const serial = (navigator as any).serial;
  if (!serial) throw new Error("Web Serial no está disponible en este navegador (usa Chrome o Edge en escritorio).");
  const port = await serial.requestPort();
  await port.open({ baudRate });
  let closed = false;
  let reader: ReadableStreamDefaultReader<string> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

  try {
    writer = port.writable?.getWriter() ?? null;
  } catch {
    writer = null;
  }

  const decoder = new TextDecoderStream();
  port.readable.pipeTo(decoder.writable).catch(() => {
    /* device unplugged */
  });
  reader = decoder.readable.getReader();
  let buffer = "";
  (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader!.read();
        if (done) break;
        buffer += value;
        let idx = buffer.indexOf("\n");
        while (idx >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, "");
          buffer = buffer.slice(idx + 1);
          if (line.trim()) onLine(line);
          idx = buffer.indexOf("\n");
        }
        if (buffer.length > 2000) buffer = buffer.slice(-500);
      }
    } catch (err) {
      if (!closed) onClose?.(String(err));
    } finally {
      if (!closed) {
        closed = true;
        try {
          reader?.releaseLock();
        } catch {
          /* ignore */
        }
        onClose?.();
      }
    }
  })();

  const conn: SerialConnection = {
    port,
    async write(text: string) {
      if (!writer) throw new Error("El puerto no es escribible");
      await writer.write(new TextEncoder().encode(text));
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await reader?.cancel();
      } catch {
        /* ignore */
      }
      try {
        reader?.releaseLock();
      } catch {
        /* ignore */
      }
      try {
        writer?.releaseLock();
      } catch {
        /* ignore */
      }
      try {
        await port.close();
      } catch {
        /* ignore */
      }
      onClose?.("closed");
    },
  };
  return conn;
}

export interface ParsedSerial {
  move: string;
  t?: number;
}

export function parseSerialLine(line: string): ParsedSerial | null {
  const clean = line.replace(/#.*$/, "").trim();
  if (!clean) return null;
  const parts = clean.split(/[\s,;]+/).filter(Boolean);
  let t: number | undefined;
  let move: string | undefined;
  for (const part of parts) {
    if (/^-?\d+$/.test(part) && t === undefined) t = Number(part);
    else if (/^(?:\d+)?[URFDLBMESxyzurfdlb]w?(?:['2]|2'?)?$/.test(part)) move = part;
  }
  if (!move) return null;
  return { move, t };
}
