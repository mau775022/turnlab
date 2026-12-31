import { describe, expect, it } from "vitest";
import {
  clipBounds,
  exportExtension,
  exportFileName,
  formatClipClock,
  overlayLines,
  pickRecorderMime,
} from "../src/lib/videoExport";

describe("video clip bounds", () => {
  it("uses the marks when trimming and the whole video otherwise", () => {
    expect(clipBounds(100, 12, 45, true)).toEqual({ start: 12, end: 45, duration: 100 });
    expect(clipBounds(100, 12, 45, false)).toEqual({ start: 0, end: 100, duration: 100 });
  });

  it("falls back to the video edges when a mark is missing or out of range", () => {
    expect(clipBounds(60, -1, -1, true)).toEqual({ start: 0, end: 60, duration: 60 });
    expect(clipBounds(60, 70, 80, true)).toBeNull();
    expect(clipBounds(60, 10, 5, true)).toEqual({ start: 10, end: 60, duration: 60 });
    expect(clipBounds(60, 10, 999, true)).toEqual({ start: 10, end: 60, duration: 60 });
    expect(clipBounds(60, Number.NaN, Number.NaN, true)).toEqual({ start: 0, end: 60, duration: 60 });
  });

  it("rejects empty, invalid or too short clips", () => {
    expect(clipBounds(0, 0, 0, true)).toBeNull();
    expect(clipBounds(Number.NaN, 0, 0, true)).toBeNull();
    expect(clipBounds(-5, 0, 0, true)).toBeNull();
    expect(clipBounds(60, 10, 10.01, true)).toBeNull();
    expect(clipBounds(60, 10, 10.2, true)).toEqual({ start: 10, end: 10.2, duration: 60 });
  });
});

describe("video export formats and names", () => {
  it("prefers MP4 and falls back to WebM when unsupported", () => {
    expect(pickRecorderMime((m) => m === "video/webm;codecs=vp9,opus")).toBe("video/webm;codecs=vp9,opus");
    expect(pickRecorderMime((m) => m.startsWith("video/mp4"))).toBe("video/mp4;codecs=avc1.42E01E,mp4a.40.2");
    expect(pickRecorderMime(() => false)).toBeNull();
    expect(
      pickRecorderMime((m) => {
        if (m === "video/webm") throw new Error("bad probe");
        return m === "video/webm;codecs=vp8";
      }),
    ).toBe("video/webm;codecs=vp8");
  });

  it("derives the file extension from the recorded mime", () => {
    expect(exportExtension("video/mp4;codecs=avc1")).toBe("mp4");
    expect(exportExtension("video/webm;codecs=vp9")).toBe("webm");
    expect(exportExtension("video/webm")).toBe("webm");
  });

  it("builds safe download names with a timestamp", () => {
    const date = new Date(2026, 11, 31, 18, 5, 9);
    expect(exportFileName("Mi solve (final).mp4", "webm", date)).toBe("Mi-solve-(final)-clip-20261231-180509.webm");
    expect(exportFileName("  ", "mp4", date)).toBe("video-clip-20261231-180509.mp4");
    expect(exportFileName('a/b\\c:d*e?f"g<h>i|j.mov', "mp4", date)).toBe("a-b-c-d-e-f-g-h-i-j-clip-20261231-180509.mp4");
  });
});

describe("video export overlay", () => {
  it("formats the clock with centiseconds", () => {
    expect(formatClipClock(0)).toBe("0:00.00");
    expect(formatClipClock(9.876)).toBe("0:09.87");
    expect(formatClipClock(62.345)).toBe("1:02.34");
    expect(formatClipClock(3600)).toBe("60:00.00");
    expect(formatClipClock(-4)).toBe("0:00.00");
    expect(formatClipClock(Number.NaN)).toBe("0:00.00");
  });

  it("prints elapsed/total time, event and the last moves", () => {
    expect(overlayLines({ elapsed: 1, total: 10 })).toEqual({ title: "0:01.00 / 0:10.00", moves: "Sin giros detectados" });
    const moves = Array.from({ length: 20 }, (_, i) => `R${i}`);
    const lines = overlayLines({ elapsed: 5.5, total: 12.25, moves, eventLabel: "3x3" });
    expect(lines.title).toBe("3x3 · 0:05.50 / 0:12.25");
    expect(lines.moves).toBe("R6 R7 R8 R9 R10 R11 R12 R13 R14 R15 R16 R17 R18 R19  (20 movs)");
  });

  it("appends turns, pauses, rotations and TPS when stats are provided", () => {
    const lines = overlayLines({
      elapsed: 2,
      total: 8,
      moves: ["R", "U", "x", "F2"],
      eventLabel: "3x3",
      stats: { htm: 3, pauses: 1, rotations: 1, tps: 1.5 },
    });
    expect(lines.moves).toBe("R U x F2  (4 movs) · 3 giros · 1 pausas · 1 rotaciones · 1.50 TPS");
  });
});
