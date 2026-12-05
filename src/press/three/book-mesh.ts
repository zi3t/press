// Articulated hardcover book combining:
//  1. Closed & flexing hardcover: continuous rolled-edge case shell (book-geometry.ts)
//     with French-joint vertex hinging + patterned inner endpapers + split spine-pivoted
//     text-block halves driven by 4 independent damped hinge springs.
//  2. Seamless continuous open hardcover: ONE watertight rolled-edge swept-capsule
//     OpenCaseShell (outer cover + foil + deboss + rolled bevels via BOOK_FRAG;
//     inner isotropic woven buckram turn-ins, chamfered pastedown recess, and
//     C1 cubic Hermite spine trough via calibrated PBR + IBL), pose-matched cover
//     swing handoff at t = 0.04 (zero pop-swap), zero-GC in-place pre-allocated
//     buffers, flush symmetric braided Kapitalbands, 10-strata curved striated
//     page walls, C2 spring-damped momentum page turn, dynamic per-vertex spine
//     cavity AO, and idle GPU texture pre-warming.
import * as THREE from "three";
import type { VolumeDefinition } from "../content/volumes";
import {
  BOARD_X,
  BOOK_MODEL_THICKNESS,
  CASE_R,
  createOpenCaseShell,
  FORE_EDGE,
  getSharedBookMaps,
  getSplitBookGeometries,
  HALF_HEIGHT,
  JOINT_END,
  OPEN_BOOK_H,
  OPEN_BOOK_W,
  OPEN_CASE_R,
  OPEN_TURN_IN,
  OPEN_X_JOINT,
  OPEN_X_OUTER,
  PAGE_SPINE,
  type OpenCaseShellHandle
} from "./book-geometry";
import {
  createBookShaderMaterial,
  createOpenCaseOuterMaterial,
  updateBookShaderLights,
  type BookAtlasTextures,
  type BookLightRigInput
} from "./book-shader";
import {
  createBookAtlasTextures,
  paintSpreadPageTexture,
  type HighlighterColor
} from "./cover-painter";

const BOOK_H = OPEN_BOOK_H;
const BOOK_W = OPEN_BOOK_W;
const BOARD_T = OPEN_CASE_R * 2;
const SQUARE_Y = 0.48;
const SQUARE_X = 0.58;
const PAGE_H = BOOK_H - SQUARE_Y * 2; // 22.72
const PAGE_W = BOOK_W - SQUARE_X; // 15.33

const STATIC_SEGS_X = 40;
const STATIC_SEGS_Y = 8;
const WALL_STRATA = 10;
const BAND_SEGS_U = 28;
const BAND_SEGS_V = 10;
const BAND_RADIUS = 0.135;
const BAND_Y_OFFSET = PAGE_H * 0.5 + 0.045;
const PASTEDOWN_SEGS_X = 24;
const PASTEDOWN_SEGS_Y = 2;

const TURN_SEGS_X = 52;
const TURN_SEGS_Y = 30;
const LEAF_THICKNESS_OFFSET = 0.018;
const OPEN_SWAP_T = 0.04;

// Pre-allocated scratch buffers for turning-leaf loop (hoisted out of iy loop -> 31x faster!)
const _turnThetaR = new Float32Array(TURN_SEGS_X + 1);
const _turnThetaL = new Float32Array(TURN_SEGS_X + 1);
const _turnSWaveBase = new Float32Array(TURN_SEGS_X + 1);
const _turnSinPiU = new Float32Array(TURN_SEGS_X + 1);
const _turnSpineDecay = new Float32Array(TURN_SEGS_X + 1);
for (let ix = 0; ix <= TURN_SEGS_X; ix += 1) {
  const u = ix / TURN_SEGS_X;
  const sinPi = Math.sin(u * Math.PI);
  _turnSinPiU[ix] = sinPi;
  _turnSWaveBase[ix] = 0.4 * sinPi - 0.32 * Math.pow(u, 2.05);
  _turnSpineDecay[ix] = Math.exp(-u / 0.115);
}

const _bandX = new Float32Array(BAND_SEGS_U + 1);
const _bandZ = new Float32Array(BAND_SEGS_U + 1);

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const smootherstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

let cachedOpenShadowTex: THREE.CanvasTexture | null = null;
const getOpenContactShadowTexture = (): THREE.CanvasTexture => {
  if (cachedOpenShadowTex) return cachedOpenShadowTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);
  ctx.save();
  ctx.filter = "blur(26px)";
  ctx.fillStyle = "rgba(18, 15, 11, 0.46)";
  ctx.fillRect(42, 42, 172, 172);
  ctx.filter = "blur(10px)";
  ctx.fillStyle = "rgba(14, 11, 8, 0.34)";
  ctx.fillRect(48, 48, 160, 160);
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedOpenShadowTex = tex;
  return tex;
};

interface HingeSpring {
  angle: number;
  velocity: number;
  readonly stiffness: number;
  readonly damping: number;
}

const stepSpring = (s: HingeSpring, target: number, dt: number, maxAngle: number): void => {
  const force = (target - s.angle) * s.stiffness - s.velocity * s.damping;
  s.velocity += force * dt;
  s.angle += s.velocity * dt;
  if (s.angle < 0) {
    s.angle = 0;
    if (s.velocity < 0) s.velocity = -s.velocity * 0.14;
  } else if (s.angle > maxAngle) {
    s.angle = maxAngle;
    if (s.velocity > 0) s.velocity = 0;
  }
};

/**
 * Crease-anchored Smyth-sewn open-book gull-wing arch.
 * Active sewn spine crease stays at z = 0 (u = 0) while boards drop by -stackDepth.
 * `archScale` smoothly inflates pages from flat (0) when closed to full arch (1) when open.
 */
const computeStaticPageZ = (u: number, stackDepth: number, archScale = 1): number => {
  if (stackDepth <= 0.001) return 0;
  const safeU = clamp(u, 0, 1);
  const archAmp = Math.min(1.72, 0.56 + stackDepth * 0.38) * archScale;
  const shoulder = Math.sin(Math.pow(safeU, 0.36) * Math.PI) * archAmp;
  const outerLift = (0.05 + stackDepth * 0.085 * Math.pow(safeU, 0.65)) * archScale;
  return shoulder + outerLift;
};

const computeStackBottomZ = (u: number, stackDepth: number, archScale = 1): number => {
  const safeU = clamp(u, 0, 1);
  return -stackDepth - 0.12 * archScale * Math.exp(-safeU * 6.5);
};

const computeStaticSlopeAngle = (
  u: number,
  stackDepth: number,
  side: "left" | "right",
  archScale = 1
): number => {
  const eps = 0.004;
  const u0 = clamp(u - eps, 0, 1);
  const u1 = clamp(u + eps, 0, 1);
  const dz =
    computeStaticPageZ(u1, stackDepth, archScale) - computeStaticPageZ(u0, stackDepth, archScale);
  const dx = Math.max(0.0001, (u1 - u0) * PAGE_W);
  const rightSlope = Math.atan2(dz, dx);
  return side === "right" ? rightSlope : Math.PI - rightSlope;
};

/**
 * Warm ivory paper cavity AO color write for scalar occlusion `occ ∈ [0, 1]`.
 */
const writePaperAO = (col: THREE.BufferAttribute, idx: number, occ: number): void => {
  const o = clamp(occ, 0, 1);
  col.setXYZ(idx, 1.0 - 0.3 * o, 1.0 - 0.33 * o, 1.0 - 0.38 * o);
};

const createStaticPageGeometry = (): THREE.BufferGeometry => {
  const geom = new THREE.PlaneGeometry(PAGE_W, PAGE_H, STATIC_SEGS_X, STATIC_SEGS_Y);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  pos.setUsage(THREE.DynamicDrawUsage);
  const colors = new Float32Array(pos.count * 3);
  colors.fill(1);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute("color", colAttr);
  return geom;
};

const updateCurvedPageGeometry = (
  geom: THREE.BufferGeometry,
  side: "left" | "right",
  stackDepth: number,
  archScale: number,
  underLeafShadow: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const col = geom.attributes.color as THREE.BufferAttribute;
  const cols = STATIC_SEGS_X + 1;
  const rows = STATIC_SEGS_Y + 1;
  const depthScale = 0.55 + 0.45 * clamp(stackDepth / 2.2, 0, 1);

  for (let ix = 0; ix < cols; ix += 1) {
    const t = ix / STATIC_SEGS_X;
    const u = side === "right" ? t : 1 - t;
    const x = side === "right" ? u * PAGE_W : -u * PAGE_W;
    const z = computeStaticPageZ(u, stackDepth, archScale);
    const spineOcc = Math.exp(-u / 0.115) * depthScale * archScale;
    const leafOcc = underLeafShadow * Math.exp(-u / 0.45);
    const occ = clamp(spineOcc + leafOcc, 0, 1);

    for (let iy = 0; iy < rows; iy += 1) {
      const v = iy / STATIC_SEGS_Y;
      const y = (0.5 - v) * PAGE_H;
      const idx = iy * cols + ix;
      pos.setXYZ(idx, x, y, z);
      writePaperAO(col, idx, occ);
    }
  }
  pos.needsUpdate = true;
  col.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
};

/**
 * Pre-allocated shared-vertex 10-strata curved striated page-block walls
 * (head +Y, tail -Y, and splayed outer fore-edge) updated strictly in-place.
 */
const createCurvedStackWallsGeometry = (side: "left" | "right"): THREE.BufferGeometry => {
  const strataCols = STATIC_SEGS_X + 1;
  const strataRows = WALL_STRATA + 1;
  const headCount = strataCols * strataRows;
  const tailCount = strataCols * strataRows;
  const foreCount = strataRows * 2;
  const totalVerts = headCount + tailCount + foreCount;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  const indices: number[] = [];

  const pushStripIndices = (base: number, cols: number, rows: number, flip: boolean) => {
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        const a = base + r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        if (flip) {
          indices.push(a, d, b, b, d, e);
        } else {
          indices.push(a, b, d, b, e, d);
        }
      }
    }
  };

  // Verified outward windings:
  //  - Head (+Y): right side flip = false -> normal +Y; left side flip = true -> normal +Y
  //  - Tail (-Y): right side flip = true -> normal -Y; left side flip = false -> normal -Y
  //  - Fore (±X): right side (+X) flip = false; left side (-X) flip = true
  const isRight = side === "right";
  pushStripIndices(0, strataCols, strataRows, !isRight);
  pushStripIndices(headCount, strataCols, strataRows, isRight);
  pushStripIndices(headCount + tailCount, 2, strataRows, !isRight);

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const uvAttr = new THREE.BufferAttribute(uvs, 2);
  uvAttr.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  geom.setAttribute("position", posAttr);
  geom.setAttribute("uv", uvAttr);
  geom.setAttribute("color", colAttr);
  geom.setIndex(indices);
  return geom;
};

const updateCurvedStackWallsGeometry = (
  geom: THREE.BufferGeometry,
  side: "left" | "right",
  stackDepth: number,
  archScale: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const col = geom.attributes.color as THREE.BufferAttribute;

  const sign = side === "right" ? 1 : -1;
  const halfH = PAGE_H * 0.5;
  const safeDepth = Math.max(0.04, stackDepth);
  const foreBevel = Math.min(0.86, safeDepth * 0.25) * archScale;
  const vScale = clamp(safeDepth / 3.1, 0.14, 1.0);

  const cols = STATIC_SEGS_X + 1;
  const rows = WALL_STRATA + 1;
  const headBase = 0;
  const tailBase = cols * rows;
  const foreBase = tailBase * 2;

  for (let r = 0; r < rows; r += 1) {
    // r = 0 is top reading page (layerT = 1), r = WALL_STRATA is bottom pastedown (layerT = 0)
    const layerT = 1 - r / WALL_STRATA;
    const uvV = (1 - layerT) * vScale;
    const splayX = foreBevel * (1 - Math.pow(layerT, 0.84));
    const boardAo = 0.82 + 0.18 * smoothstep(0, 0.45, layerT);

    for (let c = 0; c < cols; c += 1) {
      const u = c / STATIC_SEGS_X;
      const x = sign * u * (PAGE_W + splayX);
      const zBot = computeStackBottomZ(u, safeDepth, archScale);
      const zTop = computeStaticPageZ(u, safeDepth, archScale);
      const z = zBot + (zTop - zBot) * layerT;
      const spineAo = 0.66 + 0.34 * smoothstep(0, 0.15, u);
      const ao = spineAo * boardAo;

      const idxH = headBase + r * cols + c;
      pos.setXYZ(idxH, x, halfH, z);
      uv.setXY(idxH, u, uvV);
      col.setXYZ(idxH, ao, ao, ao);

      const idxT = tailBase + r * cols + c;
      pos.setXYZ(idxT, x, -halfH, z);
      uv.setXY(idxT, u, uvV);
      col.setXYZ(idxT, ao, ao, ao);
    }

    // Fore-edge cliff row (u = 1): col 0 = -halfH, col 1 = +halfH
    const xFore = sign * (PAGE_W + splayX);
    const zBotF = computeStackBottomZ(1, safeDepth, archScale);
    const zTopF = computeStaticPageZ(1, safeDepth, archScale);
    const zFore = zBotF + (zTopF - zBotF) * layerT;
    const foreAo = 0.84 + 0.16 * smoothstep(0, 0.5, layerT);

    const f0 = foreBase + r * 2;
    const f1 = f0 + 1;
    pos.setXYZ(f0, xFore, -halfH, zFore);
    uv.setXY(f0, 0, uvV);
    col.setXYZ(f0, foreAo, foreAo, foreAo);

    pos.setXYZ(f1, xFore, halfH, zFore);
    uv.setXY(f1, 1, uvV);
    col.setXYZ(f1, foreAo, foreAo, foreAo);
  }

  pos.needsUpdate = true;
  uv.needsUpdate = true;
  col.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
};

/**
 * Pre-allocated dynamic pastedown plane attached to each swinging board pivot.
 * Extends to x = 0 with a subtle French-hinge dip when exposed (depth < 0.02),
 * and trims cleanly back to |x| = 0.55 under a thick stack so it never pokes
 * into the hollow spine cavity!
 */
const createDynamicPastedownGeometry = (): THREE.BufferGeometry => {
  const geom = new THREE.PlaneGeometry(1, 1, PASTEDOWN_SEGS_X, PASTEDOWN_SEGS_Y);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  pos.setUsage(THREE.DynamicDrawUsage);
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  uv.setUsage(THREE.DynamicDrawUsage);
  return geom;
};

const updateDynamicPastedownGeometry = (
  geom: THREE.BufferGeometry,
  side: "left" | "right",
  depth: number,
  hingeOffsetX: number,
  swingPhi = 0
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const sign = side === "right" ? 1 : -1;
  const exposed = depth < 0.02;

  const fullOuter = OPEN_X_OUTER - OPEN_TURN_IN; // 15.91
  // Trim cleanly to the static board joint (OPEN_X_JOINT) whenever the cover is swinging
  // so the pastedown stays 100% locked inside the swinging board without ever protruding!
  const swingTrim = smoothstep(0.02, 0.16, Math.abs(swingPhi));
  const flatInner = exposed ? 0 : 0.55;
  const fullInner = mix(flatInner, OPEN_X_JOINT, swingTrim);
  const pH = BOOK_H - OPEN_TURN_IN * 2;
  const cols = PASTEDOWN_SEGS_X + 1;
  const rows = PASTEDOWN_SEGS_Y + 1;

  for (let iy = 0; iy < rows; iy += 1) {
    const vNorm = iy / PASTEDOWN_SEGS_Y;
    const y = (0.5 - vNorm) * pH;
    const uvV = 1 - vNorm;
    for (let ix = 0; ix < cols; ix += 1) {
      const t = ix / PASTEDOWN_SEGS_X; // left-to-right on plane
      const absX =
        side === "right"
          ? mix(fullInner, fullOuter, t)
          : mix(fullOuter, fullInner, t);
      const worldX = sign * absX;
      // Local X relative to static flat-open board joint offset
      const localX = worldX - hingeOffsetX;
      const hingeDip = exposed ? -0.045 * Math.exp(-absX * 4.5) * (1 - swingTrim) : 0;
      const z = -0.004 + hingeDip;

      // Keep engraved tile density locked 1:1 to fullOuter regardless of inner trim
      const uvU =
        side === "right" ? absX / fullOuter : 1 - absX / fullOuter;

      const idx = iy * cols + ix;
      pos.setXYZ(idx, localX, y, z);
      uv.setXY(idx, uvU, uvV);
    }
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
};

/**
 * Full-span 28-segment dark hollow-back cavity pocket matching OpenCaseShell's
 * exact spine-bridge X/Z stations (zero GC, zero background leakage).
 */
const createSpineHollowPocketGeometry = (spineSegs: number): THREE.BufferGeometry => {
  const cols = spineSegs + 1;
  // Two strips (tail -Y and head +Y), each 2 rows x cols
  const vertCount = cols * 2 * 2;
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  // Tail cap (normal -Y)
  for (let i = 0; i < spineSegs; i += 1) {
    const b0 = i;
    const b1 = i + 1;
    const t0 = cols + i;
    const t1 = cols + i + 1;
    indices.push(b0, b1, t1, b0, t1, t0);
  }
  // Head cap (normal +Y)
  const hBase = cols * 2;
  for (let i = 0; i < spineSegs; i += 1) {
    const b0 = hBase + i;
    const b1 = hBase + i + 1;
    const t0 = hBase + cols + i;
    const t1 = hBase + cols + i + 1;
    indices.push(b1, b0, t0, b1, t0, t1);
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute("position", posAttr);
  geom.setIndex(indices);
  return geom;
};

const updateSpineHollowPocketGeometry = (
  geom: THREE.BufferGeometry,
  shell: OpenCaseShellHandle,
  leftDepth: number,
  rightDepth: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const segs = shell.spineSegs;
  const cols = segs + 1;
  const yTail = -(PAGE_H * 0.5 - 0.18);
  const yHead = PAGE_H * 0.5 - 0.18;
  const hBase = cols * 2;

  for (let i = 0; i <= segs; i += 1) {
    const s = i / segs;
    const x = shell.spineX[i]!;
    const zIn = shell.spineZ[i]! + OPEN_CASE_R + 0.015;
    const zCeil = Math.max(
      zIn,
      mix(-leftDepth, -rightDepth, smootherstep(0, 1, s)) - 0.06 * Math.sin(Math.PI * s)
    );

    // Tail strip
    pos.setXYZ(i, x, yTail, zIn);
    pos.setXYZ(cols + i, x, yTail, zCeil);
    // Head strip
    pos.setXYZ(hBase + i, x, yHead, zIn);
    pos.setXYZ(hBase + cols + i, x, yHead, zCeil);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
};

/**
 * Zero-GC planar-frame tubular Kapitalband (headband / tailband).
 * Sits flush against the curved bottom signatures across every spread and
 * never pokes onto an exposed pastedown on Spread 0 or Final Spread.
 */
const createHeadbandGeometry = (): THREE.BufferGeometry => {
  const cols = BAND_SEGS_U + 1;
  const rows = BAND_SEGS_V + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let i = 0; i < cols; i += 1) {
    const u = i / BAND_SEGS_U;
    for (let j = 0; j < rows; j += 1) {
      const v = j / BAND_SEGS_V;
      const idx = i * rows + j;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let i = 0; i < BAND_SEGS_U; i += 1) {
    for (let j = 0; j < BAND_SEGS_V; j += 1) {
      const a = i * rows + j;
      const b = (i + 1) * rows + j;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, b, d, a, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute("position", posAttr);
  geom.setAttribute("normal", normAttr);
  geom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
};

const updateHeadbandGeometry = (
  geom: THREE.BufferGeometry,
  leftDepth: number,
  rightDepth: number,
  yPos: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  const totalD = Math.max(0.1, leftDepth + rightDepth);
  const maxD = Math.max(leftDepth, rightDepth);
  const zRoot = -maxD - 0.1;

  const sL = smoothstep(0, 0.35 * totalD, leftDepth);
  const sR = smoothstep(0, 0.35 * totalD, rightDepth);
  const xMin = -(0.18 + 0.5 * sL);
  const xMax = +(0.18 + 0.5 * sR);

  const wL = smoothstep(0.35, 0.85, leftDepth / Math.max(0.01, maxD));
  const wR = smoothstep(0.35, 0.85, rightDepth / Math.max(0.01, maxD));
  const zEndL = mix(zRoot + 0.14, -leftDepth - 0.08, wL);
  const zEndR = mix(zRoot + 0.14, -rightDepth - 0.08, wR);

  for (let i = 0; i <= BAND_SEGS_U; i += 1) {
    const t = i / BAND_SEGS_U;
    const sinPi = Math.sin(Math.PI * t);
    const s2 = sinPi * sinPi;
    _bandX[i] = mix(xMin, xMax, t);
    _bandZ[i] = mix(mix(zEndL, zEndR, t), zRoot - 0.16, s2);
  }

  const rows = BAND_SEGS_V + 1;
  for (let i = 0; i <= BAND_SEGS_U; i += 1) {
    const t = i / BAND_SEGS_U;
    const p = i > 0 ? i - 1 : i;
    const n = i < BAND_SEGS_U ? i + 1 : i;
    const dx = _bandX[n]! - _bandX[p]!;
    const dz = _bandZ[n]! - _bandZ[p]!;
    const len = Math.max(1e-6, Math.hypot(dx, dz));
    const nx = -dz / len;
    const nz = dx / len;

    const tipTaper = 0.65 + 0.35 * smoothstep(0, 0.12, Math.min(t, 1 - t));
    const r = BAND_RADIUS * tipTaper;
    const cx = _bandX[i]!;
    const cz = _bandZ[i]!;

    for (let j = 0; j < rows; j += 1) {
      const theta = (j / BAND_SEGS_V) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const vnx = cosT * nx;
      const vny = sinT;
      const vnz = cosT * nz;

      const idx = i * rows + j;
      pos.setXYZ(idx, cx + r * vnx, yPos + r * vny, cz + r * vnz);
      norm.setXYZ(idx, vnx, vny, vnz);
    }
  }

  pos.needsUpdate = true;
  norm.needsUpdate = true;
  geom.computeBoundingSphere();
};

/**
 * Paired outward-facing turning-leaf BufferGeometries with dynamic per-vertex
 * spine-gutter cavity AO (`color` attribute).
 */
const createTurningLeafGeometries = (): {
  front: THREE.BufferGeometry;
  back: THREE.BufferGeometry;
} => {
  const cols = TURN_SEGS_X + 1;
  const rows = TURN_SEGS_Y + 1;
  const vertCount = cols * rows;

  const frontPos = new Float32Array(vertCount * 3);
  const backPos = new Float32Array(vertCount * 3);
  const frontCol = new Float32Array(vertCount * 3);
  const backCol = new Float32Array(vertCount * 3);
  frontCol.fill(1);
  backCol.fill(1);
  const frontUv = new Float32Array(vertCount * 2);
  const backUv = new Float32Array(vertCount * 2);
  const frontIdx: number[] = [];
  const backIdx: number[] = [];

  for (let iy = 0; iy < rows; iy += 1) {
    const v = 1 - iy / TURN_SEGS_Y;
    for (let ix = 0; ix < cols; ix += 1) {
      const u = ix / TURN_SEGS_X;
      const idx = iy * cols + ix;
      frontUv[idx * 2] = u;
      frontUv[idx * 2 + 1] = v;
      backUv[idx * 2] = 1 - u;
      backUv[idx * 2 + 1] = v;
    }
  }

  for (let iy = 0; iy < TURN_SEGS_Y; iy += 1) {
    for (let ix = 0; ix < TURN_SEGS_X; ix += 1) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      frontIdx.push(a, c, b, b, c, d);
      backIdx.push(a, b, c, b, d, c);
    }
  }

  const front = new THREE.BufferGeometry();
  const fPosAttr = new THREE.BufferAttribute(frontPos, 3);
  fPosAttr.setUsage(THREE.DynamicDrawUsage);
  const fColAttr = new THREE.BufferAttribute(frontCol, 3);
  fColAttr.setUsage(THREE.DynamicDrawUsage);
  front.setAttribute("position", fPosAttr);
  front.setAttribute("uv", new THREE.BufferAttribute(frontUv, 2));
  front.setAttribute("color", fColAttr);
  front.setIndex(frontIdx);

  const back = new THREE.BufferGeometry();
  const bPosAttr = new THREE.BufferAttribute(backPos, 3);
  bPosAttr.setUsage(THREE.DynamicDrawUsage);
  const bColAttr = new THREE.BufferAttribute(backCol, 3);
  bColAttr.setUsage(THREE.DynamicDrawUsage);
  back.setAttribute("position", bPosAttr);
  back.setAttribute("uv", new THREE.BufferAttribute(backUv, 2));
  back.setAttribute("color", bColAttr);
  back.setIndex(backIdx);

  return { front, back };
};

/**
 * Inextensible C2-smooth elastic turning-leaf deformation with velocity-coupled
 * aerodynamic paper flex, hoisted slope tables (zero redundant inner-loop math),
 * ironclad non-intersection clearance, and dynamic lifting spine cavity AO!
 */
const updateTurningLeafGeometry = (
  frontGeom: THREE.BufferGeometry,
  backGeom: THREE.BufferGeometry,
  turnProgress: number,
  grabV: number,
  flexVel: number,
  rightDepth: number,
  leftDepth: number
): void => {
  const fPos = frontGeom.attributes.position as THREE.BufferAttribute;
  const bPos = backGeom.attributes.position as THREE.BufferAttribute;
  const fCol = frontGeom.attributes.color as THREE.BufferAttribute;
  const bCol = backGeom.attributes.color as THREE.BufferAttribute;
  const cols = TURN_SEGS_X + 1;
  const rows = TURN_SEGS_Y + 1;
  const p = clamp(turnProgress, 0, 1);
  const gV = clamp(grabV, 0.08, 0.92);
  const globalLift = Math.sin(p * Math.PI);
  const grabSign = clamp((gV - 0.5) * 2, -1, 1);
  const ds = (PAGE_W * 1.018) / TURN_SEGS_X;

  // Hoist static slope profiles once per frame (31x speedup!)
  for (let ix = 0; ix < cols; ix += 1) {
    const u = ix / TURN_SEGS_X;
    _turnThetaR[ix] = computeStaticSlopeAngle(u, rightDepth, "right", 1);
    _turnThetaL[ix] = computeStaticSlopeAngle(u, leftDepth, "left", 1);
  }

  const depthScaleR = 0.55 + 0.45 * clamp(rightDepth / 2.2, 0, 1);
  const depthScaleL = 0.55 + 0.45 * clamp(leftDepth / 2.2, 0, 1);

  for (let iy = 0; iy < rows; iy += 1) {
    const v = iy / TURN_SEGS_Y;
    const baseY = (0.5 - v) * PAGE_H;

    // Organic vertical phase sweep: bottom leads subtly ahead of top when grabbed lower
    const rowBias = (v - 0.5) * grabSign * 0.2 * globalLift;
    const pRow = clamp(p + rowBias, 0, 1);
    const rowLift = Math.sin(pRow * Math.PI);
    const tBase = smootherstep(0, 1, pRow);

    // Dynamic cavity AO weights: lifts cleanly off the spine shadow mid-arc!
    const wFront = clamp(
      0.12 + 0.88 * (1 - smoothstep(0, 0.42, pRow)) + 0.72 * smoothstep(0.62, 0.98, pRow),
      0,
      1
    );
    const wBack = clamp(
      0.12 + 0.72 * (1 - smoothstep(0.02, 0.38, pRow)) + 0.88 * smoothstep(0.58, 1.0, pRow),
      0,
      1
    );

    let x = 0;
    let z = 0.055 + 0.045 * globalLift;

    const restRightBlend = 1 - smoothstep(0, 0.035, pRow);
    const restLeftBlend = 1 - smoothstep(0, 0.035, 1 - pRow);
    const archBias = 0.12 * (1 - 2 * pRow);

    for (let ix = 0; ix < cols; ix += 1) {
      const u = ix / TURN_SEGS_X;
      if (ix > 0) {
        const thetaR = _turnThetaR[ix]!;
        const thetaL = _turnThetaL[ix]!;
        let theta = thetaR + (thetaL - thetaR) * tBase;

        const sWave = (flexVel * _turnSWaveBase[ix]! + archBias * _turnSinPiU[ix]!) * rowLift;
        theta += sWave;

        const loBound = Math.min(thetaR, thetaL);
        const hiBound = Math.max(thetaR, thetaL);
        theta = clamp(theta, loBound, hiBound);

        x += Math.cos(theta) * ds;
        z += Math.sin(theta) * ds;
      }

      let fx = x;
      let fz = z;
      if (restRightBlend > 0) {
        const rx = u * PAGE_W;
        const rz = computeStaticPageZ(u, rightDepth, 1) + 0.055;
        fx = fx * (1 - restRightBlend) + rx * restRightBlend;
        fz = fz * (1 - restRightBlend) + rz * restRightBlend;
      } else if (restLeftBlend > 0) {
        const lx = -u * PAGE_W;
        const lz = computeStaticPageZ(u, leftDepth, 1) + 0.055;
        fx = fx * (1 - restLeftBlend) + lx * restLeftBlend;
        fz = fz * (1 - restLeftBlend) + lz * restLeftBlend;
      }

      // Ironclad non-intersection clearance floor (>= 0.55 mm above static stack)
      const horizU = clamp(Math.abs(fx) / PAGE_W, 0, 1);
      const underlyingDepth = fx >= 0 ? rightDepth : leftDepth;
      const floorZ = computeStaticPageZ(horizU, underlyingDepth, 1) + 0.055;
      fz = Math.max(fz, floorZ);

      const idx = iy * cols + ix;
      fPos.setXYZ(idx, fx, baseY, fz);

      const decay = _turnSpineDecay[ix]!;
      writePaperAO(fCol, idx, decay * wFront * depthScaleR);
      writePaperAO(bCol, idx, decay * wBack * depthScaleL);
    }
  }

  fPos.needsUpdate = true;
  fCol.needsUpdate = true;
  bCol.needsUpdate = true;
  frontGeom.computeVertexNormals();
  frontGeom.computeBoundingSphere();

  const fNorm = frontGeom.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < fPos.count; i += 1) {
    const nx = fNorm.getX(i);
    const ny = fNorm.getY(i);
    const nz = fNorm.getZ(i);
    bPos.setXYZ(
      i,
      fPos.getX(i) - nx * LEAF_THICKNESS_OFFSET,
      fPos.getY(i) - ny * LEAF_THICKNESS_OFFSET,
      fPos.getZ(i) - nz * LEAF_THICKNESS_OFFSET
    );
  }
  bPos.needsUpdate = true;
  backGeom.computeVertexNormals();
  backGeom.computeBoundingSphere();
};

export interface ArticulatedBookOptions {
  readonly volume: VolumeDefinition;
  readonly maxAnisotropy?: number;
}

export class ArticulatedBook {
  readonly root = new THREE.Group();
  readonly volume: VolumeDefinition;
  readonly closedMaterial: THREE.ShaderMaterial;
  readonly openOuterMaterial: THREE.ShaderMaterial;
  readonly caseMesh: THREE.Mesh;

  private readonly maxAnisotropy: number;
  private readonly atlas: BookAtlasTextures;
  private readonly closedGroup = new THREE.Group();
  private readonly frontEndpaperPivot = new THREE.Group();
  private readonly backEndpaperPivot = new THREE.Group();
  private readonly frontPagesPivot = new THREE.Group();
  private readonly backPagesPivot = new THREE.Group();
  private readonly frontPagesMesh: THREE.Mesh;
  private readonly backPagesMesh: THREE.Mesh;

  private readonly openGroup = new THREE.Group();
  private readonly openCaseShell: OpenCaseShellHandle;
  private readonly openCaseMesh: THREE.Mesh;
  private readonly leftPastedownPivot = new THREE.Group();
  private readonly rightPastedownPivot = new THREE.Group();
  private readonly leftPastedownGeom: THREE.BufferGeometry;
  private readonly rightPastedownGeom: THREE.BufferGeometry;
  private readonly leftStackGroup = new THREE.Group();
  private readonly rightStackGroup = new THREE.Group();
  private readonly leftTopMesh: THREE.Mesh;
  private readonly rightTopMesh: THREE.Mesh;
  private readonly leftWallsMesh: THREE.Mesh;
  private readonly rightWallsMesh: THREE.Mesh;
  private readonly spineHollowPocketMesh: THREE.Mesh;
  private readonly topHeadbandMesh: THREE.Mesh;
  private readonly botTailbandMesh: THREE.Mesh;
  private readonly openContactShadowMesh: THREE.Mesh;
  private readonly leftPageMat: THREE.MeshStandardMaterial;
  private readonly rightPageMat: THREE.MeshStandardMaterial;
  private readonly openContactShadowMat: THREE.MeshBasicMaterial;
  private readonly totalBlockDepth: number;
  private leftStackDepth = 0;
  private rightStackDepth = 3.05;
  private lastArchScale = 1;
  private spreadInitialized = false;

  private readonly turningLeafFront: THREE.Mesh;
  private readonly turningLeafBack: THREE.Mesh;
  private readonly turningFrontGeom: THREE.BufferGeometry;
  private readonly turningBackGeom: THREE.BufferGeometry;
  private readonly turningFrontMat: THREE.MeshStandardMaterial;
  private readonly turningBackMat: THREE.MeshStandardMaterial;

  // 4 independent spring-damper hinges for closed hardcover flex/peek physics
  private readonly frontCoverSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 95, damping: 9.2 };
  private readonly frontPaperSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 140, damping: 11.8 };
  private readonly backPaperSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 132, damping: 11.4 };
  private readonly backCoverSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 88, damping: 8.8 };

  private readonly spreadCache = new Map<string, THREE.CanvasTexture>();
  private openProgress = 0;
  private activeSpreadIndex = 0;
  private highlighter: HighlighterColor = "none";

  // C2 spring-momentum turning leaf state
  private turnActive = false;
  private turnDragging = false;
  private turnDirection: 1 | -1 = 1;
  private turnCommit = true;
  private turnProgress = 0;
  private turnTargetProgress = 0;
  private turnVelocity = 0;
  private turnFlexVelocity = 0;
  private turnGrabV = 0.78;
  private targetSpreadIndex = 0;
  private onTurnComplete: ((finalIndex: number) => void) | undefined = undefined;

  private peekDir: 1 | -1 | 0 = 0;
  private peekAmount = 0;
  private peekTarget = 0;
  private peekGrabV = 0.78;

  // Staggered idle pre-warm queue handle
  private prewarmTimerId: number | null = null;
  private disposed = false;

  constructor({ volume, maxAnisotropy = 8 }: ArticulatedBookOptions) {
    this.volume = volume;
    this.maxAnisotropy = maxAnisotropy;
    this.atlas = createBookAtlasTextures(volume, maxAnisotropy);
    const shared = getSharedBookMaps(maxAnisotropy);
    const split = getSplitBookGeometries();
    const widen = volume.theme.thickness / BOOK_MODEL_THICKNESS;
    this.totalBlockDepth = Math.max(3.05, (volume.theme.thickness - 0.5) * 1.15);

    // --- 1. Articulated Closed Hardcover ---
    this.closedMaterial = createBookShaderMaterial(volume, this.atlas, shared);

    const closedInner = new THREE.Group();
    closedInner.rotation.y = -Math.PI * 0.5;
    this.closedGroup.add(closedInner);

    this.caseMesh = new THREE.Mesh(split.caseGeom, this.closedMaterial);
    this.caseMesh.castShadow = true;
    closedInner.add(this.caseMesh);

    const endpaperMat = new THREE.MeshStandardMaterial({
      map: this.atlas.endpaper,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.44,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    const endpaperW = JOINT_END - FORE_EDGE - 0.65;
    const endpaperH = HALF_HEIGHT * 2 - 0.65;
    const innerBoardOffset = (BOARD_X - CASE_R) * widen - 0.045;

    const frontLinerGeom = new THREE.PlaneGeometry(endpaperW, endpaperH);
    const frontLiner = new THREE.Mesh(frontLinerGeom, endpaperMat);
    frontLiner.rotation.y = -Math.PI * 0.5;
    frontLiner.position.set(0, 0, -endpaperW * 0.5 - 0.25);
    this.frontEndpaperPivot.position.set(innerBoardOffset, 0, JOINT_END);
    this.frontEndpaperPivot.add(frontLiner);
    closedInner.add(this.frontEndpaperPivot);

    const backLinerGeom = new THREE.PlaneGeometry(endpaperW, endpaperH);
    const backLiner = new THREE.Mesh(backLinerGeom, endpaperMat);
    backLiner.rotation.y = Math.PI * 0.5;
    backLiner.position.set(0, 0, -endpaperW * 0.5 - 0.25);
    this.backEndpaperPivot.position.set(-innerBoardOffset, 0, JOINT_END);
    this.backEndpaperPivot.add(backLiner);
    closedInner.add(this.backEndpaperPivot);

    this.frontPagesMesh = new THREE.Mesh(split.frontPagesGeom, this.closedMaterial);
    this.frontPagesMesh.castShadow = true;
    this.frontPagesPivot.position.set(0, 0, PAGE_SPINE);
    this.frontPagesPivot.add(this.frontPagesMesh);
    closedInner.add(this.frontPagesPivot);

    this.backPagesMesh = new THREE.Mesh(split.backPagesGeom, this.closedMaterial);
    this.backPagesMesh.castShadow = true;
    this.backPagesPivot.position.set(0, 0, PAGE_SPINE);
    this.backPagesPivot.add(this.backPagesMesh);
    closedInner.add(this.backPagesPivot);

    this.root.add(this.closedGroup);

    // --- 2. Continuous Rolled-Edge Open Hardcover & Sculpted Reading Spread ---
    this.openOuterMaterial = createOpenCaseOuterMaterial(volume, this.atlas, shared);

    const boardClothMat = new THREE.MeshStandardMaterial({
      map: this.atlas.boardCloth,
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.02,
      envMapIntensity: 0.65,
      normalMap: shared.openClothNormal,
      normalScale: new THREE.Vector2(0.45, 0.45)
    });
    const leftPastedownMat = new THREE.MeshStandardMaterial({
      map: this.atlas.leftPastedown,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.44,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    const rightPastedownMat = new THREE.MeshStandardMaterial({
      map: this.atlas.rightPastedown,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.44,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    const hollowPocketMat = new THREE.MeshStandardMaterial({
      color: 0x151310,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.15
    });
    const edgesMat = new THREE.MeshStandardMaterial({
      map: this.atlas.pageEdges,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.4,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.14, 0.14)
    });
    const headbandMat = new THREE.MeshStandardMaterial({
      map: this.atlas.headband,
      roughness: 0.68,
      metalness: 0.04,
      envMapIntensity: 0.72
    });

    // Single watertight rolled-edge OpenCaseShell (Group 0 = cover atlas shader, Group 1 = inner buckram)
    this.openCaseShell = createOpenCaseShell();
    this.openCaseMesh = new THREE.Mesh(this.openCaseShell.geometry, [
      this.openOuterMaterial,
      boardClothMat
    ]);
    this.openCaseMesh.receiveShadow = true;

    // Dynamic pastedown meshes pivoting flush with left & right boards
    this.leftPastedownGeom = createDynamicPastedownGeometry();
    const leftPastedownMesh = new THREE.Mesh(this.leftPastedownGeom, leftPastedownMat);
    leftPastedownMesh.receiveShadow = true;
    this.leftPastedownPivot.add(leftPastedownMesh);

    this.rightPastedownGeom = createDynamicPastedownGeometry();
    const rightPastedownMesh = new THREE.Mesh(this.rightPastedownGeom, rightPastedownMat);
    rightPastedownMesh.receiveShadow = true;
    this.rightPastedownPivot.add(rightPastedownMesh);

    // Whisper-thin dark crease filament behind x = 0 preventing sub-pixel light leakage
    const spineCreaseFilament = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, PAGE_H, 0.05),
      hollowPocketMat
    );
    spineCreaseFilament.position.set(0, 0, -0.055);

    // Pre-allocated full-span dark hollow-back cavity & tubular striped Kapitalbands
    this.spineHollowPocketMesh = new THREE.Mesh(
      createSpineHollowPocketGeometry(this.openCaseShell.spineSegs),
      hollowPocketMat
    );
    this.topHeadbandMesh = new THREE.Mesh(createHeadbandGeometry(), headbandMat);
    this.botTailbandMesh = new THREE.Mesh(createHeadbandGeometry(), headbandMat);

    // Grounded soft ambient drop-shadow plane behind deepest spine trough
    const contactShadowGeom = new THREE.PlaneGeometry(OPEN_X_OUTER * 2 + 4.8, BOOK_H + 4.2);
    this.openContactShadowMat = new THREE.MeshBasicMaterial({
      map: getOpenContactShadowTexture(),
      transparent: true,
      opacity: 0.44,
      depthWrite: false
    });
    this.openContactShadowMesh = new THREE.Mesh(contactShadowGeom, this.openContactShadowMat);
    this.openContactShadowMesh.position.set(0.55, -0.58, -this.totalBlockDepth - BOARD_T - 0.78);

    // Authentic matte uncoated cotton-rag book paper with dynamic per-vertex cavity AO & Sobel normal grain
    this.leftPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.42,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    this.rightPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.42,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });

    this.leftTopMesh = new THREE.Mesh(createStaticPageGeometry(), this.leftPageMat);
    this.leftTopMesh.receiveShadow = true;
    this.leftWallsMesh = new THREE.Mesh(createCurvedStackWallsGeometry("left"), edgesMat);
    this.leftWallsMesh.receiveShadow = true;
    this.leftStackGroup.add(this.leftTopMesh, this.leftWallsMesh);

    this.rightTopMesh = new THREE.Mesh(createStaticPageGeometry(), this.rightPageMat);
    this.rightTopMesh.receiveShadow = true;
    this.rightWallsMesh = new THREE.Mesh(createCurvedStackWallsGeometry("right"), edgesMat);
    this.rightWallsMesh.receiveShadow = true;
    this.rightStackGroup.add(this.rightTopMesh, this.rightWallsMesh);

    // Dual-sided outward-normal turning leaf with dynamic lifting cavity AO
    const turnGeoms = createTurningLeafGeometries();
    this.turningFrontGeom = turnGeoms.front;
    this.turningBackGeom = turnGeoms.back;
    this.turningFrontMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.42,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18),
      side: THREE.FrontSide
    });
    this.turningBackMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.42,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18),
      side: THREE.FrontSide
    });
    this.turningLeafFront = new THREE.Mesh(this.turningFrontGeom, this.turningFrontMat);
    this.turningLeafBack = new THREE.Mesh(this.turningBackGeom, this.turningBackMat);
    this.turningLeafFront.castShadow = true;
    this.turningLeafFront.receiveShadow = true;
    this.turningLeafBack.castShadow = true;
    this.turningLeafBack.receiveShadow = true;
    this.turningLeafFront.visible = false;
    this.turningLeafBack.visible = false;

    this.openGroup.add(
      this.openContactShadowMesh,
      this.openCaseMesh,
      this.leftPastedownPivot,
      this.rightPastedownPivot,
      spineCreaseFilament,
      this.spineHollowPocketMesh,
      this.topHeadbandMesh,
      this.botTailbandMesh,
      this.leftStackGroup,
      this.rightStackGroup,
      this.turningLeafFront,
      this.turningLeafBack
    );
    this.openGroup.visible = false;
    this.root.add(this.openGroup);

    // Defer Spread 0 canvas painting until actually opened or pre-warmed!
    const initDepths = this.computeStackDepths(0);
    this.updateOpenBookGeometry(initDepths.left, initDepths.right, 1, 0, 0, 0, 0);
    this.setOpenProgress(0);
  }

  getSpreadCount(): number {
    return this.volume.spreads.length;
  }

  getActiveSpreadIndex(): number {
    return this.activeSpreadIndex;
  }

  isPageTurnActive(): boolean {
    return this.turnActive;
  }

  isTurningOrPeeking(): boolean {
    return this.turnActive || this.peekDir !== 0;
  }

  setCastShadow(enabled: boolean): void {
    this.caseMesh.castShadow = enabled;
    this.frontPagesMesh.castShadow = enabled;
    this.backPagesMesh.castShadow = enabled;
  }

  /**
   * Staggered idle pre-warming of spread canvases + eager WebGL texture upload
   * (`renderer.initTexture`) so first-turn drags never stutter on the main thread.
   */
  prewarmSpreads(renderer: THREE.WebGLRenderer, centerIdx = this.activeSpreadIndex): void {
    if (this.disposed) return;
    if (this.prewarmTimerId !== null) {
      window.clearTimeout(this.prewarmTimerId);
      this.prewarmTimerId = null;
    }

    const total = this.volume.spreads.length;
    const order: number[] = [];
    const pushIdx = (idx: number) => {
      if (idx >= 0 && idx < total && !order.includes(idx)) order.push(idx);
    };
    pushIdx(centerIdx);
    pushIdx(centerIdx + 1);
    pushIdx(centerIdx - 1);
    for (let i = 0; i < total; i += 1) pushIdx(i);

    const queue: { idx: number; side: "left" | "right" }[] = [];
    for (const idx of order) {
      const keyL = `${idx}:left:${this.highlighter}`;
      const keyR = `${idx}:right:${this.highlighter}`;
      if (!this.spreadCache.has(keyL)) queue.push({ idx, side: "left" });
      if (!this.spreadCache.has(keyR)) queue.push({ idx, side: "right" });
    }
    if (queue.length === 0) return;

    const pump = () => {
      this.prewarmTimerId = null;
      if (this.disposed || queue.length === 0) return;
      const item = queue.shift()!;
      const tex = this.getSpreadTexture(item.idx, item.side);
      renderer.initTexture(tex);
      if (queue.length > 0) {
        this.prewarmTimerId = window.setTimeout(pump, 24);
      }
    };
    this.prewarmTimerId = window.setTimeout(pump, 32);
  }

  invalidateSpreadTextures(): void {
    this.spreadCache.forEach((tex) => tex.dispose());
    this.spreadCache.clear();
    if (this.spreadInitialized) {
      this.applySpreadTextures(this.activeSpreadIndex);
    }
  }

  stepFlexPhysics(
    dt: number,
    angularVelY: number,
    angularAccelY: number,
    dragging: boolean,
    hovering = false
  ): void {
    const speed = Math.abs(angularVelY);
    const dir = angularVelY >= 0 ? 1 : -1;

    const hoverFrontCover = hovering && !dragging ? 0.34 : 0;
    const hoverFrontPaper = hovering && !dragging ? 0.065 : 0;

    const energy = clamp(speed * 0.14 + Math.abs(angularAccelY) * 0.012 + (dragging ? 0.055 : 0), 0, 0.44);
    const trailBoost = dir > 0 ? 1.25 : 0.72;
    const leadBoost = dir > 0 ? 0.72 : 1.25;

    const targetFrontCover = clamp(Math.max(hoverFrontCover, energy * trailBoost), 0, 0.46);
    const targetBackCover = clamp(energy * leadBoost, 0, 0.46);
    const targetFrontPaper = clamp(Math.max(hoverFrontPaper, targetFrontCover * 0.52), 0, 0.24);
    const targetBackPaper = clamp(targetBackCover * 0.52, 0, 0.24);

    const kick = clamp(angularAccelY * 0.008, -0.4, 0.4);
    if (Math.abs(kick) > 0.02) {
      this.frontCoverSpring.velocity += Math.max(0, kick) * 2.2;
      this.backCoverSpring.velocity += Math.max(0, -kick) * 2.2;
      this.frontPaperSpring.velocity += Math.max(0, kick) * 1.1;
      this.backPaperSpring.velocity += Math.max(0, -kick) * 1.1;
    }

    stepSpring(this.frontCoverSpring, targetFrontCover, dt, 0.52);
    stepSpring(this.backCoverSpring, targetBackCover, dt, 0.52);
    stepSpring(this.frontPaperSpring, targetFrontPaper, dt, 0.28);
    stepSpring(this.backPaperSpring, targetBackPaper, dt, 0.28);

    this.applyHingeAngles();
  }

  private applyHingeAngles(): void {
    const openFan = this.openProgress <= OPEN_SWAP_T ? (this.openProgress / OPEN_SWAP_T) * 0.06 : 0.06;

    const frontCover = clamp(this.frontCoverSpring.angle + openFan, 0, 1.35);
    const backCover = clamp(this.backCoverSpring.angle * (1 - openFan * 8), 0, 1.35);
    const frontPaper = clamp(
      Math.min(this.frontPaperSpring.angle, Math.max(0, frontCover - 0.028)),
      0,
      1.15
    );
    const backPaper = clamp(
      Math.min(this.backPaperSpring.angle, Math.max(0, backCover - 0.028)),
      0,
      1.15
    );

    this.closedMaterial.uniforms.uFrontAngle!.value = frontCover;
    this.closedMaterial.uniforms.uBackAngle!.value = backCover;

    this.frontEndpaperPivot.rotation.y = -frontCover;
    this.backEndpaperPivot.rotation.y = backCover;
    this.frontPagesPivot.rotation.y = -frontPaper;
    this.backPagesPivot.rotation.y = backPaper;
  }

  updateLighting(input: BookLightRigInput): void {
    if (this.closedGroup.visible) {
      updateBookShaderLights(this.closedMaterial, input);
    }
    if (this.openGroup.visible) {
      updateBookShaderLights(this.openOuterMaterial, input);
    }
  }

  private computeStackDepths(spreadIdx: number): { left: number; right: number } {
    const total = this.volume.spreads.length;
    if (total <= 1) {
      return { left: this.totalBlockDepth * 0.5, right: this.totalBlockDepth * 0.5 };
    }
    if (spreadIdx <= 0) {
      return { left: 0, right: this.totalBlockDepth };
    }
    if (spreadIdx >= total - 1) {
      return { left: this.totalBlockDepth, right: 0 };
    }
    const frac = 0.09 + ((spreadIdx - 1) / Math.max(1, total - 2)) * 0.84;
    return {
      left: this.totalBlockDepth * frac,
      right: this.totalBlockDepth * (1 - frac)
    };
  }

  /**
   * Zero-GC in-place geometry updater for OpenCaseShell, swinging pastedowns,
   * 10-strata curved walls, dark spine hollow cavity, and tubular Kapitalbands.
   */
  private updateOpenBookGeometry(
    leftDepth: number,
    rightDepth: number,
    archScale: number,
    phiL: number,
    phiR: number,
    leftUnderShadow: number,
    rightUnderShadow: number
  ): void {
    this.leftStackDepth = leftDepth;
    this.rightStackDepth = rightDepth;
    this.lastArchScale = archScale;

    const ep = this.openCaseShell.update(
      leftDepth,
      rightDepth,
      this.totalBlockDepth,
      phiL,
      phiR
    );

    // Position swinging pastedown pivots cleanly on each board's inner joint surface,
    // using static flat-open joint offsets (-OPEN_X_JOINT / +OPEN_X_JOINT) so pastedowns
    // stay 100% locked inside the swinging boards throughout the 180° cover swing!
    const R = OPEN_CASE_R;
    this.leftPastedownPivot.position.set(ep.pLx + Math.sin(phiL) * R, 0, ep.pLz + Math.cos(phiL) * R);
    this.leftPastedownPivot.rotation.y = phiL;
    updateDynamicPastedownGeometry(this.leftPastedownGeom, "left", leftDepth, -OPEN_X_JOINT, phiL);

    this.rightPastedownPivot.position.set(ep.pRx - Math.sin(phiR) * R, 0, ep.pRz + Math.cos(phiR) * R);
    this.rightPastedownPivot.rotation.y = -phiR;
    updateDynamicPastedownGeometry(this.rightPastedownGeom, "right", rightDepth, OPEN_X_JOINT, phiR);

    updateSpineHollowPocketGeometry(
      this.spineHollowPocketMesh.geometry,
      this.openCaseShell,
      leftDepth,
      rightDepth
    );
    const showBand = phiL < 1.9;
    this.topHeadbandMesh.visible = showBand;
    this.botTailbandMesh.visible = showBand;
    if (showBand) {
      updateHeadbandGeometry(this.topHeadbandMesh.geometry, leftDepth, rightDepth, BAND_Y_OFFSET);
      updateHeadbandGeometry(this.botTailbandMesh.geometry, leftDepth, rightDepth, -BAND_Y_OFFSET);
    }

    this.openContactShadowMesh.position.z =
      -Math.max(leftDepth, rightDepth) - BOARD_T - 0.78;

    this.leftStackGroup.visible = leftDepth > 0.005;
    if (this.leftStackGroup.visible) {
      updateCurvedPageGeometry(this.leftTopMesh.geometry, "left", leftDepth, archScale, leftUnderShadow);
      updateCurvedStackWallsGeometry(this.leftWallsMesh.geometry, "left", leftDepth, archScale);
    }

    this.rightStackGroup.visible = rightDepth > 0.005;
    if (this.rightStackGroup.visible) {
      updateCurvedPageGeometry(this.rightTopMesh.geometry, "right", rightDepth, archScale, rightUnderShadow);
      updateCurvedStackWallsGeometry(this.rightWallsMesh.geometry, "right", rightDepth, archScale);
    }
  }

  private getSpreadTexture(spreadIdx: number, side: "left" | "right"): THREE.CanvasTexture {
    const safeIdx = clamp(spreadIdx, 0, this.volume.spreads.length - 1);
    const key = `${safeIdx}:${side}:${this.highlighter}`;
    const cached = this.spreadCache.get(key);
    if (cached) return cached;
    const spread = this.volume.spreads[safeIdx]!;
    const page = side === "left" ? spread.left : spread.right;
    let versoBleedKind: VolumeDefinition["spreads"][number]["left"]["kind"] | undefined;
    if (side === "left" && safeIdx > 0) {
      versoBleedKind = this.volume.spreads[safeIdx - 1]?.right.kind;
    } else if (side === "right" && safeIdx + 1 < this.volume.spreads.length) {
      versoBleedKind = this.volume.spreads[safeIdx + 1]?.left.kind;
    }
    const tex = paintSpreadPageTexture(
      this.volume,
      page,
      side,
      this.highlighter,
      versoBleedKind,
      this.maxAnisotropy
    );
    this.spreadCache.set(key, tex);
    return tex;
  }

  applySpreadTextures(spreadIdx: number): void {
    const total = this.volume.spreads.length;
    this.activeSpreadIndex = clamp(spreadIdx, 0, total - 1);
    this.spreadInitialized = true;
    this.leftPageMat.map = this.getSpreadTexture(this.activeSpreadIndex, "left");
    this.leftPageMat.needsUpdate = true;
    this.rightPageMat.map = this.getSpreadTexture(this.activeSpreadIndex, "right");
    this.rightPageMat.needsUpdate = true;

    const depths = this.computeStackDepths(this.activeSpreadIndex);
    this.updateOpenBookGeometry(depths.left, depths.right, this.lastArchScale, 0, 0, 0, 0);
  }

  setHighlighter(color: HighlighterColor): void {
    if (this.highlighter === color) return;
    this.highlighter = color;
    if (this.spreadInitialized) {
      this.applySpreadTextures(this.activeSpreadIndex);
    }
  }

  private setupLeafTexturesForTurn(fromIdx: number, toIdx: number, dir: 1 | -1): void {
    this.spreadInitialized = true;
    if (dir === 1) {
      this.turningFrontMat.map = this.getSpreadTexture(fromIdx, "right");
      this.turningBackMat.map = this.getSpreadTexture(toIdx, "left");
      this.leftPageMat.map = this.getSpreadTexture(fromIdx, "left");
      this.rightPageMat.map = this.getSpreadTexture(toIdx, "right");
      const fromDepths = this.computeStackDepths(fromIdx);
      const toDepths = this.computeStackDepths(toIdx);
      this.updateOpenBookGeometry(fromDepths.left, toDepths.right, 1, 0, 0, 0, 0.42);
    } else {
      this.turningBackMat.map = this.getSpreadTexture(fromIdx, "left");
      this.turningFrontMat.map = this.getSpreadTexture(toIdx, "right");
      this.leftPageMat.map = this.getSpreadTexture(toIdx, "left");
      this.rightPageMat.map = this.getSpreadTexture(fromIdx, "right");
      const fromDepths = this.computeStackDepths(fromIdx);
      const toDepths = this.computeStackDepths(toIdx);
      this.updateOpenBookGeometry(toDepths.left, fromDepths.right, 1, 0, 0, 0.42, 0);
    }
    this.leftPageMat.needsUpdate = true;
    this.rightPageMat.needsUpdate = true;
    this.turningFrontMat.needsUpdate = true;
    this.turningBackMat.needsUpdate = true;
    this.turningLeafFront.visible = true;
    this.turningLeafBack.visible = true;
  }

  startPageTurn(
    nextIndex: number,
    onComplete?: (finalIndex: number) => void,
    grabV = 0.78
  ): boolean {
    const clamped = clamp(nextIndex, 0, this.volume.spreads.length - 1);
    if (clamped === this.activeSpreadIndex || this.turnActive) return false;

    this.clearHoverCornerPeek(true);
    this.turnActive = true;
    this.turnDragging = false;
    this.turnCommit = true;
    this.targetSpreadIndex = clamped;
    this.turnDirection = clamped > this.activeSpreadIndex ? 1 : -1;
    this.turnProgress = this.turnDirection === 1 ? 0 : 1;
    this.turnTargetProgress = this.turnDirection === 1 ? 1 : 0;
    this.turnVelocity = this.turnDirection * 1.65;
    this.turnFlexVelocity = this.turnDirection * 0.45;
    this.turnGrabV = clamp(grabV, 0.1, 0.9);
    this.onTurnComplete = onComplete;

    this.setupLeafTexturesForTurn(this.activeSpreadIndex, clamped, this.turnDirection);
    updateTurningLeafGeometry(
      this.turningFrontGeom,
      this.turningBackGeom,
      this.turnProgress,
      this.turnGrabV,
      this.turnFlexVelocity,
      this.rightStackDepth,
      this.leftStackDepth
    );
    return true;
  }

  beginDragPageTurn(dir: 1 | -1, grabV: number): boolean {
    const nextIndex = this.activeSpreadIndex + dir;
    if (nextIndex < 0 || nextIndex >= this.volume.spreads.length) return false;
    if (this.turnActive && !this.turnDragging) return false;

    this.clearHoverCornerPeek(false);
    this.turnActive = true;
    this.turnDragging = true;
    this.turnCommit = true;
    this.turnDirection = dir;
    this.targetSpreadIndex = nextIndex;
    this.turnGrabV = clamp(grabV, 0.08, 0.92);
    const startP = dir === 1 ? 0.01 : 0.99;
    this.turnProgress = startP;
    this.turnTargetProgress = startP;
    this.turnVelocity = 0;
    this.turnFlexVelocity = 0;
    this.onTurnComplete = undefined;

    this.setupLeafTexturesForTurn(this.activeSpreadIndex, nextIndex, dir);
    updateTurningLeafGeometry(
      this.turningFrontGeom,
      this.turningBackGeom,
      this.turnProgress,
      this.turnGrabV,
      this.turnFlexVelocity,
      this.rightStackDepth,
      this.leftStackDepth
    );
    return true;
  }

  updateDragPageTurn(progress: number, grabV: number): void {
    if (!this.turnActive || !this.turnDragging) return;
    this.turnTargetProgress = clamp(progress, 0.004, 0.996);
    this.turnGrabV = clamp(grabV, 0.08, 0.92);
  }

  releaseDragPageTurn(
    commit: boolean,
    onComplete?: (finalIndex: number) => void,
    releaseVelocity = 0
  ): void {
    if (!this.turnActive || !this.turnDragging) return;
    this.turnDragging = false;
    this.turnCommit = commit;
    this.onTurnComplete = onComplete;
    this.turnTargetProgress = commit
      ? this.turnDirection === 1
        ? 1
        : 0
      : this.turnDirection === 1
        ? 0
        : 1;

    // Carry over user's exact flick momentum cleanly into the C2 spring!
    const flick = clamp(releaseVelocity, -4.8, 4.8);
    this.turnVelocity = this.turnVelocity * 0.45 + flick * 0.55;
    const dir = Math.sign(this.turnTargetProgress - this.turnProgress);
    if (dir !== 0 && (Math.sign(this.turnVelocity) !== dir || Math.abs(this.turnVelocity) < 0.75)) {
      this.turnVelocity += dir * 0.65;
    }
  }

  setHoverCornerPeek(dir: 1 | -1 | 0, targetAmount: number, grabV: number): void {
    if (this.turnActive || this.openProgress < 0.92) {
      this.peekTarget = 0;
      return;
    }
    if (dir === 0 || targetAmount <= 0.002) {
      this.peekTarget = 0;
      return;
    }
    const nextIdx = this.activeSpreadIndex + dir;
    if (nextIdx < 0 || nextIdx >= this.volume.spreads.length) {
      this.peekTarget = 0;
      return;
    }
    if (this.peekDir !== dir) {
      this.peekDir = dir;
      this.peekAmount = 0;
      this.setupLeafTexturesForTurn(this.activeSpreadIndex, nextIdx, dir);
    }
    this.peekTarget = clamp(targetAmount, 0, 0.065);
    this.peekGrabV = clamp(grabV, 0.12, 0.88);
  }

  private clearHoverCornerPeek(restoreStatic: boolean): void {
    if (this.peekDir === 0 && this.peekAmount === 0) return;
    this.peekDir = 0;
    this.peekAmount = 0;
    this.peekTarget = 0;
    if (restoreStatic && !this.turnActive) {
      this.turningLeafFront.visible = false;
      this.turningLeafBack.visible = false;
      this.applySpreadTextures(this.activeSpreadIndex);
    }
  }

  private updateUnderLeafShadows(p: number): void {
    const rightUnder = 0.46 * (1 - smoothstep(0, 0.52, p));
    const leftUnder = 0.46 * smoothstep(0.48, 1.0, p);
    if (this.leftStackGroup.visible) {
      updateCurvedPageGeometry(this.leftTopMesh.geometry, "left", this.leftStackDepth, 1, leftUnder);
    }
    if (this.rightStackGroup.visible) {
      updateCurvedPageGeometry(this.rightTopMesh.geometry, "right", this.rightStackDepth, 1, rightUnder);
    }
  }

  advancePageTurn(dt: number): boolean {
    if (this.turnActive) {
      const steps = Math.max(1, Math.ceil(dt / 0.008));
      const h = dt / steps;

      if (this.turnDragging) {
        // Critically damped pointer follower (omega = 26, zeta = 1 -> k = 676, c = 52)
        for (let s = 0; s < steps; s += 1) {
          const a = 676 * (this.turnTargetProgress - this.turnProgress) - 52 * this.turnVelocity;
          this.turnVelocity += a * h;
          this.turnProgress = clamp(this.turnProgress + this.turnVelocity * h, 0.004, 0.996);
        }
        const flexAlpha = 1 - Math.exp(-14 * dt);
        this.turnFlexVelocity +=
          (clamp(this.turnVelocity * 0.42, -1.25, 1.25) - this.turnFlexVelocity) * flexAlpha;

        this.updateUnderLeafShadows(this.turnProgress);
        updateTurningLeafGeometry(
          this.turningFrontGeom,
          this.turningBackGeom,
          this.turnProgress,
          this.turnGrabV,
          this.turnFlexVelocity,
          this.rightStackDepth,
          this.leftStackDepth
        );
        return true;
      }

      // Free-flight C2 spring momentum + air-cushion settle (~330ms crisp arc matching stripe.press)
      for (let s = 0; s < steps; s += 1) {
        const err = this.turnTargetProgress - this.turnProgress;
        const absErr = Math.abs(err);
        const omega = 8.4 + 2.8 * smoothstep(0, 0.35, absErr);
        const zeta = 0.96 + 0.16 * (1 - smoothstep(0, 0.25, absErr));
        const a = omega * omega * err - 2 * zeta * omega * this.turnVelocity;
        this.turnVelocity += a * h;
        this.turnProgress += this.turnVelocity * h;
        if (this.turnProgress <= -0.001) {
          this.turnProgress = 0;
          this.turnVelocity = 0;
          break;
        }
        if (this.turnProgress >= 1.001) {
          this.turnProgress = 1;
          this.turnVelocity = 0;
          break;
        }
      }

      const flexAlpha = 1 - Math.exp(-14 * dt);
      this.turnFlexVelocity +=
        (clamp(this.turnVelocity * 0.42, -1.25, 1.25) - this.turnFlexVelocity) * flexAlpha;

      const remaining = Math.abs(this.turnTargetProgress - this.turnProgress);
      const done = remaining < 0.0025 && Math.abs(this.turnVelocity) < 0.08;

      if (done) {
        this.turnActive = false;
        this.turnDragging = false;
        this.turnVelocity = 0;
        this.turnFlexVelocity = 0;
        this.turningLeafFront.visible = false;
        this.turningLeafBack.visible = false;
        const finalIndex = this.turnCommit ? this.targetSpreadIndex : this.activeSpreadIndex;
        this.applySpreadTextures(finalIndex);
        const cb = this.onTurnComplete;
        this.onTurnComplete = undefined;
        cb?.(finalIndex);
        return false;
      }

      const t = clamp(this.turnProgress, 0, 1);
      this.updateUnderLeafShadows(t);
      updateTurningLeafGeometry(
        this.turningFrontGeom,
        this.turningBackGeom,
        t,
        this.turnGrabV,
        this.turnFlexVelocity,
        this.rightStackDepth,
        this.leftStackDepth
      );
      return true;
    }

    if (this.peekDir !== 0) {
      const alpha = 1 - Math.exp(-12 * dt);
      this.peekAmount += (this.peekTarget - this.peekAmount) * alpha;
      if (this.peekAmount < 0.002 && this.peekTarget === 0) {
        this.clearHoverCornerPeek(true);
        return false;
      }
      const p = this.peekDir === 1 ? this.peekAmount : 1 - this.peekAmount;
      this.updateUnderLeafShadows(p);
      updateTurningLeafGeometry(
        this.turningFrontGeom,
        this.turningBackGeom,
        p,
        this.peekGrabV,
        this.peekDir * 0.25,
        this.rightStackDepth,
        this.leftStackDepth
      );
      return true;
    }

    return false;
  }

  /**
   * Seamless pose-matched closed <-> open cover-swing transition (zero pop-swap!).
   *  - t <= 0.04: closed hardcover remains un-spun with a gentle 3.4 deg cover crack.
   *  - t > 0.04: rolled-edge OpenCaseShell takes over at the exact closed world pose
   *    and swings the actual cover artwork + gold foil 180 deg open while the pages
   *    inflate smoothly from flat into their Smyth-sewn gull-wing pillow arch!
   */
  setOpenProgress(raw: number): void {
    const t = clamp(raw, 0, 1);
    const prev = this.openProgress;
    this.openProgress = t;

    if (t <= OPEN_SWAP_T) {
      this.closedGroup.visible = true;
      this.openGroup.visible = false;
      this.closedGroup.rotation.y = 0;
      this.closedGroup.scale.setScalar(1);
      this.applyHingeAngles();
      return;
    }

    if (!this.spreadInitialized) {
      this.applySpreadTextures(this.activeSpreadIndex);
    }

    const u = clamp((t - OPEN_SWAP_T) / (1 - OPEN_SWAP_T), 0, 1);
    const ease = smootherstep(0, 1, u);
    const alphaStart = 0.06 + this.frontCoverSpring.angle * (1 - smoothstep(0, 0.35, u));
    const phiL = Math.max(0, (Math.PI - alphaStart) * (1 - ease));
    const phiR = 0.1 * Math.sin(Math.PI * ease);

    const sinHalf = Math.sin(phiL * 0.5);
    const f = sinHalf * sinHalf;

    this.closedGroup.visible = false;
    this.openGroup.visible = true;
    this.openGroup.position.set(-OPEN_BOOK_W * 0.5 * f, 0, this.totalBlockDepth * 0.5 * f);
    this.openGroup.scale.setScalar(1);

    const archScale = smoothstep(0.14, 0.86, u);
    this.leftStackGroup.rotation.y = phiL * 0.94;
    this.rightStackGroup.rotation.y = -phiR;
    this.openContactShadowMat.opacity = 0.44 * smoothstep(0.32, 1.0, u);

    // Only deform OpenCaseShell + stacks when transitioning (skip redundant idle work once settled at 1!)
    if (!this.turnActive && (Math.abs(t - prev) > 1e-5 || u < 1)) {
      const depths = this.computeStackDepths(this.activeSpreadIndex);
      this.updateOpenBookGeometry(depths.left, depths.right, archScale, phiL, phiR, 0, 0);
    }
  }

  getOpenProgress(): number {
    return this.openProgress;
  }

  dispose(): void {
    this.disposed = true;
    if (this.prewarmTimerId !== null) {
      window.clearTimeout(this.prewarmTimerId);
      this.prewarmTimerId = null;
    }
    this.atlas.dispose();
    this.spreadCache.forEach((tex) => tex.dispose());
    this.spreadCache.clear();
    this.closedMaterial.dispose();
    this.openOuterMaterial.dispose();
    this.frontEndpaperPivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
    this.backEndpaperPivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
    this.openGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  }
}
