import { describe, expect, it } from "vitest";
import {
  bluetoothErrorMessage,
  normalizeBatteryLevel,
  normalizeSmartMove,
  preloadSmartCube,
  readAlgLeafMove,
} from "../src/lib/smartcube";

describe("smart cube move normalisation", () => {
  it("accepts standard, wide, slice and rotation moves", () => {
    expect(normalizeSmartMove("R")).toBe("R");
    expect(normalizeSmartMove("R'")).toBe("R'");
    expect(normalizeSmartMove("R2")).toBe("R2");
    expect(normalizeSmartMove(" Rw' ")).toBe("Rw'");
    expect(normalizeSmartMove("2R2")).toBe("2R2");
    expect(normalizeSmartMove("x")).toBe("x");
    expect(normalizeSmartMove("M")).toBe("M");
    expect(normalizeSmartMove("u")).toBe("u");
  });

  it("normalises typographic apostrophes and redundant R2'", () => {
    expect(normalizeSmartMove("U’")).toBe("U'");
    expect(normalizeSmartMove("F2'")).toBe("F2");
  });

  it("rejects empty and unknown values", () => {
    expect(normalizeSmartMove(null)).toBeNull();
    expect(normalizeSmartMove(undefined)).toBeNull();
    expect(normalizeSmartMove("")).toBeNull();
    expect(normalizeSmartMove("   ")).toBeNull();
    expect(normalizeSmartMove("hello")).toBeNull();
    expect(normalizeSmartMove("R3")).toBeNull();
    expect(normalizeSmartMove({ toString: () => "R" })).toBe("R");
  });

  it("reads the move from cubing.js algLeaf events", () => {
    expect(readAlgLeafMove({ latestAlgLeaf: "R'" })).toBe("R'");
    expect(readAlgLeafMove({ latestAlgLeaf: { toString: () => "U2" } })).toBe("U2");
    expect(readAlgLeafMove({ latestAlgLeaf: null })).toBeNull();
    expect(readAlgLeafMove(null)).toBeNull();
    expect(readAlgLeafMove({ latestAlgLeaf: "nope" })).toBeNull();
  });
});

describe("smart cube battery normalisation", () => {
  it("keeps 0..1 fractions", () => {
    expect(normalizeBatteryLevel(1)).toBe(1);
    expect(normalizeBatteryLevel(0.85)).toBe(0.85);
    expect(normalizeBatteryLevel(0)).toBe(0);
  });

  it("converts raw percentage bytes such as GAN/QiYi", () => {
    expect(normalizeBatteryLevel(85)).toBe(0.85);
    expect(normalizeBatteryLevel(100)).toBe(1);
    expect(normalizeBatteryLevel(255)).toBe(1);
    expect(normalizeBatteryLevel(1.5)).toBe(0.015);
  });

  it("rejects invalid readings", () => {
    expect(normalizeBatteryLevel(Number.NaN)).toBeNull();
    expect(normalizeBatteryLevel(-3)).toBeNull();
    expect(normalizeBatteryLevel("abc")).toBeNull();
    expect(normalizeBatteryLevel(null)).toBeNull();
    expect(normalizeBatteryLevel(undefined)).toBeNull();
  });
});

describe("bluetooth error messages", () => {
  it("explains gesture/permission failures", () => {
    const err = new DOMException("Must be handling a user gesture to show a permission request.", "SecurityError");
    expect(bluetoothErrorMessage(err)).toMatch(/permiso de Bluetooth/i);
    expect(bluetoothErrorMessage({ name: "SecurityError", message: "blocked" })).toMatch(/permiso de Bluetooth/i);
  });

  it("explains dismissed chooser, unknown device and connection failures", () => {
    expect(bluetoothErrorMessage(new DOMException("User cancelled the requestDevice() chooser.", "NotFoundError"))).toMatch(/No se seleccionó/i);
    expect(bluetoothErrorMessage(new Error("Unknown Bluetooth devive."))).toMatch(/no usa un protocolo de cubo compatible/i);
    expect(bluetoothErrorMessage(new DOMException("Connection failed", "NetworkError"))).toMatch(/No se pudo establecer/i);
    expect(bluetoothErrorMessage(new Error("Bluetooth adapter not available."))).toMatch(/apagado o no disponible/i);
  });

  it("falls back to the raw message or a generic one", () => {
    expect(bluetoothErrorMessage(new Error("Algo raro"))).toBe("Algo raro");
    expect(bluetoothErrorMessage({})).toBe("No se pudo conectar el cubo.");
    expect(bluetoothErrorMessage(null)).toBe("No se pudo conectar el cubo.");
  });
});

describe("preloadSmartCube", () => {
  it("never rejects when the chunk cannot be loaded in this environment", async () => {
    await expect(preloadSmartCube()).resolves.toBeUndefined();
  });
});
