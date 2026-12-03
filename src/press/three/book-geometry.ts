// Direct TypeScript / Three.js port of src/press/c/press_book.c, extended with:
//  - `aPart` hinge weights (+1 front board, 0 spine, -1 back board, smoothly
//    blended across the 8mm French joints) so the continuous rolled-edge case
//    shell can flex and fan open seamlessly during drag/spin and opening!
//  - Split text block: front half (+X) and back half (-X) pivoted independently
//    at the sewn spine (0, 0, PAGE_SPINE), each with striated head/tail/fore
//    edges, stitched half-endbands, and warm ivory inner spread faces so the
//    two paper halves part cleanly apart during interactive drag & rotation!
import * as THREE from "three";

export const ATLAS_W = 1920;
export const ATLAS_H = 1600;
export const BOOK_MODEL_THICKNESS = 3.374;

export const HALF_HEIGHT = 11.84;
export const HALF_THICKNESS = 1.687;
export const FORE_EDGE = -7.95;
export const SPINE_OUTER = 7.96;
export const CASE_R = 0.12;
export const BOARD_X = HALF_THICKNESS - CASE_R;
const CASE_HALF_HEIGHT = HALF_HEIGHT - CASE_R;
const CASE_FORE = FORE_EDGE + CASE_R;
const SPINE_FACE = SPINE_OUTER - CASE_R;
export const JOINT_START = 6.72;
export const JOINT_END = 7.5;
const JOINT_DEPTH = 0.13;
const SHOULDER_INSET = 0.025;
const SPINE_CORNER = 0.24;
const SQUARE = 0.3;

export const PAGE_HALF_HEIGHT = HALF_HEIGHT - SQUARE;
export const PAGE_FORE = FORE_EDGE + SQUARE;
export const PAGE_SPINE = SPINE_FACE - CASE_R - 0.03;
export const PAGE_HALF_THICKNESS = BOARD_X - CASE_R - 0.004;

const WRAP_TOP = 356;
const WRAP_BOTTOM = 1568;
const PX_PER_CM = 53;
const BACK_LEFT = 36;
const FRONT_RIGHT = 1884;
const SPINE_LEFT = 874;
const SPINE_RIGHT = 1046;
const SPINE_CENTRE = (SPINE_LEFT + SPINE_RIGHT) * 0.5;
const SHOULDER_GAP = 6;
const TURN_IN: readonly [number, number] = [1903, 1590];

const ROLL_STEPS = 5;
const PAGE_STEPS = 40;

type Vec3 = [number, number, number];
type Px = readonly [number, number];

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth01 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : a;
};
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t)
];

class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly parts: number[] = [];
  readonly indices: number[] = [];

  vertex(p: Vec3, n: Vec3, px: Px, part = 0): number {
    const idx = this.positions.length / 3;
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(px[0] / ATLAS_W, 1 - px[1] / ATLAS_H);
    this.parts.push(part);
    return idx;
  }

  private posAt(i: number): Vec3 {
    const k = i * 3;
    return [this.positions[k]!, this.positions[k + 1]!, this.positions[k + 2]!];
  }

  triangles(a: number, c1: number, c2: number, d: number, outward: Vec3): void {
    const pa = this.posAt(a);
    const p1 = this.posAt(c1);
    const p2 = this.posAt(c2);
    const pd = this.posAt(d);
    let n = cross(sub(p1, pa), sub(p2, pa));
    if (dot(n, n) < 1e-14) n = cross(sub(p2, pa), sub(pd, pa));
    if (dot(n, outward) < 0) {
      this.indices.push(a, c2, c1, a, d, c2);
    } else {
      this.indices.push(a, c1, c2, a, c2, d);
    }
  }

  quad(
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    t0: Px,
    t1: Px,
    t2: Px,
    t3: Px,
    outward: Vec3,
    part = 0
  ): void {
    let n = unit(cross(sub(p1, p0), sub(p2, p0)));
    if (dot(n, outward) < 0) n = [-n[0], -n[1], -n[2]];
    const a = this.vertex(p0, n, t0, part);
    const c1 = this.vertex(p1, n, t1, part);
    const c2 = this.vertex(p2, n, t2, part);
    const d = this.vertex(p3, n, t3, part);
    this.triangles(a, c1, c2, d, outward);
  }

  toBufferGeometry(shiftZ = 0): THREE.BufferGeometry {
    const pos =
      shiftZ === 0
        ? this.positions
        : this.positions.map((val, idx) => (idx % 3 === 2 ? val + shiftZ : val));
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geom.setAttribute("aPart", new THREE.Float32BufferAttribute(this.parts, 1));
    geom.setIndex(this.indices);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }
}

const rowPx = (y: number): number => mix(WRAP_TOP, WRAP_BOTTOM, (HALF_HEIGHT - y) / (2 * HALF_HEIGHT));

interface CrossSection {
  readonly c: Vec3[];
  readonly t: Vec3[];
  readonly n: Vec3[];
  readonly s: number[];
  readonly u: number[];
  readonly faceFirst: number;
  readonly faceLast: number;
}

const buildCrossSection = (): CrossSection => {
  const half: Vec3[] = [];
  for (let k = 0; k <= 8; k += 1) {
    half.push([BOARD_X, 0, mix(CASE_FORE, JOINT_START, k / 8)]);
  }
  for (let k = 1; k <= 18; k += 1) {
    const t = k / 18;
    const dip = JOINT_DEPTH * 0.5 * (1 - Math.cos(2 * Math.PI * t)) + SHOULDER_INSET * smooth01(t);
    half.push([BOARD_X - dip, 0, mix(JOINT_START, JOINT_END, t)]);
  }
  const shoulderX = BOARD_X - SHOULDER_INSET;
  const cornerZ = SPINE_FACE - SPINE_CORNER;
  half.push([shoulderX, 0, cornerZ]);
  for (let k = 1; k <= 10; k += 1) {
    const a = (Math.PI * 0.5 * k) / 10;
    half.push([
      shoulderX - SPINE_CORNER + SPINE_CORNER * Math.cos(a),
      0,
      cornerZ + SPINE_CORNER * Math.sin(a)
    ]);
  }
  for (let k = 1; k <= 6; k += 1) {
    half.push([(shoulderX - SPINE_CORNER) * (1 - k / 6), 0, SPINE_FACE]);
  }

  const c: Vec3[] = [];
  for (let k = 0; k < half.length; k += 1) {
    const p = half[k]!;
    c.push([-p[0], 0, p[2]]);
  }
  for (let k = half.length - 2; k >= 0; k -= 1) {
    c.push(half[k]!);
  }

  const s: number[] = [0];
  for (let k = 1; k < c.length; k += 1) {
    const d = sub(c[k]!, c[k - 1]!);
    s.push(s[k - 1]! + Math.hypot(d[0], d[1], d[2]));
  }

  const t: Vec3[] = [];
  const n: Vec3[] = [];
  for (let k = 0; k < c.length; k += 1) {
    const prev = c[k > 0 ? k - 1 : k]!;
    const next = c[k + 1 < c.length ? k + 1 : k]!;
    const tang = unit(sub(next, prev));
    t.push(tang);
    n.push([-tang[2], 0, tang[0]]);
  }

  const flat = BOARD_X - SHOULDER_INSET - SPINE_CORNER;
  const faceFirst = half.length - 7;
  const faceLast = c.length - 1 - (half.length - 7);
  const shoulderBack = faceFirst - 10;
  const shoulderFront = faceLast + 10;
  const spinePx = (SPINE_RIGHT - SPINE_LEFT) / (2 * HALF_THICKNESS);
  const faceLeft = SPINE_CENTRE - flat * spinePx;
  const faceRight = SPINE_CENTRE + flat * spinePx;

  const u: number[] = [];
  for (let k = 0; k < c.length; k += 1) {
    if (k <= shoulderBack) {
      u.push(mix(BACK_LEFT, faceLeft - SHOULDER_GAP, s[k]! / s[shoulderBack]!));
    } else if (k < faceFirst) {
      u.push(
        mix(
          faceLeft - SHOULDER_GAP,
          faceLeft,
          (s[k]! - s[shoulderBack]!) / (s[faceFirst]! - s[shoulderBack]!)
        )
      );
    } else if (k <= faceLast) {
      u.push(SPINE_CENTRE + c[k]![0] * spinePx);
    } else if (k < shoulderFront) {
      u.push(
        mix(
          faceRight,
          faceRight + SHOULDER_GAP,
          (s[k]! - s[faceLast]!) / (s[shoulderFront]! - s[faceLast]!)
        )
      );
    } else {
      u.push(
        mix(
          faceRight + SHOULDER_GAP,
          FRONT_RIGHT,
          (s[k]! - s[shoulderFront]!) / (s[c.length - 1]! - s[shoulderFront]!)
        )
      );
    }
  }

  return { c, t, n, s, u, faceFirst, faceLast };
};

const curveAt = (
  cs: CrossSection,
  sVal: number
): { point: Vec3; tangent: Vec3; normal: Vec3 } => {
  const last = cs.c.length - 1;
  if (sVal <= 0) {
    return {
      tangent: cs.t[0]!,
      normal: cs.n[0]!,
      point: add(cs.c[0]!, scale(cs.t[0]!, sVal))
    };
  }
  if (sVal >= cs.s[last]!) {
    return {
      tangent: cs.t[last]!,
      normal: cs.n[last]!,
      point: add(cs.c[last]!, scale(cs.t[last]!, sVal - cs.s[last]!))
    };
  }
  let k = 0;
  while (k + 1 < last && cs.s[k + 1]! < sVal) k += 1;
  const f = (sVal - cs.s[k]!) / (cs.s[k + 1]! - cs.s[k]!);
  return {
    point: lerp3(cs.c[k]!, cs.c[k + 1]!, f),
    tangent: unit(lerp3(cs.t[k]!, cs.t[k + 1]!, f)),
    normal: unit(lerp3(cs.n[k]!, cs.n[k + 1]!, f))
  };
};

const curveU = (cs: CrossSection, sVal: number): number => {
  const last = cs.c.length - 1;
  if (sVal <= 0) return cs.u[0]!;
  if (sVal >= cs.s[last]!) return cs.u[last]!;
  let k = 0;
  while (k + 1 < last && cs.s[k + 1]! < sVal) k += 1;
  return mix(cs.u[k]!, cs.u[k + 1]!, (sVal - cs.s[k]!) / (cs.s[k + 1]! - cs.s[k]!));
};

// Computes signed hinge weight in [-1, +1] for any vertex on the case shell:
//  +1 on the front board (x > 0, z <= JOINT_START), blending smoothly to 0 across the French joint
//  -1 on the back board (x < 0, z <= JOINT_START), blending smoothly to 0 across the French joint
//   0 on the spine & shoulders (z >= JOINT_END)
const casePartWeight = (p: Vec3): number => {
  if (p[2] >= JOINT_END) return 0;
  const blend = smooth01((JOINT_END - p[2]) / (JOINT_END - JOINT_START));
  return p[0] >= 0 ? blend : -blend;
};

const rollOffset = (k: number): number =>
  CASE_R * (1 - Math.tan((Math.PI * 0.25) * (1 - k / ROLL_STEPS)));

const axisWithRolls = (lo: number, hi: number, interior: readonly number[]): number[] => {
  const out: number[] = [];
  for (let k = 0; k < ROLL_STEPS; k += 1) out.push(lo - CASE_R + rollOffset(k));
  for (let k = 0; k < interior.length; k += 1) out.push(interior[k]!);
  for (let k = ROLL_STEPS - 1; k >= 0; k -= 1) out.push(hi + CASE_R - rollOffset(k));
  return out;
};

const casePx = (cs: CrossSection, p: Vec3, fa: number, side: number): Px => {
  const s = p[0];
  const y = p[1];
  const w = p[2];
  const L = cs.s[cs.c.length - 1]!;
  const round = (CASE_R - w) * PX_PER_CM;
  if (fa === 2) return side > 0 ? [curveU(cs, s), rowPx(y)] : TURN_IN;
  if (fa === 1) {
    return [curveU(cs, s), side > 0 ? rowPx(HALF_HEIGHT) - round : rowPx(-HALF_HEIGHT) + round];
  }
  if (side < 0) return [curveU(cs, 0) - round, rowPx(y)];
  return [curveU(cs, L) + round, rowPx(y)];
};

const buildCaseShell = (b: MeshBuilder, cs: CrossSection): void => {
  const L = cs.s[cs.c.length - 1]!;
  const Y = CASE_HALF_HEIGHT;
  const samples = [
    axisWithRolls(0, L, cs.s),
    axisWithRolls(-Y, Y, [-Y, -Y * 0.5, 0, Y * 0.5, Y]),
    axisWithRolls(0, 0, [0])
  ];
  const lo: Vec3 = [-CASE_R, -Y - CASE_R, -CASE_R];
  const hi: Vec3 = [L + CASE_R, Y + CASE_R, CASE_R];
  const inLo: Vec3 = [0, -Y, 0];
  const inHi: Vec3 = [L, Y, 0];

  for (let fa = 0; fa < 3; fa += 1) {
    for (let side = -1; side <= 1; side += 2) {
      const ua = (fa + 1) % 3;
      const va = (fa + 2) % 3;
      const uSamples = samples[ua]!;
      const vSamples = samples[va]!;
      const base = b.positions.length / 3;
      const pc: Vec3 = [0, 0, 0];
      pc[fa] = side > 0 ? hi[fa]! : lo[fa]!;

      for (let i = 0; i < uSamples.length; i += 1) {
        for (let j = 0; j < vSamples.length; j += 1) {
          pc[ua] = uSamples[i]!;
          pc[va] = vSamples[j]!;
          const d: Vec3 = [
            pc[0] - clamp(pc[0], inLo[0], inHi[0]),
            pc[1] - clamp(pc[1], inLo[1], inHi[1]),
            pc[2] - clamp(pc[2], inLo[2], inHi[2])
          ];
          const len = Math.hypot(d[0], d[1], d[2]) || 1;
          const q: Vec3 = [
            pc[0] - d[0] + (d[0] / len) * CASE_R,
            pc[1] - d[1] + (d[1] / len) * CASE_R,
            pc[2] - d[2] + (d[2] / len) * CASE_R
          ];
          const { point, tangent, normal } = curveAt(cs, q[0]);
          const pos: Vec3 = add(add(point, scale(normal, q[2])), [0, q[1], 0]);
          const n = unit(
            add(add(scale(tangent, d[0] / len), [0, d[1] / len, 0]), scale(normal, d[2] / len))
          );
          b.vertex(pos, n, casePx(cs, [pc[0], pc[1], pc[2]], fa, side), casePartWeight(pos));
        }
      }

      const vLen = vSamples.length;
      for (let i = 0; i + 1 < uSamples.length; i += 1) {
        for (let j = 0; j + 1 < vLen; j += 1) {
          const k00 = base + i * vLen + j;
          const k01 = k00 + 1;
          const k10 = k00 + vLen;
          const k11 = k10 + 1;
          const outward: Vec3 = [
            b.normals[k00 * 3]! + b.normals[k11 * 3]!,
            b.normals[k00 * 3 + 1]! + b.normals[k11 * 3 + 1]!,
            b.normals[k00 * 3 + 2]! + b.normals[k11 * 3 + 2]!
          ];
          b.triangles(k00, k10, k11, k01, outward);
        }
      }
    }
  }
};

const pageHalfWidth = (cs: CrossSection, z: number): number => {
  let best = PAGE_HALF_THICKNESS;
  for (let k = cs.faceLast; k + 1 < cs.c.length; k += 1) {
    const a = sub(cs.c[k]!, scale(cs.n[k]!, CASE_R));
    const d = sub(cs.c[k + 1]!, scale(cs.n[k + 1]!, CASE_R));
    const z0 = Math.min(a[2], d[2]);
    const z1 = Math.max(a[2], d[2]);
    if (z < z0 || z > z1 || z1 - z0 < 1e-9) continue;
    const x = mix(a[0], d[0], (z - a[2]) / (d[2] - a[2]));
    best = Math.min(best, x - 0.004);
  }
  return Math.max(best, 0.05);
};

// Builds one independent half of the text block (front: x in [0, +w], or back: x in [-w, 0])
// including its striated head/tail/fore page edges, inner cream page face at x=0, outer face
// under the cover board, and half of the head/tail stitched endbands!
const buildTextBlockHalf = (
  b: MeshBuilder,
  cs: CrossSection,
  halfSign: 1 | -1
): void => {
  const h = PAGE_HALF_HEIGHT;
  const bend = JOINT_START - 0.15;
  const zs: number[] = [PAGE_FORE];
  for (let k = 1; k <= PAGE_STEPS; k += 1) {
    zs.push(mix(bend, PAGE_SPINE, (k - 1) / (PAGE_STEPS - 1)));
  }

  for (let k = 0; k < PAGE_STEPS; k += 1) {
    const z0 = zs[k]!;
    const z1 = zs[k + 1]!;
    const w0 = pageHalfWidth(cs, z0);
    const w1 = pageHalfWidth(cs, z1);
    const u0 = mix(1270, 640, (z0 - PAGE_FORE) / (PAGE_SPINE - PAGE_FORE));
    const u1 = mix(1270, 640, (z1 - PAGE_FORE) / (PAGE_SPINE - PAGE_FORE));
    const b0 = u0 + 640;
    const b1 = u1 + 640;

    // Map half thickness cleanly onto the upper or lower half of the page-edge atlas strip
    const xA0 = halfSign === 1 ? 0 : -w0;
    const xB0 = halfSign === 1 ? w0 : 0;
    const xA1 = halfSign === 1 ? 0 : -w1;
    const xB1 = halfSign === 1 ? w1 : 0;

    const vA0 = halfSign === 1 ? 100 : 100 - (60 * w0) / PAGE_HALF_THICKNESS;
    const vB0 = halfSign === 1 ? 100 + (60 * w0) / PAGE_HALF_THICKNESS : 100;
    const vA1 = halfSign === 1 ? 100 : 100 - (60 * w1) / PAGE_HALF_THICKNESS;
    const vB1 = halfSign === 1 ? 100 + (60 * w1) / PAGE_HALF_THICKNESS : 100;

    // Head (+Y)
    b.quad(
      [xA0, h, z0],
      [xB0, h, z0],
      [xB1, h, z1],
      [xA1, h, z1],
      [u0, vA0],
      [u0, vB0],
      [u1, vB1],
      [u1, vA1],
      [0, 1, 0]
    );
    // Tail (-Y)
    b.quad(
      [xA0, -h, z0],
      [xB0, -h, z0],
      [xB1, -h, z1],
      [xA1, -h, z1],
      [b0, vA0],
      [b0, vB0],
      [b1, vB1],
      [b1, vA1],
      [0, -1, 0]
    );
  }

  // Fore-edge (-Z)
  const wFore = pageHalfWidth(cs, PAGE_FORE);
  const fxA = halfSign === 1 ? 0 : -wFore;
  const fxB = halfSign === 1 ? wFore : 0;
  const fvA = halfSign === 1 ? 250 : 200;
  const fvB = halfSign === 1 ? 300 : 250;
  b.quad(
    [fxA, h, PAGE_FORE],
    [fxA, -h, PAGE_FORE],
    [fxB, -h, PAGE_FORE],
    [fxB, h, PAGE_FORE],
    [640, fvA],
    [1910, fvA],
    [1910, fvB],
    [640, fvB],
    [0, 0, -1]
  );

  // Inner parting page face (x = 0, visible when the two paper halves fan apart!)
  // Sample clean ivory paper region from top band of atlas (x=310..390, y=50..150)
  const paperPx0: Px = [310, 50];
  const paperPx1: Px = [390, 50];
  const paperPx2: Px = [390, 150];
  const paperPx3: Px = [310, 150];
  const innerNormal: Vec3 = [-halfSign, 0, 0];
  b.quad(
    [0, h, PAGE_FORE],
    [0, -h, PAGE_FORE],
    [0, -h, PAGE_SPINE],
    [0, h, PAGE_SPINE],
    paperPx0,
    paperPx3,
    paperPx2,
    paperPx1,
    innerNormal
  );

  // Outer page face (underneath the front/back cover board, visible when cover fans open!)
  const outerX = halfSign * PAGE_HALF_THICKNESS;
  const outerNormal: Vec3 = [halfSign, 0, 0];
  b.quad(
    [outerX, h, PAGE_FORE],
    [outerX, -h, PAGE_FORE],
    [outerX, -h, JOINT_START - 0.15],
    [outerX, h, JOINT_START - 0.15],
    paperPx0,
    paperPx3,
    paperPx2,
    paperPx1,
    outerNormal
  );

  // Stitched endbands (split cleanly per half so each half carries its own woven headband!)
  const steps = 6;
  const r = 0.11;
  const zc = PAGE_SPINE - r;
  const wBand = pageHalfWidth(cs, zc) * 0.97;
  const bxA = halfSign === 1 ? 0 : -wBand;
  const bxB = halfSign === 1 ? wBand : 0;
  const buA = halfSign === 1 ? 518 : 421;
  const buB = halfSign === 1 ? 616 : 518;
  for (let s = -1; s <= 1; s += 2) {
    const y0 = s * PAGE_HALF_HEIGHT;
    for (let k = 0; k < steps; k += 1) {
      const a0 = (Math.PI * k) / steps;
      const a1 = (Math.PI * (k + 1)) / steps;
      const c0y = y0 + s * r * Math.sin(a0);
      const c0z = zc - r * Math.cos(a0);
      const c1y = y0 + s * r * Math.sin(a1);
      const c1z = zc - r * Math.cos(a1);
      const py0 = 197 + (52 * k) / steps;
      const py1 = 197 + (52 * (k + 1)) / steps;
      const normal = unit([0, s * Math.sin((a0 + a1) * 0.5), -Math.cos((a0 + a1) * 0.5)]);
      b.quad(
        [bxA, c0y, c0z],
        [bxB, c0y, c0z],
        [bxB, c1y, c1z],
        [bxA, c1y, c1z],
        [buA, py0],
        [buB, py0],
        [buB, py1],
        [buA, py1],
        normal
      );
    }
  }
};

export interface SplitBookGeometries {
  /** Continuous rolled-edge cloth case shell with `aPart` French-joint hinge weights */
  readonly caseGeom: THREE.BufferGeometry;
  /** Front half of backed text block (x >= 0), shifted so origin is at the sewn spine hinge (0,0,PAGE_SPINE) */
  readonly frontPagesGeom: THREE.BufferGeometry;
  /** Back half of backed text block (x <= 0), shifted so origin is at the sewn spine hinge (0,0,PAGE_SPINE) */
  readonly backPagesGeom: THREE.BufferGeometry;
}

let cachedSplitGeoms: SplitBookGeometries | null = null;

export const getSplitBookGeometries = (): SplitBookGeometries => {
  if (cachedSplitGeoms) return cachedSplitGeoms;
  const cs = buildCrossSection();

  const caseBuilder = new MeshBuilder();
  buildCaseShell(caseBuilder, cs);

  const frontPagesBuilder = new MeshBuilder();
  buildTextBlockHalf(frontPagesBuilder, cs, 1);

  const backPagesBuilder = new MeshBuilder();
  buildTextBlockHalf(backPagesBuilder, cs, -1);

  cachedSplitGeoms = {
    caseGeom: caseBuilder.toBufferGeometry(0),
    // Shift by -PAGE_SPINE so the Three.js pivot group placed at z=+PAGE_SPINE rotates cleanly at the sewn spine!
    frontPagesGeom: frontPagesBuilder.toBufferGeometry(-PAGE_SPINE),
    backPagesGeom: backPagesBuilder.toBufferGeometry(-PAGE_SPINE)
  };
  return cachedSplitGeoms;
};

// ── Procedural shared surface maps (ported from press_book.c) ──────────────

const hash2 = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
};

const rand2 = (x: number, y: number, seed: number): number =>
  (hash2(x, y, seed) & 0xffffff) / 0xffffff;

const valueNoise = (x: number, y: number, seed: number): number => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let fx = x - xi;
  let fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = rand2(xi, yi, seed);
  const b = rand2(xi + 1, yi, seed);
  const c = rand2(xi, yi + 1, seed);
  const d = rand2(xi + 1, yi + 1, seed);
  return mix(mix(a, b, fx), mix(c, d, fx), fy);
};

const fbm = (x: number, y: number, octaves: number, seed: number): number => {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  let cx = x;
  let cy = y;
  for (let o = 0; o < octaves; o += 1) {
    sum += amp * valueNoise(cx, cy, seed + o * 101);
    total += amp;
    cx *= 2.03;
    cy *= 2.03;
    amp *= 0.5;
  }
  return sum / total;
};

const toByte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

const makeDataTex = (
  data: Uint8Array,
  width: number,
  height: number,
  repeat = false
): THREE.DataTexture => {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
};

export interface SharedBookMaps {
  readonly overlay: THREE.DataTexture;
  readonly bumpNone: THREE.DataTexture;
  readonly bumpBuckram: THREE.DataTexture;
  readonly bumpPaper: THREE.DataTexture;
  readonly bumpCardboard: THREE.DataTexture;
  readonly glitter: THREE.DataTexture;
}

let cachedSharedMaps: SharedBookMaps | null = null;

export const getSharedBookMaps = (): SharedBookMaps => {
  if (cachedSharedMaps) return cachedSharedMaps;

  const W = 960;
  const H = 800;
  const S = 2;

  const overlayData = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    const ay = y * S;
    for (let x = 0; x < W; x += 1) {
      const ax = x * S;
      let v = 128;
      if (ay >= 320) {
        v = 122 + (fbm(ax / 160, ay / 160, 3, 11) - 0.5) * 4;
        if (ax >= 1890 && ay >= 1580) v = 60;
      } else if (
        (ax >= 640 && ax < 1910 && ay >= 40 && ay < 160) ||
        (ax >= 640 && ax < 1910 && ay >= 200 && ay < 300)
      ) {
        const fore = ay >= 200;
        const across = fore ? ay - 200 : ay - 40;
        const span = fore ? 100 : 120;
        const sheet = Math.floor(across / 1.6);
        v = 118 + (rand2(sheet, fore ? 1 : 0, 31) - 0.5) * 10;
        v += (fbm(ax / 80, sheet * 0.3, 2, 7) - 0.5) * 6;
        const toBoard = Math.min(across, span - across);
        v -= 30 * Math.exp(-toBoard / 7);
      }
      const g = toByte(v);
      const off = (y * W + x) * 4;
      overlayData[off] = g;
      overlayData[off + 1] = g;
      overlayData[off + 2] = g;
      overlayData[off + 3] = 255;
    }
  }

  const makeRelief = (kind: "buckram" | "paper" | "cardboard"): THREE.DataTexture => {
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y += 1) {
      const ay = y * S;
      for (let x = 0; x < W; x += 1) {
        const ax = x * S;
        let v = 128;
        if (ay >= 320) {
          if (kind === "buckram") {
            const period = 4;
            const col = Math.floor(ax / period);
            const row = Math.floor(ay / period);
            const fx = (ax % period) / period;
            const fy = (ay % period) / period;
            const warpOver = (col + row) % 2 === 0;
            const warpW = 0.75 + 0.5 * fbm(col * 0.7, ay / 40, 2, 51);
            const weftW = 0.75 + 0.5 * fbm(ax / 40, row * 0.7, 2, 53);
            const warp = Math.pow(Math.sin(fx * Math.PI), 1 / warpW);
            const weft = Math.pow(Math.sin(fy * Math.PI), 1 / weftW);
            const thread = warpOver ? warp * 0.7 + weft * 0.3 : weft * 0.7 + warp * 0.3;
            const grain = (rand2(ax, ay, 59) - 0.5) * 10;
            v =
              118 +
              (thread - 0.5) * 18 +
              (rand2(col, row, 3) - 0.5) * 8 +
              grain +
              (fbm(ax / 90, ay / 90, 2, 57) - 0.5) * 10;
          } else if (kind === "paper") {
            v = 116 + (fbm(ax / 90, ay / 90, 4, 5) - 0.5) * 100;
          } else {
            const grain =
              (rand2(ax, ay, 9) - 0.5) * 14 + (fbm(ax / 6, ay / 40, 2, 13) - 0.5) * 12;
            let fibre = 0;
            const cx = Math.floor(ax / 48);
            const cy = Math.floor(ay / 48);
            if (rand2(cx, cy, 17) > 0.82) {
              const fx = ax - (cx * 48 + rand2(cx, cy, 19) * 48);
              const fy = ay - (cy * 48 + rand2(cx, cy, 23) * 48);
              const angle = rand2(cx, cy, 29) * Math.PI;
              const along = fx * Math.cos(angle) + fy * Math.sin(angle);
              const off = -fx * Math.sin(angle) + fy * Math.cos(angle);
              if (Math.abs(along) < 14 && Math.abs(off) < 1.1) fibre = -26;
            }
            v = 116 + grain + fibre;
          }
        }
        const g = toByte(v);
        const off = (y * W + x) * 4;
        data[off] = g;
        data[off + 1] = g;
        data[off + 2] = g;
        data[off + 3] = 255;
      }
    }
    return makeDataTex(data, W, H, false);
  };

  const noneData = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i += 1) {
    noneData[i * 4] = 128;
    noneData[i * 4 + 1] = 128;
    noneData[i * 4 + 2] = 128;
    noneData[i * 4 + 3] = 255;
  }

  const glitterData = new Uint8Array(100 * 100 * 4);
  for (let y = 0; y < 100; y += 1) {
    for (let x = 0; x < 100; x += 1) {
      const flake = rand2(Math.floor(x / 2), Math.floor(y / 2), 41);
      const v = flake > 0.86 ? 200 + rand2(x, y, 43) * 55 : 60 + flake * 110;
      const g = toByte(v);
      const off = (y * 100 + x) * 4;
      glitterData[off] = g;
      glitterData[off + 1] = g;
      glitterData[off + 2] = g;
      glitterData[off + 3] = 255;
    }
  }

  cachedSharedMaps = {
    overlay: makeDataTex(overlayData, W, H, false),
    bumpNone: makeDataTex(noneData, 16, 16, false),
    bumpBuckram: makeRelief("buckram"),
    bumpPaper: makeRelief("paper"),
    bumpCardboard: makeRelief("cardboard"),
    glitter: makeDataTex(glitterData, 100, 100, true)
  };
  return cachedSharedMaps;
};
