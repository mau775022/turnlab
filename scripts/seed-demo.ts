// Seeds realistic demo data through the API (for visual verification only).
// Usage: npx tsx scripts/seed-demo.ts [baseUrl]
import { analyzeMoves } from "../src/lib/analysis";
import type { EventId, MoveToken, Penalty, Session, Solve } from "../shared/types";

const base = process.argv[2] || "http://localhost:8787";

async function j<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(base + url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

const db = await j<{ sessions: Session[] }>("GET", "/api/db");
let session = db.sessions.find((s) => s.event === "333" && s.name === "Main session");
if (!session) session = await j<Session>("POST", "/api/sessions", { name: "Main session", event: "333" });
const second = await j<Session>("POST", "/api/sessions", { name: "Entrenamiento CFOP", event: "333" });
const s222 = await j<Session>("POST", "/api/sessions", { name: "2x2 verano", event: "222" });

const now = Date.now();
const scrambles: Record<string, string> = {
  "333": "R U2 R' D' R U' R' F2 U' R2 U R2 U' R2 U' F2",
  "222": "R U' R' F R2 U' R' F2 R U2",
};
const alg3 = [
  "R U R' U' R' F R2 U' R' U' R U R' F'",
  "F R U' R' U' R U R' F' R U R' U' R' F R F'",
  "R U2 R' U' R U R' U' R U' R'",
  "R' F R U R' U' F' U R",
  "R U2 R2 F2 R' F2 R2 U2 R'",
];
const alg2 = ["R U R' F' R U R' U' R' F R2 U' R'", "R2 F2 R U2 R U2 F U' F", "R U' R' F R2 U' R' F2"];

let seed = 42;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

async function add(
  sid: string,
  event: EventId,
  index: number,
  timeMs: number,
  scramble: string,
  moves: MoveToken[],
  penalty: Penalty,
  source: Solve["source"],
  createdAt: number,
  notes?: string,
) {
  const solve: Solve = {
    id: `seed-${event}-${index}`,
    sessionId: sid,
    event,
    scramble,
    moves,
    timeMs,
    source,
    penalty,
    createdAt,
    notes,
    meta: analyzeMoves(moves, event, timeMs, scramble),
  };
  await j("POST", "/api/solves", solve);
}

const times = [21.34, 19.87, 20.5, 18.92, 19.21, 22.68, 17.94, 19.05, 20.11, 18.67, 17.52, 19.66, 20.02, 18.31, 19.94, 16.88, 18.45, 19.52, 17.96, 18.2, 19.1, 17.33, 18.74, 17.01];
let created = now - times.length * 3 * 60 * 1000;
for (let i = 0; i < times.length; i++) {
  const timeMs = Math.round(times[i] * 1000);
  const alg = alg3[i % alg3.length].split(" ");
  const moveCount = alg.length + 18 + Math.floor(rnd() * 14);
  const moves: MoveToken[] = [];
  const step = timeMs / (moveCount + 3);
  for (let m = 0; m < moveCount; m++) {
    const token = m < alg.length ? alg[m] : ["R", "U", "U'", "R'", "F", "L'", "D", "B"][Math.floor(rnd() * 8)];
    // Add a deliberate think pause in the middle of the solve.
    const pause = m === Math.floor(moveCount / 2) ? 1300 : 0;
    moves.push({ move: token, t: Math.max(0, Math.round((m + 1) * step + pause + (rnd() - 0.5) * step * 0.4)) });
  }
  const penalty: Penalty = i === 4 ? "+2" : i === 13 ? "DNF" : i === 19 ? "+2" : "OK";
  const source: Solve["source"] = i % 3 === 0 ? "smartcube" : i % 3 === 1 ? "manual" : "serial";
  created += Math.round((120 + rnd() * 240) * 1000);
  await add(session.id, "333", i, timeMs, scrambles["333"], moves, penalty, source, created, i === 13 ? "Fallé el reconocimiento de la G-perm." : undefined);
}

// A handful of 2x2 solves for another event in the picker.
let created222 = now - 40 * 60 * 1000;
for (let i = 0; i < 6; i++) {
  const timeMs = Math.round([4.21, 5.02, 3.88, 4.67, 5.41, 4.03][i] * 1000);
  const alg = alg2[i % alg2.length].split(" ");
  const moves: MoveToken[] = alg.map((move, m) => ({ move, t: Math.round((m + 1) * (timeMs * 0.7) / alg.length) }));
  created222 += 4 * 60 * 1000;
  await add(s222.id, "222", i, timeMs, scrambles["222"], moves, i === 2 ? "+2" : "OK", "manual", created222);
}

console.log(JSON.stringify({ main: session.id, second: second.id, two: s222.id }));
