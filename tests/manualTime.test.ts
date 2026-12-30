import { describe, expect, it } from "vitest";
import { formatMs, parseManualTimeInput } from "../src/lib/format";
import { HOLD_DEFAULT_MS, clampHoldMs } from "../src/hooks/useSettings";

describe("parseManualTimeInput", () => {
  it("parses decimal seconds, minutes and hours", () => {
    expect(parseManualTimeInput("12.34")).toEqual({ timeMs: 12340, penalty: "OK" });
    expect(parseManualTimeInput("1:02.50")).toEqual({ timeMs: 62500, penalty: "OK" });
    expect(parseManualTimeInput("1:02:03.45")).toEqual({ timeMs: 3723450, penalty: "OK" });
    expect(parseManualTimeInput("12,34")).toEqual({ timeMs: 12340, penalty: "OK" });
    expect(parseManualTimeInput(" 9.5 ")).toEqual({ timeMs: 9500, penalty: "OK" });
  });

  it("accepts csTimer-style digit-only entry (last two digits are centiseconds)", () => {
    expect(parseManualTimeInput("1")).toEqual({ timeMs: 10, penalty: "OK" });
    expect(parseManualTimeInput("12")).toEqual({ timeMs: 120, penalty: "OK" });
    expect(parseManualTimeInput("123")).toEqual({ timeMs: 1230, penalty: "OK" });
    expect(parseManualTimeInput("1234")).toEqual({ timeMs: 12340, penalty: "OK" });
    expect(parseManualTimeInput("12345")).toEqual({ timeMs: 123450, penalty: "OK" });
    expect(parseManualTimeInput("10203")).toEqual({ timeMs: 102030, penalty: "OK" });
  });

  it("reads +2 and DNF markers from the text", () => {
    expect(parseManualTimeInput("12.34+")).toEqual({ timeMs: 12340, penalty: "+2" });
    expect(parseManualTimeInput("1234+")).toEqual({ timeMs: 12340, penalty: "+2" });
    expect(parseManualTimeInput("DNF 12.34")).toEqual({ timeMs: 12340, penalty: "DNF" });
    expect(parseManualTimeInput("12.34 dnf")).toEqual({ timeMs: 12340, penalty: "DNF" });
    expect(parseManualTimeInput("dnf 1:02.50+")).toEqual({ timeMs: 62500, penalty: "DNF" });
  });

  it("rejects empty, malformed, zero and out-of-range times", () => {
    for (const bad of ["", "   ", "abc", "0", "0.00", "0:00", "dnf", "+", "-12.34", "1:2:3:4", "25:00:00", "12.34.56", "1e3", "1234x", "12:ab"]) {
      expect(parseManualTimeInput(bad), bad).toBeNull();
    }
  });

  it("accepts the boundaries just above zero and up to 24 hours", () => {
    expect(parseManualTimeInput("0:00.01")).toEqual({ timeMs: 10, penalty: "OK" });
    expect(parseManualTimeInput("23:59:59")).toEqual({ timeMs: 86399000, penalty: "OK" });
    expect(formatMs(123450)).toBe("2:03.45");
  });
});

describe("clampHoldMs", () => {
  it("keeps the hold sensitivity inside the supported range", () => {
    expect(clampHoldMs(50)).toBe(100);
    expect(clampHoldMs(100)).toBe(100);
    expect(clampHoldMs(350)).toBe(350);
    expect(clampHoldMs(1000)).toBe(1000);
    expect(clampHoldMs(2500)).toBe(1000);
    expect(clampHoldMs(333.6)).toBe(334);
    expect(clampHoldMs("250")).toBe(250);
    expect(clampHoldMs(Number.NaN)).toBe(HOLD_DEFAULT_MS);
    expect(clampHoldMs(undefined)).toBe(HOLD_DEFAULT_MS);
  });
});
