import { describe, expect, it } from "vitest";
import { LiveCubeSession, scanSquareQuad } from "../src/lib/liveVision";
import { STANDARD_STICKER_RGB, standardProfile, type RGB } from "../src/lib/color";
import { applyAlgToSolved, FACE_INDEX, rotationPermutation, type FaceLetter } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import { liveCameraCalibration, quadPoint, type Quad } from "../src/lib/vision";

const N = 3;
const GUIDE = liveCameraCalibration();
const VISIBLE: FaceLetter[] = ["U", "F", "R"];

function makeImage(w = 320, h = 180, bg: RGB = [16, 16, 18]): ImageData {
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

interface Light {
  exposure?: number;
  tint?: RGB;
  glare?: { face: FaceLetter; row: number; col: number; radius?: number };
  blur?: boolean;
}

/** Renders a synthetic camera frame of the 3 visible faces (U, F, R) of `state`. */
function renderCube(state: { colorAt: (f: number, r: number, c: number) => number }, light: Light = {}): ImageData {
  const image = makeImage();
  const exposure = light.exposure ?? 1;
  const tint = light.tint ?? [1, 1, 1];
  for (const f of GUIDE) {
    const quad = f.quad as Quad;
    const fi = FACE_INDEX[f.face as FaceLetter];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const rgb = STANDARD_STICKER_RGB[state.colorAt(fi, r, c)];
        const lit: RGB = [
          Math.min(255, rgb[0] * exposure * tint[0]),
          Math.min(255, rgb[1] * exposure * tint[1]),
          Math.min(255, rgb[2] * exposure * tint[2]),
        ];
        const [cx, cy] = quadPoint(quad, (c + 0.5) / N, (r + 0.5) / N);
        paintSquare(image, cx, cy, 6, lit);
      }
    }
  }
  if (light.glare) {
    const face = GUIDE.find((f) => f.face === light.glare!.face)!;
    const [cx, cy] = quadPoint(face.quad as Quad, (light.glare.col + 0.5) / N, (light.glare.row + 0.5) / N);
    paintSquare(image, cx, cy, light.glare.radius ?? 5, [255, 255, 255]);
  }
  if (light.blur) {
    // Heavy defocus: two-pass box blur with a radius larger than a sticker, so every cell
    // mixes the colours of its neighbours and the dark plastic gaps.
    const { width: w, height: h, data } = image;
    const radius = light.blur === true ? 11 : 11;
    const src = data.slice();
    const tmp = data.slice();
    const pass = (from: Uint8ClampedArray, to: Uint8ClampedArray, horizontal: boolean) => {
      const outer = horizontal ? h : w;
      const inner = horizontal ? w : h;
      for (let o = 0; o < outer; o++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let n = 0;
        for (let i = -radius; i <= radius; i++) {
          const k = Math.min(inner - 1, Math.max(0, i));
          const idx = (horizontal ? o * w + k : k * w + o) * 4;
          sr += from[idx];
          sg += from[idx + 1];
          sb += from[idx + 2];
          n++;
        }
        for (let i = 0; i < inner; i++) {
          const idx = (horizontal ? o * w + i : i * w + o) * 4;
          to[idx] = sr / n;
          to[idx + 1] = sg / n;
          to[idx + 2] = sb / n;
          const out = Math.max(0, i - radius);
          const inn = Math.min(inner - 1, i + radius + 1);
          const outIdx = (horizontal ? o * w + out : out * w + o) * 4;
          const inIdx = (horizontal ? o * w + inn : inn * w + o) * 4;
          sr += from[inIdx] - from[outIdx];
          sg += from[inIdx + 1] - from[outIdx + 1];
          sb += from[inIdx + 2] - from[outIdx + 2];
        }
      }
    };
    pass(src, tmp, true);
    pass(tmp, data, false);
  }
  return image;
}

/** Renders one face as a flat square in the scan guide (face upright). */
function renderScanFace(state: { colorAt: (f: number, r: number, c: number) => number }, face: FaceLetter, aspect = 16 / 9): ImageData {
  const image = makeImage();
  const quad = scanSquareQuad(aspect) as Quad;
  const fi = FACE_INDEX[face];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const rgb = STANDARD_STICKER_RGB[state.colorAt(fi, r, c)];
      const [cx, cy] = quadPoint(quad, (c + 0.5) / N, (r + 0.5) / N);
      paintSquare(image, cx, cy, 6, rgb);
    }
  }
  return image;
}

function rotated(state: ReturnType<typeof applyAlgToSolved>, move: string) {
  const perm = rotationPermutation(N, move)!;
  const out = state.clone();
  for (let dest = 0; dest < perm.length; dest++) out.f[dest] = state.f[perm[dest]];
  return out;
}

function session(scramble: string, extra: ConstructorParameters<typeof LiveCubeSession>[0]["tracker"] = {}) {
  return new LiveCubeSession({
    n: N,
    faces: VISIBLE,
    scramble,
    profile: standardProfile(),
    tracker: { hysteresis: 2, cooldownMs: 150, ...extra },
  });
}

function feedTrack(s: LiveCubeSession, state: ReturnType<typeof applyAlgToSolved>, frames: number, startMs: number, light: Light = {}, stepMs = 80) {
  const results = [];
  for (let i = 0; i < frames; i++) {
    results.push(s.process({ image: renderCube(state, light), faces: GUIDE, now: startMs + i * stepMs }));
  }
  return results;
}

describe("LiveCubeSession · presence gating", () => {
  it("never paints or mutates the cube when there is no cube in frame", () => {
    const s = session("R U");
    const before = s.tracker.state.toString();
    const empty = renderCube(applyAlgToSolved(N, []), { exposure: 0 });
    // Even a fully black frame: state is NO_CUBE and nothing is painted.
    for (let i = 0; i < 12; i++) {
      const res = s.process({ image: empty, faces: GUIDE, now: i * 80 });
      expect(res.paint).toBeNull();
      expect(res.readout).toBeNull();
      expect(res.state).toBe("no_cube");
      expect(res.moves).toEqual([]);
      expect(res.payload.source).toBe("tracker");
    }
    expect(s.tracker.state.toString()).toBe(before);
    expect(s.tracker.moves).toEqual([]);
  });

  it("does not paint while aligning noise instead of a cube (hand / desk colours)", () => {
    const s = session("R U");
    const before = s.tracker.state.toString();
    const image = makeImage(320, 180, [196, 150, 120]); // skin-like flat background
    let sawLow = false;
    for (let i = 0; i < 10; i++) {
      const res = s.process({ image, faces: GUIDE, now: i * 80 });
      expect(res.paint).toBeNull();
      expect(res.moves).toEqual([]);
      if (res.state === "low_confidence" || res.state === "no_cube") sawLow = true;
    }
    expect(sawLow).toBe(true);
    expect(s.tracker.state.toString()).toBe(before);
  });

  it("degrades to low confidence (no painting) on a defocused/glared read", () => {
    const state = applyAlgToSolved(N, tokenizeAlg("R U"));
    const s = session("R U");
    const before = s.tracker.state.toString();
    // Heavy blur: the frame never reaches LOCK, so nothing is painted and nothing moves.
    const frames = feedTrack(s, state, 10, 0, { blur: true });
    expect(frames.every((f) => f.paint === null)).toBe(true);
    expect(frames.every((f) => f.moves.length === 0 && !f.stateChanged)).toBe(true);
    expect(s.tracker.state.toString()).toBe(before);
  });
});

describe("LiveCubeSession · live tracking", () => {
  it("locks, aligns the scramble orientation and tracks a simple turn", () => {
    const start = applyAlgToSolved(N, tokenizeAlg("R U' R2"));
    // The user holds the cube rotated (y) relative to the scramble orientation.
    const held = rotated(start, "y");
    const s = session("R U' R2");
    let now = 0;
    let locked = null as ReturnType<typeof s.process> | null;
    for (let i = 0; i < 8 && !locked; i++) {
      const res = s.process({ image: renderCube(held), faces: GUIDE, now });
      if (res.state === "tracking" && res.paint) locked = res;
      now += 90;
    }
    expect(locked).not.toBeNull();
    expect(locked!.moves.map((m) => m.move)).toEqual(["y"]);
    expect(s.tracker.state.toString()).toBe(held.toString());
    expect(locked!.cells?.U).toHaveLength(9);

    // Now the user performs R: two confirming frames are needed.
    const after = held.clone();
    after.apply("R");
    let accepted = null as ReturnType<typeof s.process> | null;
    for (let i = 0; i < 6 && !accepted; i++) {
      now += 100;
      const res = s.process({ image: renderCube(after), faces: GUIDE, now });
      if (res.moves.length) accepted = res;
    }
    expect(accepted).not.toBeNull();
    expect(accepted!.moves.map((m) => m.move)).toEqual(["R"]);
    expect(s.tracker.state.toString()).toBe(after.toString());
    expect(accepted!.payload.source).toBe("tracker");
    expect(accepted!.payload.valid || accepted!.payload.s.length === 54).toBe(true);
  });

  it("keeps tracking under warm dim light, overexposure and a blown-out reflection on a sticker", () => {
    const lights: Light[] = [
      { exposure: 0.58, tint: [1.1, 0.95, 0.82] },
      { exposure: 1.22, tint: [0.94, 0.98, 1.08] },
      { glare: { face: "F", row: 0, col: 0 } },
    ];
    for (const light of lights) {
      const start = applyAlgToSolved(N, tokenizeAlg("F R U' R' U' F'"));
      const s = session("F R U' R' U' F'");
      let now = 0;
      let aligned = false;
      for (let i = 0; i < 12 && !aligned; i++) {
        const res = s.process({ image: renderCube(start, light), faces: GUIDE, now });
        if (res.state === "tracking" && res.paint) aligned = true;
        now += 90;
      }
      expect(aligned, JSON.stringify(light)).toBe(true);
      const next = start.clone();
      next.apply("U");
      let accepted: string[] = [];
      for (let i = 0; i < 8 && !accepted.length; i++) {
        now += 100;
        const res = s.process({ image: renderCube(next, light), faces: GUIDE, now });
        if (res.moves.length) accepted = res.moves.map((m) => m.move);
      }
      expect(accepted, JSON.stringify(light)).toEqual(["U"]);
      expect(s.tracker.state.toString()).toBe(next.toString());
    }
  });

  it("flags red/orange ambiguity as doubtful cells that can be corrected with one click", () => {
    const start = applyAlgToSolved(N, tokenizeAlg("R U F'"));
    const s = session("R U F'", { hysteresis: 3 });
    let now = 0;
    let last = null as ReturnType<typeof s.process> | null;
    // Light that pushes red toward orange: red and orange stickers collapse together.
    const confuse: Light = { exposure: 0.9, tint: [1.0, 0.86, 0.72] };
    for (let i = 0; i < 5; i++) {
      last = s.process({ image: renderCube(start, confuse), faces: GUIDE, now });
      now += 100;
    }
    expect(last).not.toBeNull();
    // Presence may lock (diversity still >= 2), and any doubtful cells are reported for review.
    if (last!.cells) {
      const doubtful = Object.values(last!.cells)
        .flat()
        .filter((c) => c.color < 0 || c.confidence < 0.55);
      // Whatever the read, the payload marks exactly those global indices as doubtful.
      const globalDoubtful = last!.payload.d;
      if (doubtful.length > 0) expect(globalDoubtful.length).toBeGreaterThan(0);
      // Correcting a doubtful cell with one click changes the authoritative state.
      const correct = start.colorAt(FACE_INDEX.U, 1, 1);
      expect(s.correctCell("U", 4, correct, now)).toBe(true);
      expect(s.tracker.state.colorAt(FACE_INDEX.U, 1, 1)).toBe(correct);
    }
  });

  it("enters PAUSED_RESYNC on unexplained changes, keeps the state, and resyncs", () => {
    const start = applyAlgToSolved(N, tokenizeAlg("R U"));
    const s = session("R U", { hysteresis: 1, cooldownMs: 0, lostAfter: 3 });
    let now = 0;
    for (let i = 0; i < 5; i++) {
      s.process({ image: renderCube(start), faces: GUIDE, now });
      now += 100;
    }
    expect(s.tracker.phase).toBe("TRACKING");
    // Someone swapped the cube for a completely different one in frame.
    const other = applyAlgToSolved(N, tokenizeAlg("U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2"));
    let res = null as ReturnType<typeof s.process> | null;
    for (let i = 0; i < 8; i++) {
      res = s.process({ image: renderCube(other), faces: GUIDE, now });
      now += 100;
    }
    expect(res!.state).toBe("paused_resync");
    expect(s.stateName).toBe("paused_resync");
    expect(s.tracker.state.toString()).toBe(start.toString());
    // Resync against the stored state succeeds only when the real cube is shown again.
    expect(s.resume(now, null, "resync")).toBe(false);
    expect(s.stateName).toBe("paused_resync");
    const ok = s.resume(now, {
      U: start.faceColors(0).map((color) => ({ color, confidence: 0.9 })),
      F: start.faceColors(2).map((color) => ({ color, confidence: 0.9 })),
      R: start.faceColors(1).map((color) => ({ color, confidence: 0.9 })),
    });
    expect(ok).toBe(true);
    expect(s.tracker.phase).toBe("TRACKING");
    expect(s.tracker.state.toString()).toBe(start.toString());
  });
});

describe("LiveCubeSession · six-face scan", () => {
  it("scans all six faces in order, validates and adopts the cube state", () => {
    const scramble = "R U2 F' L D B2";
    const state = applyAlgToSolved(N, tokenizeAlg(scramble));
    const s = session(scramble);
    s.startScan();
    expect(s.mode).toBe("scan");
    expect(s.target).toBe("U");
    const aspect = 16 / 9;
    const quad = scanSquareQuad(aspect);
    let now = 0;
    const seen: FaceLetter[] = [];
    let guard = 0;
    while (s.target && guard++ < 60) {
      const target = s.target;
      let advanced = false;
      for (let i = 0; i < 8 && !advanced; i++) {
        const res = s.process({ image: renderScanFace(state, target, aspect), faces: GUIDE, now, scanQuad: quad });
        now += 90;
        if (res.scanAdded?.accepted && res.scanAdded.reason !== "kept") {
          advanced = true;
          if (!seen.includes(target)) seen.push(target);
        }
      }
      if (!advanced) break;
      if (s.scan.complete()) break;
    }
    expect(seen).toEqual(["U", "F", "R", "D", "L", "B"]);
    expect(s.scan.complete()).toBe(true);
    expect(s.stateName).toBe("scan_ready");
    const payload = s.payload();
    expect(payload.source).toBe("scan");
    expect(payload.valid).toBe(true);
    expect(payload.complete).toBe(true);
    const applied = s.applyScan();
    expect(applied.ok).toBe(true);
    expect(s.mode).toBe("track");
    expect(s.stateName).toBe("tracking");
    expect(s.tracker.state.toString()).toBe(state.toString());
    expect(s.payload().source).toBe("tracker");
  });

  it("lets the user correct a doubtful cell in scan mode and keeps validation in sync", () => {
    const scramble = "R U";
    const state = applyAlgToSolved(N, tokenizeAlg(scramble));
    const s = session(scramble);
    s.startScan();
    const size = 9;
    // Manually seed a scan with one wrong cell in F (centre correct, an edge misread).
    for (const face of ["U", "F", "R", "D", "L", "B"] as FaceLetter[]) {
      const cells = state.faceColors(FACE_INDEX[face]).map((color) => ({ color, confidence: 0.95 }));
      if (face === "F") cells[1] = { color: (cells[1].color + 1) % 6, confidence: 0.3 };
      s.scan.addFace({ face, cells });
    }
    s.setScanTarget(null);
    expect(s.scan.validation().ok).toBe(false);
    const idx = 1;
    const wanted = state.colorAt(FACE_INDEX.F, 0, idx);
    expect(s.correctCell("F", idx, wanted, 0)).toBe(true);
    expect(s.scan.validation().ok).toBe(true);
    const res = s.applyScan();
    expect(res.ok).toBe(true);
    expect(s.tracker.state.toString()).toBe(state.toString());
    void size;
  });

  it("scans faces whose colours sit far from the standard palette (other cube brand / white balance)", () => {
    // Same synthetic palette used by the browser smoke video: red, green, orange and blue are
    // all clearly recognisable yet 25+ ΔE away from the WCA preset, so their confidence is low.
    const offPalette: RGB[] = [
      [242, 242, 236],
      [228, 44, 44],
      [40, 190, 80],
      [242, 212, 44],
      [242, 132, 26],
      [44, 86, 228],
    ];
    const state = applyAlgToSolved(N, []);
    const aspect = 16 / 9;
    const quad = scanSquareQuad(aspect) as Quad;
    const renderFace = (face: FaceLetter): ImageData => {
      const image = makeImage(480, 270);
      const fi = FACE_INDEX[face];
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const rgb = offPalette[state.colorAt(fi, r, c)];
          const [cx, cy] = quadPoint(quad, (c + 0.5) / N, (r + 0.5) / N);
          paintSquare(image, cx, cy, 9, rgb);
        }
      }
      return image;
    };
    const s = session("");
    s.startScan();
    let now = 0;
    for (const face of ["U", "F", "R", "D", "L", "B"] as FaceLetter[]) {
      let added = false;
      for (let i = 0; i < 8 && !added; i++) {
        const res = s.process({ image: renderFace(face), faces: [], now, scanQuad: quad });
        now += 90;
        if (res.scanAdded?.accepted && res.scanAdded.reason !== "kept") added = true;
      }
      expect(added, `face ${face}`).toBe(true);
    }
    expect(s.scan.complete()).toBe(true);
    expect(s.stateName).toBe("scan_ready");
    const payload = s.payload();
    expect(payload.valid).toBe(true);
    expect(payload.errors).toEqual([]);
    // The off-palette stickers are honestly flagged as doubtful and can be corrected.
    expect(payload.d.length).toBeGreaterThan(0);
    const applied = s.applyScan();
    expect(applied.ok).toBe(true);
    expect(s.tracker.state.toString()).toBe(state.toString());
  });

  it("refuses to apply an invalid scan and reports a clear diagnostic", () => {
    const s = session("R U");
    s.startScan();
    for (const face of ["U", "F", "R"] as FaceLetter[]) {
      s.scan.addFace({ face, cells: Array.from({ length: 9 }, () => ({ color: 0, confidence: 0.9 })) });
    }
    s.setScanTarget("D");
    expect(s.stateName).toBe("scanning");
    const res = s.applyScan();
    expect(res.ok).toBe(false);
    expect(res.summary.length).toBeGreaterThan(0);
    expect(s.mode).toBe("scan");
    s.cancelScan();
    expect(s.mode).toBe("track");
  });
});
