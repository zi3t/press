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
  OPEN_BOARD_LEN,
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
import {
  computeBookArchZ,
  createPageLeafMaterials,
  getSharedTurningLeafGeometries,
  PageChainSolver,
  type PageLeafMaterialBundle
} from "./page-leaf-shader";

const BOOK_H = OPEN_BOOK_H;
const BOOK_W = OPEN_BOOK_W;
const BOARD_T = OPEN_CASE_R * 2;
const SQUARE_Y = 0.74;
const SQUARE_X = 1.92;
export const OPEN_PAGE_H = BOOK_H - SQUARE_Y * 2; // 22.20 — reveals crisp 7.4mm patterned pastedown top/bottom
export const OPEN_PAGE_W = BOOK_W - SQUARE_X; // 13.99 — guarantees crisp visible outer pastedown border beside splayed fore-edge cliff
const PAGE_H = OPEN_PAGE_H;
const PAGE_W = OPEN_PAGE_W;

const STATIC_SEGS_X = 48;
const STATIC_SEGS_Y = 8;
const WALL_STRATA = 10;
const BAND_SEGS_U = 28;
const BAND_SEGS_V = 10;
const BAND_RADIUS = 0.185;
const BAND_Y_OFFSET = PAGE_H * 0.5 + 0.06;
const PASTEDOWN_SEGS_X = 24;
const PASTEDOWN_SEGS_Y = 2;

const OPEN_SWAP_T = 0.04;
const LEAF_POOL_SIZE = 6;
const MAX_CONCURRENT_INTERACTIVE_LEAVES = 3;

// Analytic curl parameters tuned for studio realism (hover peel -> deep hold -> 90deg apex flatten)
const HOVER_CURL_MAX = 1.15;
const HOLD_CURL_MAX = 2.58;
const CURL_TILT_MAX_RAD = (31.5 * Math.PI) / 180; // ±31.5 deg real-time vertical pivot
const HOVER_PIVOT_U = 0.74;
const HOLD_PIVOT_U = 0.65;
const BASE_CURL_SPAN = 9.2;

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
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 512, 512);
  ctx.save();
  // Generous 118px border padding guarantees Gaussian blur reaches 0.000 alpha long before quad edge
  ctx.filter = "blur(32px)";
  ctx.fillStyle = "rgba(10, 9, 8, 0.62)";
  ctx.fillRect(118, 118, 276, 276);
  ctx.filter = "blur(12px)";
  ctx.fillStyle = "rgba(10, 8, 6, 0.44)";
  ctx.fillRect(128, 128, 256, 256);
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

const computeStaticPageZ = computeBookArchZ;

const computeCreaseZ = (
  leftDepth: number,
  rightDepth: number,
  leftBoardZ = 0,
  rightBoardZ = 0
): number => {
  const minTop = Math.min(leftBoardZ + leftDepth, rightBoardZ + rightDepth);
  const spineDip = 0.42 * clamp(Math.min(leftDepth, rightDepth) / 1.4, 0, 1);
  return Math.max(Math.max(leftBoardZ, rightBoardZ) + 0.025, minTop - spineDip);
};

const computeStackBottomZ = (
  u: number,
  _stackDepth: number,
  archScale = 1,
  boardJointZ = 0
): number => {
  const safeU = clamp(u, 0, 1);
  // Rests flush atop the gently canted patterned pastedown and hugs the spine step tightly
  const boardZ = boardJointZ * (1 - 0.36 * safeU);
  return boardZ + 0.014 - 0.025 * archScale * Math.exp(-safeU * 7.0);
};

/**
 * Deep sculpted warm-ivory spine cavity AO matching GPU turning-leaf shading 1:1.
 */
const writePaperAO = (col: THREE.BufferAttribute, idx: number, occ: number): void => {
  const o = clamp(occ, 0, 0.96);
  col.setXYZ(idx, 1.0 - 0.44 * o, 1.0 - 0.46 * o, 1.0 - 0.5 * o);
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
  underLeafShadow: number,
  creaseZ: number,
  boardJointZ: number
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
    const z = computeStaticPageZ(u, stackDepth, archScale, creaseZ, boardJointZ);
    const spineOcc = Math.exp(-u / 0.135) * depthScale * archScale * 1.18;
    const leafOcc = underLeafShadow * Math.exp(-u / 0.45);
    const occ = clamp(spineOcc + leafOcc, 0, 0.96);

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

  // Verified outward windings (right-handed CCW):
  //  - Head (+Y): right side flip = false -> normal +Y; left side flip = true -> normal +Y
  //  - Tail (-Y): right side flip = true -> normal -Y; left side flip = false -> normal -Y
  //  - Fore (±X, +Z splayed outward): right side flip = true -> (+X, 0, +Z); left side flip = false -> (-X, 0, +Z)
  const isRight = side === "right";
  pushStripIndices(0, strataCols, strataRows, !isRight);
  pushStripIndices(headCount, strataCols, strataRows, isRight);
  pushStripIndices(headCount + tailCount, 2, strataRows, isRight);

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
  archScale: number,
  creaseZ: number,
  boardJointZ: number,
  spineEdgeX: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const col = geom.attributes.color as THREE.BufferAttribute;

  const sign = side === "right" ? 1 : -1;
  const halfH = PAGE_H * 0.5;
  const safeDepth = Math.max(0.04, stackDepth);
  // Natural inextensible fore-edge splay clamped strictly inside the outer pastedown border
  // so a crisp ~4.8mm strip of engraved endpaper ALWAYS remains visible along both outer edges!
  const outerPastedownX = Math.abs(spineEdgeX) + (OPEN_BOARD_LEN - OPEN_TURN_IN);
  const maxAllowedSplay = Math.max(0.18, outerPastedownX - 0.52 - PAGE_W);
  const foreBevel = Math.min(0.88, maxAllowedSplay, safeDepth * 0.35) * archScale;
  const vScale = clamp(safeDepth / 2.85, 0.24, 1.0);

  const cols = STATIC_SEGS_X + 1;
  const rows = WALL_STRATA + 1;
  const headBase = 0;
  const tailBase = cols * rows;
  const foreBase = tailBase * 2;
  const bottomStartX = side === "right" ? Math.max(0, spineEdgeX - 0.08) : Math.min(0, spineEdgeX + 0.08);

  for (let r = 0; r < rows; r += 1) {
    // r = 0 is top reading page (layerT = 1), r = WALL_STRATA is bottom pastedown (layerT = 0)
    const layerT = 1 - r / WALL_STRATA;
    const uvV = (1 - layerT) * vScale;
    const splayX = foreBevel * (1 - Math.pow(layerT, 0.88));
    const boardAo = 0.86 + 0.14 * smoothstep(0, 0.42, layerT);
    const layerStartX = mix(bottomStartX, 0, Math.pow(layerT, 0.85));
    const layerEndX = sign * (PAGE_W + splayX);

    for (let c = 0; c < cols; c += 1) {
      const u = c / STATIC_SEGS_X;
      const x = mix(layerStartX, layerEndX, u);
      const zBot = computeStackBottomZ(u, safeDepth, archScale, boardJointZ);
      const zTop = computeStaticPageZ(u, safeDepth, archScale, creaseZ, boardJointZ);
      const z = zBot + (zTop - zBot) * layerT;
      const spineAo = 0.72 + 0.28 * smoothstep(0, 0.15, u);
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
    const xFore = layerEndX;
    const zBotF = computeStackBottomZ(1, safeDepth, archScale, boardJointZ);
    const zTopF = computeStaticPageZ(1, safeDepth, archScale, creaseZ, boardJointZ);
    const zFore = zBotF + (zTopF - zBotF) * layerT;
    const foreAo = 0.88 + 0.12 * smoothstep(0, 0.45, layerT);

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
  jointX: number,
  swingPhi = 0
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const sign = side === "right" ? 1 : -1;
  const exposed = depth < 0.02;

  // Board-local span stays 100% locked inside the cloth turn-in bezel (OPEN_BOARD_LEN - OPEN_TURN_IN = 14.62)
  // while extending cleanly inward to x = 0 (spine crease) when exposed so zero spine-top gap ever appears!
  const outerLocal = OPEN_BOARD_LEN - OPEN_TURN_IN;
  const swingTrim = smoothstep(0.05, 0.22, Math.abs(swingPhi));
  const innerExtend = exposed ? Math.abs(jointX) * (1 - swingTrim) : 0;
  const spanTotal = outerLocal + innerExtend;
  const pH = BOOK_H - OPEN_TURN_IN * 2;
  const cols = PASTEDOWN_SEGS_X + 1;
  const rows = PASTEDOWN_SEGS_Y + 1;

  for (let iy = 0; iy < rows; iy += 1) {
    const vNorm = iy / PASTEDOWN_SEGS_Y;
    const y = (0.5 - vNorm) * pH;
    const uvV = 1 - vNorm;
    for (let ix = 0; ix < cols; ix += 1) {
      const t = ix / PASTEDOWN_SEGS_X;
      // localDist: -innerExtend (at x=0 spine crease) .. +outerLocal (at outer cloth turn-in)
      const localDist =
        side === "right"
          ? mix(-innerExtend, outerLocal, t)
          : mix(outerLocal, -innerExtend, t);
      const localX = sign * localDist;
      const distFromCrease = Math.max(0, localDist + innerExtend);
      const hingeDip = (exposed ? -0.032 : -0.02) * Math.exp(-distFromCrease * 4.5) * (1 - swingTrim);
      const z = 0.002 + hingeDip;

      const uvU =
        side === "right"
          ? distFromCrease / Math.max(1, spanTotal)
          : 1 - distFromCrease / Math.max(1, spanTotal);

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
  zJointL: number,
  zJointR: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const segs = shell.spineSegs;
  const cols = segs + 1;
  const yTail = -(PAGE_H * 0.5 - 0.12);
  const yHead = PAGE_H * 0.5 - 0.12;
  const hBase = cols * 2;

  for (let i = 0; i <= segs; i += 1) {
    const s = i / segs;
    const x = shell.spineX[i]!;
    const zIn = shell.spineZ[i]! + OPEN_CASE_R + 0.012;
    const zChord = mix(zJointL, zJointR, s) + 0.02;
    const zCeil = Math.max(zIn, zChord);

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
  shell: OpenCaseShellHandle,
  yPos: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  const segs = shell.spineSegs;

  // Track the live OpenCaseShell spine bridge directly (diagonal at Spread 0/end, arched mid-book!)
  for (let i = 0; i <= BAND_SEGS_U; i += 1) {
    const t = i / BAND_SEGS_U;
    const s = mix(0.06, 0.94, t) * segs;
    const i0 = clamp(Math.floor(s), 0, segs - 1);
    const i1 = i0 + 1;
    const f = s - i0;
    const sx = mix(shell.spineX[i0]!, shell.spineX[i1]!, f);
    const sz = mix(shell.spineZ[i0]!, shell.spineZ[i1]!, f);

    const p0 = Math.max(0, i0 - 1);
    const p1 = Math.min(segs, i1 + 1);
    const dx = shell.spineX[p1]! - shell.spineX[p0]!;
    const dz = shell.spineZ[p1]! - shell.spineZ[p0]!;
    const len = Math.max(1e-5, Math.hypot(dx, dz));
    const inNx = -dz / len;
    const inNz = dx / len;
    const offset = OPEN_CASE_R + BAND_RADIUS * 0.62;
    _bandX[i] = sx + inNx * offset;
    _bandZ[i] = sz + inNz * offset;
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

    const tipTaper = 0.72 + 0.28 * smoothstep(0, 0.1, Math.min(t, 1 - t));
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

type LeafPhase = "idle" | "hover" | "holding" | "dragging" | "flying" | "cancelling";

interface TurningLeafSlot {
  readonly mesh: THREE.Group;
  readonly chain: PageChainSolver;
  readonly bundle: PageLeafMaterialBundle;
  phase: LeafPhase;
  dir: 1 | -1;
  fromSpread: number;
  toSpread: number;
  commitOnFinish: boolean;
  progress: number;
  targetProgress: number;
  velocity: number;
  curlAmount: number;
  targetCurlAmount: number;
  curlAngle: number;
  targetCurlAngle: number;
  curlPivotU: number;
  targetCurlPivotU: number;
  curlSpan: number;
  targetCurlSpan: number;
  grabU: number;
  grabV: number;
  delaySec: number;
  zOrder: number;
  onComplete?: (finalIndex: number) => void;
}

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

  readonly openGroup = new THREE.Group();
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
  private readonly spineCreaseFilament: THREE.Mesh;
  private readonly topHeadbandMesh: THREE.Mesh;
  private readonly botTailbandMesh: THREE.Mesh;
  private readonly openContactShadowMesh: THREE.Mesh;
  private readonly leftPageMat: THREE.MeshStandardMaterial;
  private readonly rightPageMat: THREE.MeshStandardMaterial;
  private readonly openContactShadowMat: THREE.MeshBasicMaterial;
  private readonly sharedPaperNormal: THREE.DataTexture;
  private readonly totalBlockDepth: number;
  private leftStackDepth = 0;
  private rightStackDepth = 3.05;
  private leftBoardZ = 0;
  private rightBoardZ = 0;
  private visualSpreadPos = 0;
  private lastArchScale = 1;
  private spreadInitialized = false;

  // Persistent GPU-deformed turning-leaf pool (allocated lazily on first open; zero GC per turn)
  private leafPool: TurningLeafSlot[] = [];
  private activeDragSlot: TurningLeafSlot | null = null;
  private hoverSlot: TurningLeafSlot | null = null;
  private nextLeafZOrder = 1;
  private lastAppliedLeftSpread = -1;
  private lastAppliedRightSpread = -1;

  // 4 independent spring-damper hinges for closed hardcover flex/peek physics
  private readonly frontCoverSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 95, damping: 9.2 };
  private readonly frontPaperSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 140, damping: 11.8 };
  private readonly backPaperSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 132, damping: 11.4 };
  private readonly backCoverSpring: HingeSpring = { angle: 0, velocity: 0, stiffness: 88, damping: 8.8 };

  private readonly spreadCache = new Map<string, THREE.CanvasTexture>();
  private readonly highlightStrokes = new Map<
    string,
    Array<{ readonly color: "pink" | "yellow"; readonly points: Array<readonly [number, number]> }>
  >();
  private activeStroke: {
    readonly key: string;
    readonly tex: THREE.CanvasTexture;
    readonly color: "pink" | "yellow";
    readonly points: Array<readonly [number, number]>;
  } | null = null;
  private openProgress = 0;
  private activeSpreadIndex = 0;
  private highlighter: HighlighterColor = "none";

  // Staggered idle pre-warm queue handle
  private prewarmTimerId: number | null = null;
  private disposed = false;

  constructor({ volume, maxAnisotropy = 8 }: ArticulatedBookOptions) {
    this.volume = volume;
    this.maxAnisotropy = maxAnisotropy;
    this.atlas = createBookAtlasTextures(volume, maxAnisotropy);
    const shared = getSharedBookMaps(maxAnisotropy);
    this.sharedPaperNormal = shared.openPaperNormal;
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

    const frontEndpaperMat = new THREE.MeshStandardMaterial({
      map: this.atlas.leftPastedown,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.44,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    const backEndpaperMat = new THREE.MeshStandardMaterial({
      map: this.atlas.rightPastedown,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.44,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.18, 0.18)
    });
    const turnInMargin = 0.26;
    const zForeInner = FORE_EDGE + turnInMargin;
    const zSpineInner = JOINT_END - 0.22;
    const endpaperW = zSpineInner - zForeInner;
    const endpaperH = (HALF_HEIGHT - turnInMargin) * 2;
    const localZCenter = (zForeInner + zSpineInner) * 0.5 - JOINT_END;
    const boardInnerLocalX = CASE_R * widen + 0.002;

    // Pivot matches book-shader.ts French-joint hinge (+BOARD_X * widen, JOINT_END) 1:1
    const frontLinerGeom = new THREE.PlaneGeometry(endpaperW, endpaperH);
    const frontLiner = new THREE.Mesh(frontLinerGeom, frontEndpaperMat);
    frontLiner.rotation.y = -Math.PI * 0.5;
    frontLiner.position.set(-boardInnerLocalX, 0, localZCenter);
    this.frontEndpaperPivot.position.set(BOARD_X * widen, 0, JOINT_END);
    this.frontEndpaperPivot.visible = false;
    this.frontEndpaperPivot.add(frontLiner);
    closedInner.add(this.frontEndpaperPivot);

    const backLinerGeom = new THREE.PlaneGeometry(endpaperW, endpaperH);
    const backLiner = new THREE.Mesh(backLinerGeom, backEndpaperMat);
    backLiner.rotation.y = Math.PI * 0.5;
    backLiner.position.set(boardInnerLocalX, 0, localZCenter);
    this.backEndpaperPivot.position.set(-BOARD_X * widen, 0, JOINT_END);
    this.backEndpaperPivot.visible = false;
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
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 1.15,
      emissive: new THREE.Color(0x3a3731),
      emissiveIntensity: 0.14,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.16, 0.16)
    });
    const headbandMat = new THREE.MeshStandardMaterial({
      map: this.atlas.headband,
      roughness: 0.65,
      metalness: 0.04,
      envMapIntensity: 1.15
    });

    // Single watertight rolled-edge OpenCaseShell (Group 0 = cover atlas shader, Group 1 = inner buckram)
    this.openCaseShell = createOpenCaseShell();
    this.openCaseMesh = new THREE.Mesh(this.openCaseShell.geometry, [
      this.openOuterMaterial,
      boardClothMat
    ]);
    this.openCaseMesh.castShadow = true;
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

    // Whisper-thin dark crease filament sitting cleanly behind the sewn gutter crease
    this.spineCreaseFilament = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, PAGE_H, 0.08),
      hollowPocketMat
    );
    this.spineCreaseFilament.position.set(0, 0, -0.02);

    // Pre-allocated full-span dark hollow-back cavity & tubular striped Kapitalbands
    this.spineHollowPocketMesh = new THREE.Mesh(
      createSpineHollowPocketGeometry(this.openCaseShell.spineSegs),
      hollowPocketMat
    );
    this.topHeadbandMesh = new THREE.Mesh(createHeadbandGeometry(), headbandMat);
    this.botTailbandMesh = new THREE.Mesh(createHeadbandGeometry(), headbandMat);

    // Grounded soft ambient drop-shadow plane behind level desk boards (wide padded falloff, zero box seam)
    const contactShadowGeom = new THREE.PlaneGeometry(OPEN_X_OUTER * 2 + 16.5, BOOK_H + 14.5);
    this.openContactShadowMat = new THREE.MeshBasicMaterial({
      map: getOpenContactShadowTexture(),
      transparent: true,
      opacity: 0.66,
      depthWrite: false
    });
    this.openContactShadowMesh = new THREE.Mesh(contactShadowGeom, this.openContactShadowMat);
    this.openContactShadowMesh.position.set(0.62, -0.62, -BOARD_T - 0.82);

    // Authentic matte uncoated cotton-rag book paper with sculpted cavity AO & crisp normal grain
    this.leftPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.22,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.32, 0.32)
    });
    this.rightPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.22,
      normalMap: shared.openPaperNormal,
      normalScale: new THREE.Vector2(0.32, 0.32)
    });

    this.leftTopMesh = new THREE.Mesh(createStaticPageGeometry(), this.leftPageMat);
    this.leftTopMesh.castShadow = true;
    this.leftTopMesh.receiveShadow = true;
    this.leftWallsMesh = new THREE.Mesh(createCurvedStackWallsGeometry("left"), edgesMat);
    this.leftWallsMesh.castShadow = true;
    this.leftWallsMesh.receiveShadow = true;
    this.leftStackGroup.add(this.leftTopMesh, this.leftWallsMesh);

    this.rightTopMesh = new THREE.Mesh(createStaticPageGeometry(), this.rightPageMat);
    this.rightTopMesh.castShadow = true;
    this.rightTopMesh.receiveShadow = true;
    this.rightWallsMesh = new THREE.Mesh(createCurvedStackWallsGeometry("right"), edgesMat);
    this.rightWallsMesh.castShadow = true;
    this.rightWallsMesh.receiveShadow = true;
    this.rightStackGroup.add(this.rightTopMesh, this.rightWallsMesh);

    this.openGroup.add(
      this.openContactShadowMesh,
      this.openCaseMesh,
      this.leftPastedownPivot,
      this.rightPastedownPivot,
      this.spineCreaseFilament,
      this.spineHollowPocketMesh,
      this.topHeadbandMesh,
      this.botTailbandMesh,
      this.leftStackGroup,
      this.rightStackGroup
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

  private ensureLeafPool(): void {
    if (this.leafPool.length > 0) return;
    const sharedGeoms = getSharedTurningLeafGeometries();
    for (let i = 0; i < LEAF_POOL_SIZE; i += 1) {
      const chain = new PageChainSolver(PAGE_W);
      const bundle = createPageLeafMaterials(chain.texture, this.sharedPaperNormal, PAGE_W, PAGE_H);
      const group = new THREE.Group();
      const frontMesh = new THREE.Mesh(sharedGeoms.front, bundle.frontMaterial);
      frontMesh.customDepthMaterial = bundle.depthMaterial;
      frontMesh.castShadow = true;
      frontMesh.receiveShadow = true;
      frontMesh.frustumCulled = false;

      const backMesh = new THREE.Mesh(sharedGeoms.back, bundle.backMaterial);
      backMesh.castShadow = false; // frontMesh's DoubleSide customDepthMaterial already casts the exact shadow
      backMesh.receiveShadow = true;
      backMesh.frustumCulled = false;

      group.add(frontMesh, backMesh);
      group.visible = false;
      this.openGroup.add(group);
      this.leafPool.push({
        mesh: group,
        chain,
        bundle,
        phase: "idle",
        dir: 1,
        fromSpread: 0,
        toSpread: 0,
        commitOnFinish: true,
        progress: 0,
        targetProgress: 0,
        velocity: 0,
        curlAmount: 0,
        targetCurlAmount: 0,
        curlAngle: 0,
        targetCurlAngle: 0,
        curlPivotU: HOVER_PIVOT_U,
        targetCurlPivotU: HOVER_PIVOT_U,
        curlSpan: BASE_CURL_SPAN,
        targetCurlSpan: BASE_CURL_SPAN,
        grabU: 0.9,
        grabV: 0.5,
        delaySec: 0,
        zOrder: 0
      });
    }
  }

  private getFlyingLeafCount(): number {
    let n = 0;
    for (const s of this.leafPool) {
      if (s.phase === "flying" || s.phase === "dragging" || s.phase === "holding") n += 1;
    }
    return n;
  }

  isPageTurnActive(): boolean {
    for (const s of this.leafPool) {
      if (s.phase === "flying" || s.phase === "dragging" || s.phase === "holding") return true;
    }
    return false;
  }

  isTurningOrPeeking(): boolean {
    for (const s of this.leafPool) {
      if (s.phase !== "idle") return true;
    }
    return false;
  }

  setCastShadow(enabled: boolean): void {
    this.caseMesh.castShadow = enabled;
    this.frontPagesMesh.castShadow = enabled;
    this.backPagesMesh.castShadow = enabled;
  }

  /**
   * Eagerly pre-renders & uploads (±6 spread lookahead window) via requestAnimationFrame / idle slices
   * so every page the reader can hover, drag, or rapidly flick into is ALREADY rendered on the GPU
   * before interaction begins — zero mid-turn canvas hitches or text popping!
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
    for (let d = 1; d <= 6; d += 1) {
      pushIdx(centerIdx + d);
      pushIdx(centerIdx - d);
    }

    const queue: { idx: number; side: "left" | "right" }[] = [];
    for (const idx of order) {
      const keyL = `${idx}:left:${this.highlighter}`;
      const keyR = `${idx}:right:${this.highlighter}`;
      if (!this.spreadCache.has(keyL)) queue.push({ idx, side: "left" });
      if (!this.spreadCache.has(keyR)) queue.push({ idx, side: "right" });
    }
    if (queue.length === 0) return;

    // Paint immediate neighbors (±1) right away on the first idle tick (2 pages per 8ms slice)
    const pump = () => {
      this.prewarmTimerId = null;
      if (this.disposed || queue.length === 0) return;
      const batch = Math.min(2, queue.length);
      for (let b = 0; b < batch; b += 1) {
        const item = queue.shift()!;
        const tex = this.getSpreadTexture(item.idx, item.side);
        renderer.initTexture(tex);
      }
      if (queue.length > 0) {
        this.prewarmTimerId = window.setTimeout(pump, 10);
      }
    };
    this.prewarmTimerId = window.setTimeout(pump, 4);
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
    spinSpeed: number,
    _angularAccelY: number,
    dragging: boolean,
    hovering = false
  ): void {
    // Only the front cover board hinges cleanly ajar (~24 deg) on hover peek,
    // and gently catches centrifugal breeze during fast thrown spins (up to ~50 deg),
    // while the paper text block stays one solid monolithic block flush against the shut back cover!
    const hoverFrontCover = hovering && !dragging ? 0.42 : 0;
    const spinFrontCover = !dragging ? clamp((Math.abs(spinSpeed) - 2.4) * 0.042, 0, 0.88) : 0;
    const targetFrontCover = Math.max(hoverFrontCover, spinFrontCover);

    stepSpring(this.frontCoverSpring, targetFrontCover, dt, 0.92);
    stepSpring(this.backCoverSpring, 0, dt, 0.52);
    stepSpring(this.frontPaperSpring, 0, dt, 0.28);
    stepSpring(this.backPaperSpring, 0, dt, 0.28);

    this.applyHingeAngles();
  }

  private applyHingeAngles(): void {
    const openFan = this.openProgress <= OPEN_SWAP_T ? (this.openProgress / OPEN_SWAP_T) * 0.06 : 0.06;

    const frontCover = clamp(this.frontCoverSpring.angle + openFan, 0, 1.35);

    this.closedMaterial.uniforms.uFrontAngle!.value = frontCover;
    this.closedMaterial.uniforms.uBackAngle!.value = 0;

    this.frontEndpaperPivot.visible = frontCover > 0.004;
    this.frontEndpaperPivot.rotation.y = -frontCover;
    this.backEndpaperPivot.visible = false;
    this.backEndpaperPivot.rotation.y = 0;
    this.frontPagesPivot.rotation.y = 0;
    this.backPagesPivot.rotation.y = 0;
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
    if (spreadIdx <= 0.015) {
      return { left: 0, right: this.totalBlockDepth };
    }
    if (spreadIdx >= total - 1.015) {
      return { left: this.totalBlockDepth, right: 0 };
    }
    // Smooth continuous per-leaf thickness transfer (zero 0.035 jump that left a double endpaper at Spread 0!)
    const frac = clamp(spreadIdx / (total - 1), 0, 1);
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
    this.leftBoardZ = ep.zJointL;
    this.rightBoardZ = ep.zJointR;

    // Position swinging pastedown pivots flush on each board's inner joint surface
    const R = OPEN_CASE_R;
    this.leftPastedownPivot.position.set(
      ep.pLx + Math.sin(ep.effPhiL) * R,
      0,
      ep.pLz + Math.cos(ep.effPhiL) * R
    );
    this.leftPastedownPivot.rotation.y = ep.effPhiL;
    updateDynamicPastedownGeometry(this.leftPastedownGeom, "left", leftDepth, ep.pLx, phiL);

    this.rightPastedownPivot.position.set(
      ep.pRx - Math.sin(ep.effPhiR) * R,
      0,
      ep.pRz + Math.cos(ep.effPhiR) * R
    );
    this.rightPastedownPivot.rotation.y = -ep.effPhiR;
    updateDynamicPastedownGeometry(this.rightPastedownGeom, "right", rightDepth, ep.pRx, phiR);

    updateSpineHollowPocketGeometry(
      this.spineHollowPocketMesh.geometry,
      this.openCaseShell,
      ep.zJointL,
      ep.zJointR
    );
    const showBand = phiL < 1.9;
    this.topHeadbandMesh.visible = showBand;
    this.botTailbandMesh.visible = showBand;
    if (showBand) {
      updateHeadbandGeometry(this.topHeadbandMesh.geometry, this.openCaseShell, BAND_Y_OFFSET);
      updateHeadbandGeometry(this.botTailbandMesh.geometry, this.openCaseShell, -BAND_Y_OFFSET);
    }

    this.openContactShadowMesh.position.z = Math.min(ep.pLz, ep.pRz) - R - 0.82;
    const creaseZ = computeCreaseZ(leftDepth, rightDepth, ep.zJointL, ep.zJointR);
    this.spineCreaseFilament.position.z = creaseZ - 0.045;

    const showLeftStack =
      leftDepth > 0.005 && (this.lastAppliedLeftSpread < 0 || this.lastAppliedLeftSpread > 0);
    this.leftStackGroup.visible = showLeftStack;
    if (showLeftStack) {
      updateCurvedPageGeometry(
        this.leftTopMesh.geometry,
        "left",
        leftDepth,
        archScale,
        leftUnderShadow,
        creaseZ,
        ep.zJointL
      );
      updateCurvedStackWallsGeometry(
        this.leftWallsMesh.geometry,
        "left",
        leftDepth,
        archScale,
        creaseZ,
        ep.zJointL,
        ep.pLx
      );
    }

    const lastIdx = this.volume.spreads.length - 1;
    const showRightStack =
      rightDepth > 0.005 && (this.lastAppliedRightSpread < 0 || this.lastAppliedRightSpread < lastIdx);
    this.rightStackGroup.visible = showRightStack;
    if (showRightStack) {
      updateCurvedPageGeometry(
        this.rightTopMesh.geometry,
        "right",
        rightDepth,
        archScale,
        rightUnderShadow,
        creaseZ,
        ep.zJointR
      );
      updateCurvedStackWallsGeometry(
        this.rightWallsMesh.geometry,
        "right",
        rightDepth,
        archScale,
        creaseZ,
        ep.zJointR,
        ep.pRx
      );
    }
  }

  private static strokeBaseCanvas: HTMLCanvasElement | null = null;
  private static strokeBaseCtx: CanvasRenderingContext2D | null = null;

  private static getStrokeBaseCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    if (!ArticulatedBook.strokeBaseCanvas || !ArticulatedBook.strokeBaseCtx) {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      ArticulatedBook.strokeBaseCanvas = c;
      ArticulatedBook.strokeBaseCtx = c.getContext("2d")!;
    } else if (
      ArticulatedBook.strokeBaseCanvas.width !== w ||
      ArticulatedBook.strokeBaseCanvas.height !== h
    ) {
      ArticulatedBook.strokeBaseCanvas.width = w;
      ArticulatedBook.strokeBaseCanvas.height = h;
    }
    return [ArticulatedBook.strokeBaseCanvas, ArticulatedBook.strokeBaseCtx];
  }

  private static renderChiselStroke(
    ctx: CanvasRenderingContext2D,
    points: readonly (readonly [number, number])[],
    color: "pink" | "yellow"
  ): void {
    if (points.length === 0) return;
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    const pigment =
      color === "pink" ? "rgba(247, 134, 188, 0.58)" : "rgba(253, 232, 74, 0.64)";
    ctx.fillStyle = pigment;
    ctx.strokeStyle = pigment;
    if (points.length === 1) {
      const [x, y] = points[0]!;
      ctx.fillRect(x - 7, y - 19, 14, 38);
    } else {
      ctx.lineWidth = 38;
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(points[0]![0], points[0]![1]);
      for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        const mx = (prev[0] + curr[0]) * 0.5;
        const my = (prev[1] + curr[1]) * 0.5;
        ctx.quadraticCurveTo(prev[0], prev[1], mx, my);
      }
      const last = points[points.length - 1]!;
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  private getSpreadTexture(spreadIdx: number, side: "left" | "right"): THREE.CanvasTexture {
    const safeIdx = clamp(spreadIdx, 0, this.volume.spreads.length - 1);
    const key = `${safeIdx}:${side}`;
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
      "none",
      versoBleedKind,
      this.maxAnisotropy
    );
    const savedStrokes = this.highlightStrokes.get(key);
    if (savedStrokes && savedStrokes.length > 0) {
      const canvas = tex.image as HTMLCanvasElement;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        for (const st of savedStrokes) {
          ArticulatedBook.renderChiselStroke(ctx, st.points, st.color);
        }
        tex.needsUpdate = true;
      }
    }
    this.spreadCache.set(key, tex);
    return tex;
  }

  getStaticPageMeshes(): readonly { readonly mesh: THREE.Mesh; readonly side: "left" | "right" }[] {
    const out: { readonly mesh: THREE.Mesh; readonly side: "left" | "right" }[] = [];
    if (this.leftStackGroup.visible) out.push({ mesh: this.leftTopMesh, side: "left" });
    if (this.rightStackGroup.visible) out.push({ mesh: this.rightTopMesh, side: "right" });
    return out;
  }

  beginHighlightStroke(side: "left" | "right", uv: THREE.Vector2, color: "pink" | "yellow"): boolean {
    const spread = this.volume.spreads[this.activeSpreadIndex];
    if (!spread) return false;
    const page = side === "left" ? spread.left : spread.right;
    if (page.kind === "endpaper") return false;

    const key = `${this.activeSpreadIndex}:${side}`;
    const tex = this.getSpreadTexture(this.activeSpreadIndex, side);
    const canvas = tex.image as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;

    const [, baseCtx] = ArticulatedBook.getStrokeBaseCanvas(canvas.width, canvas.height);
    baseCtx.globalCompositeOperation = "copy";
    baseCtx.drawImage(canvas, 0, 0);

    const px = clamp(uv.x, 0, 1) * canvas.width;
    const py = clamp(1 - uv.y, 0, 1) * canvas.height;
    const points: Array<readonly [number, number]> = [[px, py]];

    this.activeStroke = { key, tex, color, points };
    ArticulatedBook.renderChiselStroke(ctx, points, color);
    tex.needsUpdate = true;
    return true;
  }

  extendHighlightStroke(side: "left" | "right", uv: THREE.Vector2): boolean {
    const st = this.activeStroke;
    if (!st) return false;
    const expectedKey = `${this.activeSpreadIndex}:${side}`;
    if (st.key !== expectedKey) return false;

    const canvas = st.tex.image as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;

    const px = clamp(uv.x, 0, 1) * canvas.width;
    const py = clamp(1 - uv.y, 0, 1) * canvas.height;
    const last = st.points[st.points.length - 1];
    if (last && Math.hypot(px - last[0], py - last[1]) < 4) return true;
    st.points.push([px, py]);

    const [baseCanvas] = ArticulatedBook.getStrokeBaseCanvas(canvas.width, canvas.height);
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(baseCanvas, 0, 0);
    ctx.restore();
    ArticulatedBook.renderChiselStroke(ctx, st.points, st.color);
    st.tex.needsUpdate = true;
    return true;
  }

  endHighlightStroke(): void {
    const st = this.activeStroke;
    if (!st) return;
    this.activeStroke = null;
    let list = this.highlightStrokes.get(st.key);
    if (!list) {
      list = [];
      this.highlightStrokes.set(st.key, list);
    }
    list.push({ color: st.color, points: st.points });
  }

  private isEndpaperSpreadSide(spreadIdx: number, side: "left" | "right"): boolean {
    const safeIdx = clamp(spreadIdx, 0, this.volume.spreads.length - 1);
    const spread = this.volume.spreads[safeIdx];
    if (!spread) return false;
    const page = side === "left" ? spread.left : spread.right;
    return page.kind === "endpaper" || safeIdx === 0 || safeIdx === this.volume.spreads.length - 1;
  }

  /**
   * Pre-swapped static stack decoy synchronization:
   * While any leaf is peeling or flying, the static left stack displays the earliest covered
   * left page and the static right stack displays the latest covered right page — so when any
   * leaf lifts, cancels, or lands, the identical texture is already underneath with zero pop!
   */
  private syncDecoyTextures(force = false): void {
    let minLeft = this.activeSpreadIndex;
    let maxRight = this.activeSpreadIndex;

    for (const s of this.leafPool) {
      if (s.phase === "idle") continue;
      const lo = Math.min(s.fromSpread, s.toSpread);
      const hi = Math.max(s.fromSpread, s.toSpread);
      if (lo < minLeft) minLeft = lo;
      if (hi > maxRight) maxRight = hi;
    }

    if (force || minLeft !== this.lastAppliedLeftSpread) {
      this.lastAppliedLeftSpread = minLeft;
      this.leftPageMat.map = this.getSpreadTexture(minLeft, "left");
      this.leftPageMat.needsUpdate = true;
    }
    if (force || maxRight !== this.lastAppliedRightSpread) {
      this.lastAppliedRightSpread = maxRight;
      this.rightPageMat.map = this.getSpreadTexture(maxRight, "right");
      this.rightPageMat.needsUpdate = true;
    }

    // Hide static stack immediately when peeling the very first or very last flyleaf off the board
    // so the glued inner pastedown is exposed cleanly underneath with zero double-border ghost!
    const lastIdx = this.volume.spreads.length - 1;
    this.leftStackGroup.visible = this.leftStackDepth > 0.005 && minLeft > 0;
    this.rightStackGroup.visible = this.rightStackDepth > 0.005 && maxRight < lastIdx;
  }

  private assignSlotTextures(slot: TurningLeafSlot, fromIdx: number, toIdx: number, dir: 1 | -1): void {
    const u = slot.bundle.uniforms;
    if (dir === 1) {
      u.uFrontMap.value = this.getSpreadTexture(fromIdx, "right");
      u.uBackMap.value = this.getSpreadTexture(toIdx, "left");
      u.uBackBleedFront.value = this.isEndpaperSpreadSide(fromIdx, "right") ? 0.0 : 0.14;
      u.uBackBleedBack.value = this.isEndpaperSpreadSide(toIdx, "left") ? 0.0 : 0.14;
    } else {
      u.uBackMap.value = this.getSpreadTexture(fromIdx, "left");
      u.uFrontMap.value = this.getSpreadTexture(toIdx, "right");
      u.uBackBleedBack.value = this.isEndpaperSpreadSide(fromIdx, "left") ? 0.0 : 0.14;
      u.uBackBleedFront.value = this.isEndpaperSpreadSide(toIdx, "right") ? 0.0 : 0.14;
    }
  }

  private acquireIdleSlot(): TurningLeafSlot | null {
    this.ensureLeafPool();
    for (const s of this.leafPool) {
      if (s.phase === "idle") return s;
    }
    return null;
  }

  private releaseSlotToIdle(slot: TurningLeafSlot): void {
    slot.phase = "idle";
    slot.mesh.visible = false;
    slot.onComplete = undefined;
    slot.delaySec = 0;
    slot.curlAmount = 0;
    slot.targetCurlAmount = 0;
    if (this.hoverSlot === slot) this.hoverSlot = null;
    if (this.activeDragSlot === slot) this.activeDragSlot = null;
  }

  private clearAllLeaves(): void {
    for (const s of this.leafPool) {
      this.releaseSlotToIdle(s);
    }
  }

  private applyCurlTargets(
    slot: TurningLeafSlot,
    mode: "hover" | "hold" | "drag" | "fly" | "cancel",
    grabU: number,
    grabV: number
  ): void {
    const gU = clamp(grabU, 0.04, 1.0);
    const gV = clamp(grabV, 0.05, 0.95);
    slot.grabU = gU;
    slot.grabV = gV;

    // Smooth spine attenuation: inner hovers/holds relax gently and widen curl span 2.15x
    const spineAtten = 0.24 + 0.76 * smoothstep(0.06, 0.86, gU);
    const spanMul = 1.0 + 1.15 * (1.0 - gU);
    const angle = (gV - 0.5) * 2.0 * CURL_TILT_MAX_RAD;

    if (mode === "hover") {
      slot.targetCurlAmount = HOVER_CURL_MAX * spineAtten;
      slot.targetCurlAngle = angle;
      slot.targetCurlPivotU = mix(0.84, HOVER_PIVOT_U, gU);
      slot.targetCurlSpan = BASE_CURL_SPAN * spanMul;
    } else if (mode === "hold") {
      slot.targetCurlAmount = HOLD_CURL_MAX * (0.45 + 0.55 * spineAtten);
      slot.targetCurlAngle = angle;
      slot.targetCurlPivotU = mix(0.75, HOLD_PIVOT_U, gU);
      slot.targetCurlSpan = BASE_CURL_SPAN * (0.94 + 0.65 * (1.0 - gU));
    } else if (mode === "drag") {
      // Smoothly taper drag curl as page lifts away from the stack so mid-arc scrubbing stays crisp
      const p = clamp(slot.progress, 0, 1);
      const nearOrigin = slot.dir === 1 ? 1 - smoothstep(0.05, 0.42, p) : smoothstep(0.58, 0.95, p);
      slot.targetCurlAmount = mix(0.65, HOLD_CURL_MAX * 0.78, nearOrigin);
      slot.targetCurlAngle = angle;
      slot.targetCurlPivotU = mix(0.74, HOLD_PIVOT_U, nearOrigin);
      slot.targetCurlSpan = BASE_CURL_SPAN * 1.08;
    } else if (mode === "fly") {
      slot.targetCurlAmount = 0.75;
      slot.targetCurlAngle = angle;
      slot.targetCurlPivotU = 0.74;
      slot.targetCurlSpan = BASE_CURL_SPAN * 1.2;
    } else {
      slot.targetCurlAmount = 0;
      slot.targetCurlAngle = angle;
      slot.targetCurlPivotU = HOVER_PIVOT_U;
      slot.targetCurlSpan = BASE_CURL_SPAN;
    }
  }

  private pushSlotUniforms(slot: TurningLeafSlot): void {
    const p = clamp(slot.progress, 0, 1);
    const u = slot.bundle.uniforms;
    const creaseZ = computeCreaseZ(
      this.leftStackDepth,
      this.rightStackDepth,
      this.leftBoardZ,
      this.rightBoardZ
    );
    // Wide smooth apex taper so scrubbing back and forth across 50% has zero curl-flip pop
    const apexGate = smoothstep(0.0, 0.28, Math.abs(Math.cos(p * Math.PI)));
    const effectiveCurl = slot.curlAmount * apexGate;
    const liftSign = p <= 0.5 ? 1.0 : -1.0;

    // Gentle non-penetrating conical spine-hinge twist peaking softly in mid-air (sin^1.35)
    const twistSign = (slot.grabV - 0.5) * 2.0;
    const arcBell = Math.pow(Math.sin(p * Math.PI), 1.35);
    u.uTwistRad.value = slot.dir * twistSign * 0.46 * arcBell;

    const depthScaleR = 0.55 + 0.45 * clamp(this.rightStackDepth / 2.2, 0, 1);
    const depthScaleL = 0.55 + 0.45 * clamp(this.leftStackDepth / 2.2, 0, 1);
    const wFront = clamp(
      0.12 + 0.88 * (1 - smoothstep(0, 0.42, p)) + 0.72 * smoothstep(0.62, 0.98, p),
      0,
      1
    );
    const wBack = clamp(
      0.12 + 0.72 * (1 - smoothstep(0.02, 0.38, p)) + 0.88 * smoothstep(0.58, 1.0, p),
      0,
      1
    );

    u.uLeftDepth.value = this.leftStackDepth;
    u.uRightDepth.value = this.rightStackDepth;
    u.uLeftBoardZ.value = this.leftBoardZ;
    u.uRightBoardZ.value = this.rightBoardZ;
    u.uCreaseZ.value = creaseZ;
    u.uCurlAmount.value = effectiveCurl;
    u.uCurlAngle.value = slot.curlAngle;
    u.uCurlPivotU.value = slot.curlPivotU;
    u.uCurlPivotV.value = 0.5;
    u.uCurlSpan.value = slot.curlSpan;
    u.uCurlLiftSign.value = liftSign;
    u.uTurnProgress.value = p;
    u.uSpineAOFront.value = wFront * depthScaleR;
    u.uSpineAOBack.value = wBack * depthScaleL;
  }

  applySpreadTextures(spreadIdx: number): void {
    const total = this.volume.spreads.length;
    this.activeSpreadIndex = clamp(spreadIdx, 0, total - 1);
    this.visualSpreadPos = this.activeSpreadIndex;
    this.spreadInitialized = true;
    this.clearAllLeaves();
    this.syncDecoyTextures(true);

    const depths = this.computeStackDepths(this.activeSpreadIndex);
    this.updateOpenBookGeometry(depths.left, depths.right, this.lastArchScale, 0, 0, 0, 0);
  }

  setHighlighter(color: HighlighterColor): void {
    if (this.highlighter === color) return;
    this.highlighter = color;
    if (color === "none") {
      this.endHighlightStroke();
    }
  }

  /**
   * Live 2D hover peel at any (grabU, grabV) position on the left or right open page.
   * Never spawns a hover leaf while any page turn is in flight — preventing post-turn twitching!
   */
  setHoverPage(dir: 1 | -1 | 0, grabU: number, grabV: number): void {
    if (this.openProgress < 0.94 || this.activeDragSlot !== null || this.isPageTurnActive()) {
      if (this.hoverSlot) {
        this.hoverSlot.phase = "cancelling";
        this.applyCurlTargets(this.hoverSlot, "cancel", grabU, grabV);
      }
      return;
    }

    if (dir === 0) {
      if (this.hoverSlot) {
        this.hoverSlot.phase = "cancelling";
        this.applyCurlTargets(this.hoverSlot, "cancel", grabU, grabV);
      }
      return;
    }

    const nextIdx = this.activeSpreadIndex + dir;
    if (nextIdx < 0 || nextIdx >= this.volume.spreads.length) {
      if (this.hoverSlot) {
        this.hoverSlot.phase = "cancelling";
        this.applyCurlTargets(this.hoverSlot, "cancel", grabU, grabV);
      }
      return;
    }

    // If hovering on a different side than current hover leaf, gracefully relax the old leaf first
    if (this.hoverSlot && (this.hoverSlot.dir !== dir || this.hoverSlot.fromSpread !== this.activeSpreadIndex)) {
      this.hoverSlot.phase = "cancelling";
      this.applyCurlTargets(this.hoverSlot, "cancel", this.hoverSlot.grabU, this.hoverSlot.grabV);
      this.hoverSlot = null;
    }

    if (!this.hoverSlot) {
      const slot = this.acquireIdleSlot();
      if (!slot) return;
      const startP = dir === 1 ? 0 : 1;
      slot.phase = "hover";
      slot.dir = dir;
      slot.fromSpread = this.activeSpreadIndex;
      slot.toSpread = nextIdx;
      slot.commitOnFinish = false;
      slot.progress = startP;
      slot.targetProgress = startP;
      slot.velocity = 0;
      slot.curlAmount = 0;
      slot.curlAngle = (clamp(grabV, 0.05, 0.95) - 0.5) * 2.0 * CURL_TILT_MAX_RAD;
      slot.curlPivotU = HOVER_PIVOT_U;
      slot.curlSpan = BASE_CURL_SPAN;
      slot.delaySec = 0;
      slot.zOrder = this.nextLeafZOrder++;
      slot.onComplete = undefined;

      this.assignSlotTextures(slot, slot.fromSpread, slot.toSpread, dir);
      const creaseZ = computeCreaseZ(
      this.leftStackDepth,
      this.rightStackDepth,
      this.leftBoardZ,
      this.rightBoardZ
    );
      slot.chain.resetToPose(
        startP,
        this.rightStackDepth,
        this.leftStackDepth,
        0.008,
        creaseZ,
        this.leftBoardZ,
        this.rightBoardZ
      );
      this.applyCurlTargets(slot, "hover", grabU, grabV);
      this.pushSlotUniforms(slot);
      slot.mesh.visible = true;
      this.hoverSlot = slot;
      this.syncDecoyTextures();
      return;
    }

    this.hoverSlot.phase = "hover";
    this.applyCurlTargets(this.hoverSlot, "hover", grabU, grabV);
  }

  /**
   * Immediately activates hold-curl on pointerdown (reusing the active hover leaf seamlessly!)
   * so pressing and holding in place dramatically curls the corner/edge up before dragging.
   */
  beginHoldOrDragTurn(dir: 1 | -1, grabU: number, grabV: number): boolean {
    const nextIdx = this.activeSpreadIndex + dir;
    if (nextIdx < 0 || nextIdx >= this.volume.spreads.length) return false;
    if (this.activeDragSlot !== null) return false;
    if (this.getFlyingLeafCount() >= MAX_CONCURRENT_INTERACTIVE_LEAVES) return false;

    let slot: TurningLeafSlot | null = null;
    if (
      this.hoverSlot &&
      this.hoverSlot.dir === dir &&
      this.hoverSlot.fromSpread === this.activeSpreadIndex &&
      this.hoverSlot.toSpread === nextIdx
    ) {
      slot = this.hoverSlot;
      this.hoverSlot = null;
    } else {
      if (this.hoverSlot) {
        this.hoverSlot.phase = "cancelling";
        this.applyCurlTargets(this.hoverSlot, "cancel", this.hoverSlot.grabU, this.hoverSlot.grabV);
        this.hoverSlot = null;
      }
      slot = this.acquireIdleSlot();
      if (!slot) return false;
      const startP = dir === 1 ? 0 : 1;
      slot.dir = dir;
      slot.fromSpread = this.activeSpreadIndex;
      slot.toSpread = nextIdx;
      slot.progress = startP;
      slot.targetProgress = startP;
      slot.velocity = 0;
      slot.curlAmount = 0;
      slot.curlAngle = (clamp(grabV, 0.05, 0.95) - 0.5) * 2.0 * CURL_TILT_MAX_RAD;
      slot.curlPivotU = HOVER_PIVOT_U;
      slot.curlSpan = BASE_CURL_SPAN;
      slot.delaySec = 0;
      slot.zOrder = this.nextLeafZOrder++;
      this.assignSlotTextures(slot, slot.fromSpread, slot.toSpread, dir);
      const creaseZ = computeCreaseZ(
      this.leftStackDepth,
      this.rightStackDepth,
      this.leftBoardZ,
      this.rightBoardZ
    );
      slot.chain.resetToPose(
        startP,
        this.rightStackDepth,
        this.leftStackDepth,
        0.012,
        creaseZ,
        this.leftBoardZ,
        this.rightBoardZ
      );
    }

    slot.phase = "holding";
    slot.commitOnFinish = true;
    slot.onComplete = undefined;
    slot.mesh.visible = true;
    this.applyCurlTargets(slot, "hold", grabU, grabV);
    this.pushSlotUniforms(slot);
    this.activeDragSlot = slot;
    this.syncDecoyTextures();
    return true;
  }

  updateHoldPageTurn(grabU: number, grabV: number): void {
    const slot = this.activeDragSlot;
    if (!slot) return;
    slot.phase = "holding";
    this.applyCurlTargets(slot, "hold", grabU, grabV);
  }

  updateDragPageTurn(progress: number, grabU: number, grabV: number): void {
    const slot = this.activeDragSlot;
    if (!slot) return;
    slot.phase = "dragging";
    slot.targetProgress = clamp(progress, 0.002, 0.998);
    this.applyCurlTargets(slot, "drag", grabU, grabV);
  }

  releaseDragPageTurn(
    commit: boolean,
    onComplete?: (finalIndex: number) => void,
    releaseVelocity = 0
  ): void {
    const slot = this.activeDragSlot;
    if (!slot) return;
    this.activeDragSlot = null;
    slot.commitOnFinish = commit;
    slot.onComplete = onComplete;

    if (commit) {
      slot.phase = "flying";
      slot.targetProgress = slot.dir === 1 ? 1 : 0;
      this.activeSpreadIndex = slot.toSpread;
      this.applyCurlTargets(slot, "fly", slot.grabU, slot.grabV);
    } else {
      slot.phase = "cancelling";
      slot.targetProgress = slot.dir === 1 ? 0 : 1;
      this.applyCurlTargets(slot, "cancel", slot.grabU, slot.grabV);
    }

    const flick = clamp(releaseVelocity, -4.8, 4.8);
    slot.velocity = slot.velocity * 0.45 + flick * 0.55;
    const travelSign = Math.sign(slot.targetProgress - slot.progress);
    if (travelSign !== 0 && (Math.sign(slot.velocity) !== travelSign || Math.abs(slot.velocity) < 0.85)) {
      slot.velocity += travelSign * 0.85;
    }
    this.syncDecoyTextures();
  }

  /**
   * Starts a programmatic page turn (button click, keyboard arrow, or rapid multi-leaf flick).
   * Supports up to 3 overlapping leaves in flight simultaneously, plus multi-leaf cascades for jumps!
   */
  startPageTurn(
    nextIndex: number,
    onComplete?: (finalIndex: number) => void,
    grabV = 0.78
  ): boolean {
    const clamped = clamp(nextIndex, 0, this.volume.spreads.length - 1);
    if (clamped === this.activeSpreadIndex) return false;
    if (this.activeDragSlot !== null) return false;
    if (this.getFlyingLeafCount() >= MAX_CONCURRENT_INTERACTIVE_LEAVES) return false;

    const dir: 1 | -1 = clamped > this.activeSpreadIndex ? 1 : -1;
    const span = Math.abs(clamped - this.activeSpreadIndex);
    const leafCount = Math.min(span, 3);
    const startSpread = this.activeSpreadIndex;

    if (this.hoverSlot) {
      if (leafCount === 1 && this.hoverSlot.dir === dir && this.hoverSlot.toSpread === clamped) {
        const slot = this.hoverSlot;
        this.hoverSlot = null;
        slot.phase = "flying";
        slot.commitOnFinish = true;
        slot.targetProgress = dir === 1 ? 1 : 0;
        slot.velocity = dir * 1.95;
        slot.onComplete = onComplete;
        this.activeSpreadIndex = clamped;
        this.applyCurlTargets(slot, "fly", slot.grabU, grabV);
        this.syncDecoyTextures();
        return true;
      }
      this.hoverSlot.phase = "cancelling";
      this.applyCurlTargets(this.hoverSlot, "cancel", this.hoverSlot.grabU, this.hoverSlot.grabV);
      this.hoverSlot = null;
    }

    let launched = false;
    for (let k = 0; k < leafCount; k += 1) {
      const slot = this.acquireIdleSlot();
      if (!slot) break;
      const fromS = k === 0 ? startSpread : clamp(startSpread + dir * k, 0, this.volume.spreads.length - 1);
      const toS = k === leafCount - 1 ? clamped : clamp(startSpread + dir * (k + 1), 0, this.volume.spreads.length - 1);
      const startP = dir === 1 ? 0 : 1;

      slot.phase = "flying";
      slot.dir = dir;
      slot.fromSpread = fromS;
      slot.toSpread = toS;
      slot.commitOnFinish = true;
      slot.progress = startP;
      slot.targetProgress = dir === 1 ? 1 : 0;
      slot.velocity = dir * 1.95;
      slot.curlAmount = 0.55;
      slot.curlAngle = (clamp(grabV, 0.1, 0.9) - 0.5) * 2.0 * CURL_TILT_MAX_RAD;
      slot.curlPivotU = 0.72;
      slot.curlSpan = BASE_CURL_SPAN;
      slot.delaySec = k * 0.075;
      slot.zOrder = this.nextLeafZOrder++;
      slot.onComplete = k === leafCount - 1 ? onComplete : undefined;

      this.assignSlotTextures(slot, fromS, toS, dir);
      const creaseZ = computeCreaseZ(
      this.leftStackDepth,
      this.rightStackDepth,
      this.leftBoardZ,
      this.rightBoardZ
    );
      slot.chain.resetToPose(
        startP,
        this.rightStackDepth,
        this.leftStackDepth,
        0.012 + k * 0.014,
        creaseZ,
        this.leftBoardZ,
        this.rightBoardZ
      );
      this.applyCurlTargets(slot, "fly", 0.9, grabV);
      this.pushSlotUniforms(slot);
      slot.mesh.visible = slot.delaySec <= 0;
      launched = true;
    }

    if (launched) {
      this.activeSpreadIndex = clamped;
      this.syncDecoyTextures();
    }
    return launched;
  }

  /**
   * Fans 2-4 staggered pages smoothly from right to left when opening straight into a mid/late spread.
   */
  triggerOpenCascade(targetSpread: number): void {
    const clamped = clamp(targetSpread, 0, this.volume.spreads.length - 1);
    this.activeSpreadIndex = clamped;
    this.spreadInitialized = true;
    this.clearAllLeaves();

    if (clamped <= 0) {
      this.visualSpreadPos = 0;
      this.syncDecoyTextures(true);
      return;
    }

    const fanCount = Math.min(clamped, 4);
    this.visualSpreadPos = 0;
    for (let k = 0; k < fanCount; k += 1) {
      const slot = this.acquireIdleSlot();
      if (!slot) break;
      const fromS = Math.round((k / fanCount) * clamped);
      const toS = Math.max(fromS + 1, Math.round(((k + 1) / fanCount) * clamped));
      slot.phase = "flying";
      slot.dir = 1;
      slot.fromSpread = fromS;
      slot.toSpread = clamp(toS, 0, clamped);
      slot.commitOnFinish = true;
      slot.progress = 0;
      slot.targetProgress = 1;
      slot.velocity = 2.15;
      slot.curlAmount = 0.45;
      slot.curlAngle = -0.18;
      slot.curlPivotU = 0.74;
      slot.curlSpan = BASE_CURL_SPAN * 1.15;
      slot.delaySec = 0.14 + k * 0.068;
      slot.zOrder = this.nextLeafZOrder++;
      slot.onComplete = undefined;

      this.assignSlotTextures(slot, slot.fromSpread, slot.toSpread, 1);
      const initCreaseZ = computeCreaseZ(0, this.totalBlockDepth, this.leftBoardZ, this.rightBoardZ);
      slot.chain.resetToPose(
        0,
        this.totalBlockDepth,
        0,
        0.012 + k * 0.014,
        initCreaseZ,
        this.leftBoardZ,
        this.rightBoardZ
      );
      this.applyCurlTargets(slot, "fly", 0.9, 0.62);
      this.pushSlotUniforms(slot);
      slot.mesh.visible = false;
    }
    this.syncDecoyTextures(true);
  }

  advancePageTurn(dt: number): boolean {
    if (this.leafPool.length === 0) return false;
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / steps;

    let anyActive = false;
    let decoysDirty = false;
    const activeSlots: TurningLeafSlot[] = [];
    for (const s of this.leafPool) {
      if (s.phase !== "idle") activeSlots.push(s);
    }

    if (activeSlots.length === 0) {
      // Smoothly settle visualSpreadPos and snap cleanly at exact spread endpoints (e.g. 0 -> pure pastedown)
      const delta = Math.abs(this.visualSpreadPos - this.activeSpreadIndex);
      if (delta > 0 && this.openProgress > 0.95) {
        if (delta <= 0.012) {
          this.visualSpreadPos = this.activeSpreadIndex;
        } else {
          this.visualSpreadPos += (this.activeSpreadIndex - this.visualSpreadPos) * (1 - Math.exp(-8 * dt));
        }
        const depths = this.computeStackDepths(this.visualSpreadPos);
        this.updateOpenBookGeometry(depths.left, depths.right, this.lastArchScale, 0, 0, 0, 0);
        return this.visualSpreadPos !== this.activeSpreadIndex;
      }
      return false;
    }

    // Physically exact Z-layering for simultaneous leaves:
    //  - On the right stack (p < 0.5): earlier spreads sit ABOVE later spreads
    //  - On the left stack  (p >= 0.5): later spreads sit ABOVE earlier spreads
    const minSpreadInAir = Math.min(...activeSlots.map((s) => Math.min(s.fromSpread, s.toSpread)));
    const maxSpreadInAir = Math.max(...activeSlots.map((s) => Math.max(s.fromSpread, s.toSpread)));

    for (let rank = 0; rank < activeSlots.length; rank += 1) {
      const slot = activeSlots[rank]!;
      const leafSpreadId = Math.min(slot.fromSpread, slot.toSpread);
      const physicalRank =
        slot.progress < 0.5 ? maxSpreadInAir - leafSpreadId : leafSpreadId - minSpreadInAir;
      const zOffset = 0.012 + Math.max(0, physicalRank) * 0.018;

      const creaseZ = computeCreaseZ(
      this.leftStackDepth,
      this.rightStackDepth,
      this.leftBoardZ,
      this.rightBoardZ
    );
      if (slot.delaySec > 0) {
        slot.delaySec = Math.max(0, slot.delaySec - dt);
        if (slot.delaySec === 0) {
          slot.chain.resetToPose(
            slot.progress,
            this.rightStackDepth,
            this.leftStackDepth,
            zOffset,
            creaseZ,
            this.leftBoardZ,
            this.rightBoardZ
          );
          slot.mesh.visible = true;
        }
        anyActive = true;
        continue;
      }
      if (!slot.mesh.visible) slot.mesh.visible = true;

      const curlLambda =
        slot.phase === "cancelling"
          ? 17.5
          : slot.phase === "holding"
            ? 14.0
            : slot.phase === "hover"
              ? 15.0
              : 11.0;
      const curlAlpha = 1 - Math.exp(-curlLambda * dt);
      slot.curlAmount += (slot.targetCurlAmount - slot.curlAmount) * curlAlpha;
      slot.curlAngle += (slot.targetCurlAngle - slot.curlAngle) * (1 - Math.exp(-15.0 * dt));
      slot.curlPivotU += (slot.targetCurlPivotU - slot.curlPivotU) * curlAlpha;
      slot.curlSpan += (slot.targetCurlSpan - slot.curlSpan) * curlAlpha;

      if (slot.phase === "dragging") {
        // Critically damped pointer follower (omega = 24, zeta = 1)
        for (let s = 0; s < steps; s += 1) {
          const a = 576 * (slot.targetProgress - slot.progress) - 48 * slot.velocity;
          slot.velocity += a * h;
          slot.progress = clamp(slot.progress + slot.velocity * h, 0.002, 0.998);
        }
      } else if (slot.phase === "flying" || slot.phase === "cancelling") {
        // C2 spring momentum + air-cushion settle (~340ms crisp arc)
        for (let s = 0; s < steps; s += 1) {
          const err = slot.targetProgress - slot.progress;
          const absErr = Math.abs(err);
          const omega = 8.8 + 2.8 * smoothstep(0, 0.35, absErr);
          const zeta = 0.96 + 0.16 * (1 - smoothstep(0, 0.25, absErr));
          const a = omega * omega * err - 2 * zeta * omega * slot.velocity;
          slot.velocity += a * h;
          slot.progress += slot.velocity * h;
          if (slot.progress <= -0.001) {
            slot.progress = 0;
            slot.velocity = 0;
            break;
          }
          if (slot.progress >= 1.001) {
            slot.progress = 1;
            slot.velocity = 0;
            break;
          }
        }
      } else {
        // Hover or stationary hold: leaf stays pinned to its resting side while curl lifts!
        const restP = slot.dir === 1 ? 0 : 1;
        slot.progress = restP;
        slot.velocity = 0;
      }

      slot.chain.step(
        dt,
        slot.progress,
        slot.velocity,
        this.rightStackDepth,
        this.leftStackDepth,
        zOffset,
        creaseZ,
        this.leftBoardZ,
        this.rightBoardZ
      );
      this.pushSlotUniforms(slot);

      const remaining = Math.abs(slot.targetProgress - slot.progress);
      const finishedFlight =
        slot.phase === "flying" && remaining < 0.003 && Math.abs(slot.velocity) < 0.08;
      const finishedCancel =
        slot.phase === "cancelling" &&
        remaining < 0.003 &&
        Math.abs(slot.velocity) < 0.08 &&
        slot.curlAmount < 0.012;

      if (finishedFlight || finishedCancel) {
        const cb = slot.onComplete;
        const finalIdx = slot.commitOnFinish ? slot.toSpread : slot.fromSpread;
        this.releaseSlotToIdle(slot);
        decoysDirty = true;
        cb?.(finalIdx);
      } else {
        anyActive = true;
      }
    }

    if (decoysDirty) {
      this.syncDecoyTextures();
    }

    // Smoothly rebalance left/right static stack thickness during open flight/cascade (zero discrete pop!)
    if (this.openProgress > 0.92) {
      let targetPos = this.activeSpreadIndex;
      for (const s of this.leafPool) {
        if (s.phase === "flying" || s.phase === "dragging") {
          const frac = s.dir === 1 ? s.progress : 1 - s.progress;
          const partial = mix(s.fromSpread, s.toSpread, frac);
          targetPos = partial;
        }
      }
      const nextVis = this.visualSpreadPos + (targetPos - this.visualSpreadPos) * (1 - Math.exp(-7.5 * dt));
      if (Math.abs(nextVis - this.visualSpreadPos) > 0.004) {
        this.visualSpreadPos = nextVis;
        const depths = this.computeStackDepths(this.visualSpreadPos);
        if (
          Math.abs(depths.left - this.leftStackDepth) > 0.003 ||
          Math.abs(depths.right - this.rightStackDepth) > 0.003
        ) {
          this.updateOpenBookGeometry(depths.left, depths.right, this.lastArchScale, 0, 0, 0, 0);
        }
      }
    }

    return anyActive;
  }

  /**
   * Seamless pose-matched closed <-> open cover-swing transition (zero pop-swap!).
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
    // Center the desk-anchored open book smoothly around z = 0 (boards sit at -halfDepth)
    this.openGroup.position.set(-OPEN_BOOK_W * 0.5 * f, 0, -this.totalBlockDepth * 0.45);
    this.openGroup.scale.setScalar(1);

    const archScale = smoothstep(0.14, 0.86, u);
    this.leftStackGroup.rotation.y = phiL * 0.94;
    this.rightStackGroup.rotation.y = -phiR;
    this.openContactShadowMat.opacity = 0.68 * smoothstep(0.28, 1.0, u);

    // Only deform OpenCaseShell + stacks while transitioning (zero idle CPU churn once settled!)
    if (Math.abs(t - prev) > 1e-5 || u < 1) {
      const depths = this.computeStackDepths(this.visualSpreadPos);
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
    const sharedLeafGeoms = getSharedTurningLeafGeometries();
    for (const slot of this.leafPool) {
      slot.chain.dispose();
      slot.bundle.dispose();
      this.openGroup.remove(slot.mesh);
    }
    this.leafPool = [];
    this.frontEndpaperPivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (!Array.isArray(obj.material)) obj.material.dispose();
      }
    });
    this.backEndpaperPivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (!Array.isArray(obj.material)) obj.material.dispose();
      }
    });
    this.openGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry !== sharedLeafGeoms.front && obj.geometry !== sharedLeafGeoms.back) {
          obj.geometry.dispose();
        }
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  }
}
