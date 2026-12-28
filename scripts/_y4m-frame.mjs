// Dumps frame N of a Y4M (C420) file to a 24-bit BMP: node _y4m-frame.mjs in.y4m out.bmp [frameIndex]
import fs from "node:fs";
const [, , inp, outp, idxArg] = process.argv;
const idx = Number(idxArg || 0);
const fd = fs.openSync(inp, "r");
const head = Buffer.alloc(80);
const n = fs.readSync(fd, head, 0, 80, 0);
const line = head.subarray(0, n).toString("latin1");
const nl = line.indexOf("\n");
const header = line.slice(0, nl);
const m = /W(\d+) H(\d+)/.exec(header);
const W = Number(m[1]);
const H = Number(m[2]);
const ySize = W * H;
const cSize = (W / 2) * (H / 2);
const frameBytes = ySize + 2 * cSize + 6;
const pos = nl + 1 + idx * frameBytes + 6; // skip "FRAME\n"
const buf = Buffer.alloc(ySize + 2 * cSize);
fs.readSync(fd, buf, 0, buf.length, pos);
fs.closeSync(fd);
const Y = buf.subarray(0, ySize);
const U = buf.subarray(ySize, ySize + cSize);
const V = buf.subarray(ySize + cSize);
const rowSize = Math.ceil((W * 3) / 4) * 4;
const bmp = Buffer.alloc(54 + rowSize * H);
bmp.write("BM", 0);
bmp.writeUInt32LE(54 + rowSize * H, 2);
bmp.writeUInt32LE(54, 10);
bmp.writeUInt32LE(40, 14);
bmp.writeInt32LE(W, 18);
bmp.writeInt32LE(-H, 22); // top-down
bmp.writeUInt16LE(1, 26);
bmp.writeUInt16LE(24, 28);
bmp.writeUInt32LE(rowSize * H, 34);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const cy = y >> 1;
    const cx = x >> 1;
    const yv = Y[y * W + x] - 16;
    const uv = U[cy * (W / 2) + cx] - 128;
    const vv = V[cy * (W / 2) + cx] - 128;
    const r = Math.max(0, Math.min(255, Math.round(1.164 * yv + 1.596 * vv)));
    const g = Math.max(0, Math.min(255, Math.round(1.164 * yv - 0.392 * uv - 0.813 * vv)));
    const b = Math.max(0, Math.min(255, Math.round(1.164 * yv + 2.017 * uv)));
    const off = 54 + y * rowSize + x * 3;
    bmp[off] = b;
    bmp[off + 1] = g;
    bmp[off + 2] = r;
  }
}
fs.writeFileSync(outp, bmp);
console.log(`frame ${idx} ${W}x${H} -> ${outp}`);
