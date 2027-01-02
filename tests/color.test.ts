import { describe, expect, it } from "vitest";
import {
  COLOR_PROFILE_KEY,
  DOUBTFUL_CONFIDENCE,
  STANDARD_PALETTE_LAB,
  STANDARD_STICKER_RGB,
  analyzeFaces,
  autoCalibrateProfile,
  classifyLab,
  clearColorProfile,
  applyIllumination,
  deltaE,
  estimateIllumination,
  loadColorProfile,
  normalizeLab,
  rgbToLab,
  samplePatch,
  saveColorProfile,
  standardProfile,
  tuneProfileColor,
  type ColorProfile,
  type FrameReadout,
  type Lab,
  type RGB,
} from "../src/lib/color";
import { applyAlgToSolved, FACE_INDEX } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import { liveCameraCalibration, quadPoint, type Quad } from "../src/lib/vision";

const N = 3;
const FACES = liveCameraCalibration();

function makeImage(w: number, h: number, bg: RGB = [18, 18, 20]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data, colorSpace: "srgb" } as unknown as ImageData;
}

function paintSquare(image: ImageData, cx: number, cy: number, radius: number, rgb: RGB) {
  const px = Math.round(cx * image.width);
  const py = Math.round(cy * image.height);
  for (let y = py - radius; y <= py + radius; y++) {
    if (y < 0 || y >= image.height) continue;
    for (let x = px - radius; x <= px + radius; x++) {
      if (x < 0 || x >= image.width) continue;
      const i = (y * image.width + x) * 4;
      image.data[i] = rgb[0];
      image.data[i + 1] = rgb[1];
      image.data[i + 2] = rgb[2];
    }
  }
}

/** Renders a synthetic camera frame: sticker squares on black plastic under a light model. */
function renderFrame(
  image: ImageData,
  faces: { face: string; quad: [number, number][] }[],
  state: string,
  light: { exposure?: number; tint?: RGB; glare?: { x: number; y: number } } = {},
) {
  const cube = applyAlgToSolved(N, tokenizeAlg(state));
  const exposure = light.exposure ?? 1;
  const tint = light.tint ?? [1, 1, 1];
  for (const f of faces) {
    const quad = f.quad as Quad;
    const fi = FACE_INDEX[f.face as keyof typeof FACE_INDEX];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const color = cube.colorAt(fi, r, c);
        const rgb = STANDARD_STICKER_RGB[color];
        const lit: RGB = [
          Math.min(255, rgb[0] * exposure * tint[0]),
          Math.min(255, rgb[1] * exposure * tint[1]),
          Math.min(255, rgb[2] * exposure * tint[2]),
        ];
        const [cx, cy] = quadPoint(quad, (c + 0.5) / N, (r + 0.5) / N);
        paintSquare(image, cx, cy, 6, lit);
        if (light.glare && r === 0 && c === 0) {
          paintSquare(image, light.glare.x, light.glare.y, 5, [255, 255, 255]);
        }
      }
    }
  }
}

function expectReadoutMatches(readout: FrameReadout, state: string) {
  const cube = applyAlgToSolved(N, tokenizeAlg(state));
  for (const face of readout.faces) {
    const expectColors = cube.faceColors(FACE_INDEX[face.face]);
    expect(face.cells.map((c) => c.color)).toEqual(expectColors);
  }
}

describe("CIELAB conversion and palette", () => {
  it("maps reference colours to the expected lightness and keeps them distinct", () => {
    const white = rgbToLab([255, 255, 255]);
    expect(white.L).toBeCloseTo(100, 1);
    expect(Math.abs(white.a)).toBeLessThan(0.5);
    expect(Math.abs(white.b)).toBeLessThan(0.5);
    const black = rgbToLab([0, 0, 0]);
    expect(black.L).toBeLessThan(0.5);
    const red = rgbToLab([196, 30, 58]);
    expect(red.a).toBeGreaterThan(50);
    expect(deltaE(red, rgbToLab([196, 30, 58]))).toBe(0);
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        expect(deltaE(STANDARD_PALETTE_LAB[i], STANDARD_PALETTE_LAB[j])).toBeGreaterThan(20);
      }
    }
  });

  it("classifies standard colours with high confidence", () => {
    STANDARD_STICKER_RGB.forEach((rgb, color) => {
      const match = classifyLab(rgbToLab(rgb), STANDARD_PALETTE_LAB);
      expect(match.color).toBe(color);
      expect(match.confidence).toBeGreaterThanOrEqual(DOUBTFUL_CONFIDENCE);
    });
  });

  it("rejects samples that are far from every sticker colour", () => {
    const skin = rgbToLab([204, 153, 128]);
    const match = classifyLab(skin, STANDARD_PALETTE_LAB);
    expect(match.color).toBe(-1);
    expect(match.confidence).toBe(0);
  });

  it("flags red/orange ambiguity as doubtful", () => {
    // Half-way between red and orange: close to both, so confidence must drop.
    const between: Lab = {
      L: (STANDARD_PALETTE_LAB[1].L + STANDARD_PALETTE_LAB[4].L) / 2,
      a: (STANDARD_PALETTE_LAB[1].a + STANDARD_PALETTE_LAB[4].a) / 2,
      b: (STANDARD_PALETTE_LAB[1].b + STANDARD_PALETTE_LAB[4].b) / 2,
    };
    const match = classifyLab(between, STANDARD_PALETTE_LAB);
    expect(match.color === 1 || match.color === 4).toBe(true);
    expect(match.confidence).toBeLessThan(DOUBTFUL_CONFIDENCE);
  });
});

describe("exposure compensation", () => {
  it("recovers the correct colours under dim, warm lighting", () => {
    const cubes = ["", "R U R' U' F2 L D", "F R' U2 B L' D2 R"];
    for (const state of cubes) {
      for (const light of [
        { exposure: 0.55, tint: [1, 0.95, 0.86] as RGB },
        { exposure: 1.25, tint: [0.92, 0.97, 1.1] as RGB },
        { exposure: 0.75, tint: [1, 1, 1] as RGB },
      ]) {
        const image = makeImage(320, 180);
        renderFrame(image, FACES, state, light);
        const readout = analyzeFaces(image, FACES, N, standardProfile());
        expect(readout.known).toBe(27);
        expect(readout.confidence).toBeGreaterThanOrEqual(0.55);
        expectReadoutMatches(readout, state);
      }
    }
  });

  it("uses the white sticker as anchor when visible and grey-world otherwise", () => {
    // Physically dim + warm light (gains applied in linear RGB).
    const exposure = 0.45;
    const tint: RGB = [1.12, 0.94, 0.76];
    const lit = STANDARD_STICKER_RGB.map((rgb) => {
      const lin = rgb.map((v) => Math.pow(v / 255, 2.2));
      return lin.map((v, i) => Math.min(255, Math.pow(Math.min(1, v * exposure * tint[i]), 1 / 2.2) * 255)) as RGB;
    });
    const withWhite = estimateIllumination(lit);
    expect(withWhite.anchor).toBe("white");
    lit.forEach((rgb, i) => {
      expect(classifyLab(normalizeLab(rgb, withWhite), STANDARD_PALETTE_LAB).color).toBe(i);
      const corrected = applyIllumination(rgb, withWhite);
      expect(deltaE(rgbToLab(corrected), STANDARD_PALETTE_LAB[i])).toBeLessThan(14);
    });
    // No white sticker in frame: the coloured stickers alone still lead to grey-world gains.
    const withoutWhite = estimateIllumination(lit.slice(1));
    expect(withoutWhite.anchor).toBe("grey");
    lit.slice(1).forEach((rgb, i) => {
      expect(classifyLab(normalizeLab(rgb, withoutWhite), STANDARD_PALETTE_LAB).color).toBe(i + 1);
    });
    // No patches at all → neutral gains.
    expect(estimateIllumination([]).gain).toEqual([1, 1, 1]);
  });
});

describe("glare mask", () => {
  it("discards blown-out pixels from the patch mean", () => {
    const image = makeImage(64, 64, [255, 255, 255]);
    // Paint half of the patch with pure green: the mean must be pure green, not washed out.
    for (let y = 26; y <= 38; y++) {
      for (let x = 26; x <= 32; x++) {
        const i = (y * 64 + x) * 4;
        image.data[i] = 0;
        image.data[i + 1] = 160;
        image.data[i + 2] = 0;
      }
    }
    const patch = samplePatch(image, 0.5, 0.5, 6);
    expect(patch.ok).toBe(true);
    expect(patch.glare).toBeGreaterThan(0.3);
    expect(patch.rgb[0]).toBeLessThan(20);
    expect(patch.rgb[1]).toBeGreaterThan(130);
    expect(patch.rgb[2]).toBeLessThan(20);
  });

  it("treats a specular hotspot surrounded by coloured plastic as unreadable, not white", () => {
    // A green sticker with a blown-out white reflection covering the sampled patch.
    const image = makeImage(64, 64, [0, 158, 96]);
    for (let y = 27; y <= 37; y++) {
      for (let x = 27; x <= 37; x++) {
        const i = (y * 64 + x) * 4;
        image.data[i] = 255;
        image.data[i + 1] = 255;
        image.data[i + 2] = 255;
      }
    }
    const patch = samplePatch(image, 0.5, 0.5, 5);
    expect(patch.ok).toBe(false);
    // A whole clipped white area (over-exposed white sticker) stays readable as white.
    const white = makeImage(64, 64, [255, 255, 255]);
    const whitePatch = samplePatch(white, 0.5, 0.5, 5);
    expect(whitePatch.ok).toBe(true);
    expect(rgbToLab(whitePatch.rgb).L).toBeGreaterThan(95);
    // A frame where one sticker is completely blown out: that cell is unknown, not white.
    const frame = makeImage(320, 180);
    const [gx, gy] = quadPoint(FACES[0].quad as Quad, 0.5 / N, 0.5 / N);
    renderFrame(frame, FACES, "", { glare: { x: gx, y: gy } });
    const readout = analyzeFaces(frame, FACES, N, standardProfile());
    const unknown = readout.faces.flatMap((f) => f.cells).filter((c) => c.color < 0);
    expect(unknown.length).toBeGreaterThanOrEqual(1);
    // The remaining cells still read correctly.
    expect(readout.known).toBeGreaterThanOrEqual(25);
  });

  it("handles a white sticker in the frame without treating it as glare", () => {
    const image = makeImage(320, 180);
    renderFrame(image, FACES, "", { exposure: 0.95 });
    const readout = analyzeFaces(image, FACES, N, standardProfile());
    const whiteCells = readout.faces.flatMap((f) => f.cells).filter((c) => c.color === 0);
    expect(whiteCells.length).toBeGreaterThan(0);
  });
});

describe("colour profiles", () => {
  function fakeStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  }

  it("persists and sanitises profiles", () => {
    const storage = fakeStorage();
    expect(loadColorProfile(storage).kind).toBe("standard");
    const tuned = tuneProfileColor(standardProfile(), 1, { L: -4 });
    saveColorProfile(tuned, storage);
    const loaded = loadColorProfile(storage);
    expect(loaded.kind).toBe("custom");
    expect(loaded.palette[1].L).toBeCloseTo(STANDARD_PALETTE_LAB[1].L - 4, 5);
    storage.setItem(COLOR_PROFILE_KEY, "{not json");
    expect(loadColorProfile(storage).kind).toBe("standard");
    storage.setItem(COLOR_PROFILE_KEY, JSON.stringify({ version: 2, kind: "auto", palette: [] }));
    expect(loadColorProfile(storage).kind).toBe("standard");
    clearColorProfile(storage);
    expect(storage.getItem(COLOR_PROFILE_KEY)).toBeNull();
  });

  it("auto-calibrates from the visible centres in one tap", () => {
    const image = makeImage(320, 180);
    // Warm, slightly dark lighting where the standard palette still reads most cells.
    const light = { exposure: 0.8, tint: [1.12, 0.96, 0.78] as RGB };
    renderFrame(image, FACES, "R U R'", light);
    // Simulate a camera whose red and orange response is shifted vs. the standard palette.
    const readout = analyzeFaces(image, FACES, N, standardProfile());
    const shifted: FrameReadout = {
      ...readout,
      faces: readout.faces.map((face) => ({
        ...face,
        labs: face.labs.map((lab) => (lab ? { L: lab.L, a: lab.a * 0.85, b: lab.b * 0.9 } : null)),
      })),
    };
    const result = autoCalibrateProfile([shifted]);
    expect(result).not.toBeNull();
    expect(result!.seen).toEqual([0, 2, 1].sort((a, b) => a - b));
    const profile = result!.profile;
    expect(profile.kind).toBe("auto");
    expect(profile.palette.length).toBe(6);
    // Unseen colours inherit the offset instead of being reset to zero.
    expect(profile.palette[3].L).toBeGreaterThan(0);
    expect(profile.palette[3].L).toBeLessThan(110);
  });

  it("returns null when no centre could be read", () => {
    const empty: FrameReadout = {
      faces: [],
      known: 0,
      total: 0,
      confidence: 0,
      diversity: 0,
      glare: 0,
      illumination: estimateIllumination([]),
    };
    expect(autoCalibrateProfile([empty])).toBeNull();
  });

  it("tuning a colour changes only that entry and marks the profile custom", () => {
    const base: ColorProfile = standardProfile();
    const next = tuneProfileColor(base, 2, { a: 3, b: -2 });
    expect(next.kind).toBe("custom");
    expect(next.palette[2].a).toBeCloseTo(base.palette[2].a + 3, 5);
    expect(next.palette[2].b).toBeCloseTo(base.palette[2].b - 2, 5);
    expect(next.palette[0]).toEqual(base.palette[0]);
    expect(tuneProfileColor(base, 9, { a: 1 })).toBe(base);
  });
});
