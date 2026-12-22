import { FACE_HEX, type CubeState } from "../lib/cubeState";

/** Unfolded 2D net of an NxN cube state. */
export function Net2D({ state }: { state: CubeState }) {
  const n = state.n;
  const faceSize = 100;
  const gap = 8;
  const step = faceSize + gap;
  const cells = 9; // 3x3 grid to lay out the net
  const width = cells * step - gap;
  const height = 4 * step - gap;
  const originX = step;
  const originY = 0;

  const facePositions: { face: number; col: number; row: number }[] = [
    { face: 0, col: 1, row: 0 },
    { face: 4, col: 0, row: 1 },
    { face: 2, col: 1, row: 1 },
    { face: 1, col: 2, row: 1 },
    { face: 5, col: 3, row: 1 },
    { face: 3, col: 1, row: 2 },
  ];

  const pad = 5;
  const cellGap = n > 5 ? 1 : 1.5;
  const cellSize = (faceSize - pad * 2 - cellGap * (n - 1)) / n;

  return (
    <div className="net2d-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="net2d" role="img" aria-label={`Net 2D del cubo ${n}x${n}`}>
        {facePositions.map(({ face, col, row }) => {
          const x = originX + col * step;
          const y = originY + row * step;
          const colors = state.faceColors(face);
          return (
            <g key={face} transform={`translate(${x}, ${y})`}>
              <rect width={faceSize} height={faceSize} rx={10} fill="rgba(255,255,255,0.035)" stroke="rgba(255,255,255,0.08)" />
              {colors.map((color, i) => {
                const r = Math.floor(i / n);
                const c = i % n;
                return (
                  <rect
                    key={i}
                    x={pad + c * (cellSize + cellGap)}
                    y={pad + r * (cellSize + cellGap)}
                    width={cellSize}
                    height={cellSize}
                    rx={Math.min(4, cellSize * 0.22)}
                    fill={FACE_HEX[color] || "#333"}
                  />
                );
              })}
              <text
                x={faceSize / 2}
                y={faceSize / 2 + 4}
                textAnchor="middle"
                fontSize="11"
                fontWeight="700"
                fill="rgba(8,10,15,0.0)"
              >
                {"URFDLB"[face]}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="net2d-legend">
        {["U", "R", "F", "D", "L", "B"].map((f, i) => (
          <span key={f}>
            <i style={{ background: FACE_HEX[i] }} /> {f}
          </span>
        ))}
      </div>
    </div>
  );
}
