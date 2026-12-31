import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type CSSProperties,
} from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { FACE_HEX } from "../lib/cubeState";
import { parseMove, type ParsedMove } from "../lib/notation";

export interface Cube3DHandle {
  applyMove(move: string, animate?: boolean): void;
  applyMoves(moves: string[], animate?: boolean, stepMs?: number): Promise<void>;
  /** Rebuilds instantly from solved: scramble then the given moves. */
  setSequence(scramble: string[], moves: string[]): void;
  reset(): void;
  resetView(): void;
  setAutoRotate(on: boolean): void;
}

interface Cube3DProps {
  n: number;
  autoRotate?: boolean;
  interactive?: boolean;
  style?: CSSProperties;
  className?: string;
  onMoveApplied?: (move: string) => void;
}

interface Cubie {
  group: THREE.Group;
  gx: number;
  gy: number;
  gz: number;
}

interface Task {
  move: string;
  animate: boolean;
  duration: number;
  resolve?: () => void;
}

type ActiveAnim =
  | {
      kind: "layer";
      pivot: THREE.Group;
      axis: 0 | 1 | 2;
      axisName: "x" | "y" | "z";
      target: number;
      startTime: number;
      duration: number;
      cubies: Cubie[];
      onDone: () => void;
    }
  | {
      kind: "world";
      startQuat: THREE.Quaternion;
      endQuat: THREE.Quaternion;
      startTime: number;
      duration: number;
      onDone: () => void;
    };

const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
const AXIS_NAMES: ("x" | "y" | "z")[] = ["x", "y", "z"];

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function roundedRectGeometry(width: number, height: number, radius: number): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  const x = -width / 2;
  const y = -height / 2;
  shape.moveTo(x + radius, y);
  shape.lineTo(x + width - radius, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + radius);
  shape.lineTo(x + width, y + height - radius);
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  shape.lineTo(x + radius, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - radius);
  shape.lineTo(x, y + radius);
  shape.quadraticCurveTo(x, y, x + radius, y);
  return new THREE.ShapeGeometry(shape, 6);
}

function rotateGrid(
  coord: [number, number, number],
  n: number,
  axis: 0 | 1 | 2,
  angle: 90 | -90 | 180,
): [number, number, number] {
  const c = n - 1;
  let [x, y, z] = [2 * coord[0] - c, 2 * coord[1] - c, 2 * coord[2] - c];
  const times = angle === 180 ? 2 : angle === 90 ? 1 : 3;
  for (let i = 0; i < times; i++) {
    if (axis === 0) [y, z] = [-z, y];
    else if (axis === 1) [x, z] = [z, -x];
    else [x, y] = [-y, x];
  }
  return [(x + c) / 2, (y + c) / 2, (z + c) / 2];
}

function snapQuaternion(obj: THREE.Object3D) {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(obj.quaternion);
  const e = m.elements;
  for (let i = 0; i < 16; i++) e[i] = Math.round(e[i]);
  obj.quaternion.setFromRotationMatrix(m);
}

/** Soft radial gradient used for the contact shadow under the cube. */
function shadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 126);
    g.addColorStop(0, "rgba(0, 0, 0, 0.62)");
    g.addColorStop(0.45, "rgba(0, 0, 0, 0.34)");
    g.addColorStop(0.8, "rgba(0, 0, 0, 0.08)");
    g.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const Cube3D = forwardRef<Cube3DHandle, Cube3DProps>(function Cube3D(
  { n, autoRotate = true, interactive = true, style, className, onMoveApplied },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const onMoveAppliedRef = useRef(onMoveApplied);
  onMoveAppliedRef.current = onMoveApplied;
  const inner = useRef<{
    n: number;
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    world: THREE.Group;
    root: THREE.Group;
    shadow: THREE.Mesh | null;
    cubies: Cubie[];
    queue: Task[];
    active: ActiveAnim | null;
    raf: number;
    tmpPivot: THREE.Group;
    disposables: { dispose(): void }[];
    ready: boolean;
    pump: () => void;
    applyInstant: (move: string) => void;
    setN: (nextN: number) => void;
  } | null>(null);

  const buildCube = (ctx: NonNullable<typeof inner.current>, size: number, refit = true) => {
    // Remove old cubies and the temporary pivot.
    for (const c of ctx.cubies) ctx.root.remove(c.group);
    ctx.root.remove(ctx.tmpPivot);
    ctx.tmpPivot = new THREE.Group();
    ctx.root.add(ctx.tmpPivot);
    if (ctx.shadow) {
      ctx.scene.remove(ctx.shadow);
      ctx.shadow = null;
    }
    for (const d of ctx.disposables) {
      try {
        d.dispose();
      } catch {
        /* ignore */
      }
    }
    ctx.disposables = [];
    ctx.cubies = [];

    const half = (size - 1) / 2;
    const bodyGeo = new RoundedBoxGeometry(0.975, 0.975, 0.975, 2, 0.085);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0b0d13, roughness: 0.5, metalness: 0.22 });
    const stickerGeo = roundedRectGeometry(0.87, 0.87, 0.11);
    const stickerMats = FACE_HEX.map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.3,
          metalness: 0.0,
          emissive: new THREE.Color(hex).multiplyScalar(0.07),
        }),
    );
    ctx.disposables.push(bodyGeo, bodyMat, stickerGeo, ...stickerMats);

    // Soft contact shadow that grounds the cube and makes the 3D volume readable.
    const shadowTex = shadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.95 });
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0.05 * size, -size / 2 - 0.62, -0.05 * size);
    shadow.scale.set(size * 2.55, size * 2.55, 1);
    shadow.renderOrder = -1;
    ctx.scene.add(shadow);
    ctx.shadow = shadow;
    ctx.disposables.push(shadowTex, shadowGeo, shadowMat);

    const stickerOffset = 0.492;
    const addSticker = (group: THREE.Group, colorIndex: number, pos: [number, number, number], rot: [number, number, number]) => {
      const mesh = new THREE.Mesh(stickerGeo, stickerMats[colorIndex]);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.rotation.set(rot[0], rot[1], rot[2]);
      group.add(mesh);
    };

    for (let x = 0; x < size; x++) {
      for (let y = 0; y < size; y++) {
        for (let z = 0; z < size; z++) {
          const onSurface = x === 0 || y === 0 || z === 0 || x === size - 1 || y === size - 1 || z === size - 1;
          if (!onSurface) continue;
          const group = new THREE.Group();
          group.position.set(x - half, y - half, z - half);
          const body = new THREE.Mesh(bodyGeo, bodyMat);
          group.add(body);
          if (x === size - 1) addSticker(group, 1, [stickerOffset, 0, 0], [0, Math.PI / 2, 0]);
          if (x === 0) addSticker(group, 4, [-stickerOffset, 0, 0], [0, -Math.PI / 2, 0]);
          if (y === size - 1) addSticker(group, 0, [0, stickerOffset, 0], [-Math.PI / 2, 0, 0]);
          if (y === 0) addSticker(group, 3, [0, -stickerOffset, 0], [Math.PI / 2, 0, 0]);
          if (z === size - 1) addSticker(group, 2, [0, 0, stickerOffset], [0, 0, 0]);
          if (z === 0) addSticker(group, 5, [0, 0, -stickerOffset], [0, Math.PI, 0]);
          ctx.root.add(group);
          ctx.cubies.push({ group, gx: x, gy: y, gz: z });
        }
      }
    }

    ctx.world.quaternion.identity();
    ctx.root.position.set(0, 0, 0);
    ctx.root.rotation.set(0, 0, 0);
    if (refit) fitCamera(ctx, size);
  };

  const fitCamera = (ctx: NonNullable<typeof inner.current>, size: number) => {
    const el = containerRef.current;
    const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : 1;
    const vFov = THREE.MathUtils.degToRad(ctx.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const fov = Math.min(vFov, hFov);
    const radius = 0.82 * size;
    const dist = Math.max(5.4, (radius / Math.sin(fov / 2)) * 1.04);
    const dir = new THREE.Vector3(0.92, 0.82, 1.18).normalize();
    ctx.camera.position.copy(dir.multiplyScalar(dist));
    ctx.camera.near = Math.max(0.1, dist - size * 2.2);
    ctx.camera.far = dist + size * 6;
    ctx.camera.updateProjectionMatrix();
    ctx.controls.target.set(0, 0, 0);
    ctx.controls.minDistance = Math.max(3, size * 1.1);
    ctx.controls.maxDistance = dist * 1.8;
    ctx.controls.update();
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
    camera.position.set(6.5, 5.8, 8.3);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.enablePan = false;
    controls.rotateSpeed = 0.75;
    controls.zoomSpeed = 0.7;
    controls.autoRotate = autoRotate;
    controls.autoRotateSpeed = 0.55;
    controls.enabled = interactive;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2438, 0.95));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.5);
    keyLight.position.set(6, 10, 8);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x9fb4ff, 0.75);
    fillLight.position.set(-7, -3, -6);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(0xffffff, 1.05);
    rimLight.position.set(-4, 7, -8);
    scene.add(rimLight);

    const world = new THREE.Group();
    const root = new THREE.Group();
    world.add(root);
    scene.add(world);
    const tmpPivot = new THREE.Group();
    root.add(tmpPivot);

    const ctx: NonNullable<typeof inner.current> = {
      n,
      renderer,
      scene,
      camera,
      controls,
      world,
      root,
      shadow: null,
      cubies: [],
      queue: [],
      active: null,
      raf: 0,
      tmpPivot,
      disposables: [],
      ready: false,
      pump: () => {},
      applyInstant: () => {},
      setN: () => {},
    };
    inner.current = ctx;
    buildCube(ctx, n);
    ctx.ready = true;

    const resize = () => {
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      fitCamera(ctx, ctx.n);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const applyInstant = (move: string) => {
      const pm = parseMove(move, ctx.n);
      if (!pm) return;
      if (pm.kind === "rotation") {
        ctx.world.rotateOnWorldAxis(AXES[pm.axis], THREE.MathUtils.degToRad(pm.angle));
        return;
      }
      const selected = ctx.cubies.filter((c) => {
        const coord = pm.axis === 0 ? c.gx : pm.axis === 1 ? c.gy : c.gz;
        return pm.coords.includes(coord);
      });
      if (selected.length === 0) return;
      const q = new THREE.Quaternion().setFromAxisAngle(AXES[pm.axis], THREE.MathUtils.degToRad(pm.angle));
      const half = (ctx.n - 1) / 2;
      for (const cubie of selected) {
        const next = rotateGrid([cubie.gx, cubie.gy, cubie.gz], ctx.n, pm.axis, pm.angle);
        cubie.gx = next[0];
        cubie.gy = next[1];
        cubie.gz = next[2];
        cubie.group.position.set(cubie.gx - half, cubie.gy - half, cubie.gz - half);
        cubie.group.quaternion.premultiply(q);
        snapQuaternion(cubie.group);
      }
    };

    const finishActive = () => {
      const anim = ctx.active;
      ctx.active = null;
      if (!anim) return;
      if (anim.kind === "layer") {
        const { pivot, axisName, target, cubies } = anim;
        pivot.rotation[axisName] = target;
        pivot.updateMatrixWorld(true);
        for (const cubie of cubies) {
          ctx.root.attach(cubie.group);
          snapQuaternion(cubie.group);
        }
        pivot.rotation.set(0, 0, 0);
      }
      anim.onDone();
      pump();
    };

    const drainWaiters: (() => void)[] = [];
    const notifyIdle = () => {
      while (drainWaiters.length) drainWaiters.shift()!();
    };

    const pump = () => {
      if (ctx.active) return;
      const task = ctx.queue.shift();
      if (!task) {
        notifyIdle();
        return;
      }
      const pm: ParsedMove | null = parseMove(task.move, ctx.n);
      if (!pm) {
        task.resolve?.();
        pump();
        return;
      }
      // When many moves are queued (fast solvers), skip animations to keep up.
      const instant = !task.animate || ctx.queue.length >= 6;
      if (instant) {
        applyInstant(task.move);
        onMoveAppliedRef.current?.(task.move);
        task.resolve?.();
        pump();
        return;
      }
      const easing = easeInOut;
      void easing;
      if (pm.kind === "rotation") {
        const startQuat = ctx.world.quaternion.clone();
        const delta = new THREE.Quaternion().setFromAxisAngle(
          AXES[pm.axis],
          THREE.MathUtils.degToRad(pm.angle),
        );
        const endQuat = delta.multiply(startQuat);
        ctx.active = {
          kind: "world",
          startQuat,
          endQuat,
          startTime: performance.now(),
          duration: Math.min(task.duration, 180),
          onDone: () => {
            onMoveAppliedRef.current?.(task.move);
            task.resolve?.();
          },
        };
        return;
      }
      const selected = ctx.cubies.filter((c) => {
        const coord = pm.axis === 0 ? c.gx : pm.axis === 1 ? c.gy : c.gz;
        return pm.coords.includes(coord);
      });
      if (selected.length === 0) {
        task.resolve?.();
        pump();
        return;
      }
      // Use the existing pivot if free, otherwise create a fresh one.
      for (const cubie of selected) {
        ctx.tmpPivot.attach(cubie.group);
      }
      ctx.tmpPivot.rotation.set(0, 0, 0);
      const duration = Math.min(task.duration, ctx.queue.length > 2 ? 70 : 150);
      const half = (ctx.n - 1) / 2;
      ctx.active = {
        kind: "layer",
        pivot: ctx.tmpPivot,
        axis: pm.axis,
        axisName: AXIS_NAMES[pm.axis],
        target: THREE.MathUtils.degToRad(pm.angle),
        startTime: performance.now(),
        duration,
        cubies: selected,
        onDone: () => {
          for (const cubie of selected) {
            const next = rotateGrid([cubie.gx, cubie.gy, cubie.gz], ctx.n, pm.axis, pm.angle);
            cubie.gx = next[0];
            cubie.gy = next[1];
            cubie.gz = next[2];
            cubie.group.position.set(cubie.gx - half, cubie.gy - half, cubie.gz - half);
            snapQuaternion(cubie.group);
          }
          // A fresh pivot is used for the next animation.
          ctx.root.remove(ctx.tmpPivot);
          ctx.tmpPivot = new THREE.Group();
          ctx.root.add(ctx.tmpPivot);
          onMoveAppliedRef.current?.(task.move);
          task.resolve?.();
        },
      };
    };

    ctx.pump = pump;
    ctx.applyInstant = applyInstant;
    ctx.setN = (nextN: number) => {
      ctx.n = nextN;
      ctx.queue.length = 0;
      ctx.active = null;
      buildCube(ctx, nextN);
    };

    const tick = (time: number) => {
      ctx.raf = requestAnimationFrame(tick);
      const anim = ctx.active;
      if (anim) {
        const raw = Math.min(1, (time - anim.startTime) / anim.duration);
        const t = easeInOut(raw);
        if (anim.kind === "layer") {
          anim.pivot.rotation[anim.axisName] = anim.target * t;
        } else {
          ctx.world.quaternion.slerpQuaternions(anim.startQuat, anim.endQuat, t);
        }
        if (raw >= 1) finishActive();
      }
      ctx.controls.update();
      ctx.renderer.render(ctx.scene, ctx.camera);
    };
    ctx.raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(ctx.raf);
      ro.disconnect();
      ctx.queue.length = 0;
      if (ctx.shadow) {
        scene.remove(ctx.shadow);
        ctx.shadow = null;
      }
      for (const d of ctx.disposables) {
        try {
          d.dispose();
        } catch {
          /* ignore */
        }
      }
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement);
      inner.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update N without recreating the renderer.
  useEffect(() => {
    const ctx = inner.current;
    if (!ctx) return;
    if (ctx.n !== n) {
      ctx.setN(n);
    }
  }, [n]);

  useEffect(() => {
    const ctx = inner.current;
    if (ctx) ctx.controls.autoRotate = autoRotate;
  }, [autoRotate]);

  useImperativeHandle(
    ref,
    () => ({
      applyMove(move, animate = true) {
        const ctx = inner.current;
        if (!ctx || !ctx.ready) return;
        ctx.queue.push({ move, animate, duration: animate ? 110 : 0 });
        ctx.pump();
      },
      applyMoves(moves, animate = true, stepMs = 80) {
        const ctx = inner.current;
        if (!ctx) return Promise.resolve();
        return new Promise<void>((resolve) => {
          if (moves.length === 0) {
            resolve();
            return;
          }
          moves.forEach((move, i) => {
            ctx.queue.push({
              move,
              animate,
              duration: animate ? stepMs : 0,
              resolve: i === moves.length - 1 ? resolve : undefined,
            });
          });
          ctx.pump();
        });
      },
      setSequence(scramble, moves) {
        const ctx = inner.current;
        if (!ctx) return;
        ctx.queue.length = 0;
        ctx.active = null;
        // Reset by rebuilding the solved cube, then apply everything instantly. The camera
        // view is kept so a synced playback (video or camera) never snaps the user's orbit.
        buildCube(ctx, ctx.n, false);
        ctx.queue.length = 0;
        ctx.active = null;
        for (const m of scramble) {
          if (parseMove(m, ctx.n)) ctx.applyInstant(m);
        }
        for (const m of moves) {
          if (parseMove(m, ctx.n)) ctx.applyInstant(m);
        }
      },
      reset() {
        const ctx = inner.current;
        if (!ctx) return;
        ctx.queue.length = 0;
        ctx.active = null;
        buildCube(ctx, ctx.n);
      },
      resetView() {
        const ctx = inner.current;
        if (ctx) fitCamera(ctx, ctx.n);
      },
      setAutoRotate(on: boolean) {
        const ctx = inner.current;
        if (ctx) ctx.controls.autoRotate = on;
      },
    }),
    [],
  );

  return <div ref={containerRef} className={className} style={{ width: "100%", height: "100%", minHeight: 0, ...style }} />;
});
