// Articulated hardcover book combining:
//  1. Closed & flexing hardcover: the continuous rolled-edge case shell
//     (book-geometry.ts, ported from src/press/c/press_book.c) with French-joint
//     vertex hinging + patterned inner endpaper boards + TWO independent halves
//     of the backed text block (front half & back half hinged at the sewn spine),
//     driven by 4 independent damped springs so covers and both paper halves
//     rotate and fan apart naturally whenever the user drags or spins the book.
//  2. Open reading spread: authentic case-bound boards with cloth turn-in borders
//     and inset patterned pastedowns, Smyth-sewn curved page stacks with beveled
//     striated page edges & shifting stack thickness, woven arched headbands,
//     real-time cast shadows, and an inextensible 3D conical-curl turning leaf
//     supporting both click-turn and direct interactive drag-to-turn.
import * as THREE from "three";
import type { VolumeDefinition } from "../content/volumes";
import {
  BOARD_X,
  BOOK_MODEL_THICKNESS,
  CASE_R,
  FORE_EDGE,
  getSharedBookMaps,
  getSplitBookGeometries,
  HALF_HEIGHT,
  JOINT_END,
  PAGE_SPINE
} from "./book-geometry";
import {
  createBookShaderMaterial,
  updateBookShaderLights,
  type BookAtlasTextures,
  type BookLightRigInput
} from "./book-shader";
import {
  createBookAtlasTextures,
  paintSpreadPageTexture,
  type HighlighterColor
} from "./cover-painter";

const BOOK_H = 23.68;
const BOOK_W = 15.91;
const BOARD_T = 0.28;
const SQUARE = 0.62;
const PAGE_H = BOOK_H - SQUARE * 2;
const PAGE_W = BOOK_W - SQUARE;

const STATIC_SEGS_X = 32;
const STATIC_SEGS_Y = 8;
const TURN_SEGS_X = 48;
const TURN_SEGS_Y = 28;
const LEAF_THICKNESS_OFFSET = 0.018;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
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
 * Physically motivated Smyth-sewn open-book page arch resting atop the inner
 * board pastedown (z = 0). Dips steeply into the sewn spine gutter (u = 0),
 * swells into a full pillow arch that catches raking light along the inner
 * shoulder, and settles smoothly onto the fore-edge stack.
 */
const computeStaticPageZ = (u: number, stackDepth: number): number => {
  if (stackDepth <= 0.001) return 0.02;
  const safeU = clamp(u, 0, 1);
  const archAmp = Math.min(1.42, 0.34 + stackDepth * 0.44);
  const shoulder = Math.sin(Math.pow(safeU, 0.46) * Math.PI) * archAmp;
  const bodyRise = stackDepth * (1 - Math.exp(-safeU * 7.2));
  return 0.05 + bodyRise + shoulder;
};

const computeStaticSlopeAngle = (u: number, stackDepth: number, side: "left" | "right"): number => {
  const eps = 0.004;
  const u0 = clamp(u - eps, 0, 1);
  const u1 = clamp(u + eps, 0, 1);
  const dz = computeStaticPageZ(u1, stackDepth) - computeStaticPageZ(u0, stackDepth);
  const dx = Math.max(0.0001, (u1 - u0) * PAGE_W);
  const rightSlope = Math.atan2(dz, dx);
  return side === "right" ? rightSlope : Math.PI - rightSlope;
};

const updateCurvedPageGeometry = (
  geom: THREE.BufferGeometry,
  side: "left" | "right",
  stackDepth: number
): void => {
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const cols = STATIC_SEGS_X + 1;
  const rows = STATIC_SEGS_Y + 1;
  for (let iy = 0; iy < rows; iy += 1) {
    const v = iy / STATIC_SEGS_Y;
    const y = (0.5 - v) * PAGE_H;
    for (let ix = 0; ix < cols; ix += 1) {
      const t = ix / STATIC_SEGS_X;
      if (side === "right") {
        pos.setXYZ(iy * cols + ix, t * PAGE_W, y, computeStaticPageZ(t, stackDepth));
      } else {
        const u = 1 - t;
        pos.setXYZ(iy * cols + ix, -u * PAGE_W, y, computeStaticPageZ(u, stackDepth));
      }
    }
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
};

const createCurvedStackWallsGeometry = (
  side: "left" | "right",
  stackDepth: number
): THREE.BufferGeometry => {
  const sign = side === "right" ? 1 : -1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    u0: [number, number],
    u1: [number, number],
    u2: [number, number],
    u3: [number, number]
  ) => {
    const base = positions.length / 3;
    positions.push(...p0, ...p1, ...p2, ...p3);
    uvs.push(...u0, ...u1, ...u2, ...u3);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const halfH = PAGE_H * 0.5;
  const safeDepth = Math.max(0.02, stackDepth);
  // Subtle physical splay: bottom sheets sit slightly further out than top sheet
  const foreBevel = Math.min(0.46, safeDepth * 0.18);
  const vScale = clamp(safeDepth / 2.4, 0.14, 1.0);

  for (let i = 0; i < STATIC_SEGS_X; i += 1) {
    const u0 = i / STATIC_SEGS_X;
    const u1 = (i + 1) / STATIC_SEGS_X;
    const xTop0 = sign * u0 * PAGE_W;
    const xTop1 = sign * u1 * PAGE_W;
    const xBot0 = sign * (u0 * (PAGE_W + foreBevel));
    const xBot1 = sign * (u1 * (PAGE_W + foreBevel));
    const zTop0 = computeStaticPageZ(u0, safeDepth);
    const zTop1 = computeStaticPageZ(u1, safeDepth);
    const zBot0 = 0.02;
    const zBot1 = 0.02;

    if (side === "right") {
      // Head (top +Y) edge
      pushQuad(
        [xTop0, halfH, zTop0],
        [xTop1, halfH, zTop1],
        [xBot1, halfH, zBot1],
        [xBot0, halfH, zBot0],
        [u0, 0],
        [u1, 0],
        [u1, vScale],
        [u0, vScale]
      );
      // Tail (bottom -Y) edge — prominently visible from editorial tilt!
      pushQuad(
        [xBot0, -halfH, zBot0],
        [xBot1, -halfH, zBot1],
        [xTop1, -halfH, zTop1],
        [xTop0, -halfH, zTop0],
        [u0, vScale],
        [u1, vScale],
        [u1, 0],
        [u0, 0]
      );
    } else {
      pushQuad(
        [xTop1, halfH, zTop1],
        [xTop0, halfH, zTop0],
        [xBot0, halfH, zBot0],
        [xBot1, halfH, zBot1],
        [u1, 0],
        [u0, 0],
        [u0, vScale],
        [u1, vScale]
      );
      pushQuad(
        [xBot1, -halfH, zBot1],
        [xBot0, -halfH, zBot0],
        [xTop0, -halfH, zTop0],
        [xTop1, -halfH, zTop1],
        [u1, vScale],
        [u0, vScale],
        [u0, 0],
        [u1, 0]
      );
    }
  }

  // Beveled fore-edge page-block wall
  const xForeTop = sign * PAGE_W;
  const xForeBot = sign * (PAGE_W + foreBevel);
  const zTopF = computeStaticPageZ(1, safeDepth);
  if (side === "right") {
    pushQuad(
      [xForeTop, -halfH, zTopF],
      [xForeBot, -halfH, 0.02],
      [xForeBot, halfH, 0.02],
      [xForeTop, halfH, zTopF],
      [0, 0],
      [0, vScale],
      [1, vScale],
      [1, 0]
    );
  } else {
    pushQuad(
      [xForeTop, halfH, zTopF],
      [xForeBot, halfH, 0.02],
      [xForeBot, -halfH, 0.02],
      [xForeTop, -halfH, zTopF],
      [1, 0],
      [1, vScale],
      [0, vScale],
      [0, 0]
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
};

/**
 * Creates a matching pair of outward-facing BufferGeometries for the turning
 * leaf: front (recto) with u = 0..1 from spine to fore-edge, and back (verso)
 * with reversed triangle winding and flipped u = 1..0 so left-page textures
 * read upright and un-mirrored with true outward normals for lighting & shadows.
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
      // Back side (verso) maps left-page texture: u=1 at spine (ix=0), u=0 at left fore-edge (ix=last)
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
      // FrontSide (normal +Z when flat on right stack)
      frontIdx.push(a, c, b, b, c, d);
      // Reversed winding for BackSide (normal -Z when flat on right, +Z when turned onto left!)
      backIdx.push(a, b, c, b, d, c);
    }
  }

  const front = new THREE.BufferGeometry();
  front.setAttribute("position", new THREE.BufferAttribute(frontPos, 3));
  front.setAttribute("uv", new THREE.BufferAttribute(frontUv, 2));
  front.setIndex(frontIdx);

  const back = new THREE.BufferGeometry();
  back.setAttribute("position", new THREE.BufferAttribute(backPos, 3));
  back.setAttribute("uv", new THREE.BufferAttribute(backUv, 2));
  back.setIndex(backIdx);

  return { front, back };
};

/**
 * Inextensible arc-length-preserving spine-hinged S-curve page-turn deformation.
 * Matches real bound paper mechanics: the full sheet lifts cleanly as one
 * continuous sculptural S-arch anchored at the spine (u = 0), with a subtle
 * vertical phase twist guided by `grabV` (never pinching into a distorted
 * corner fold), and strictly clears both static page stacks at every angle so
 * zero z-clipping can ever occur.
 */
const updateTurningLeafGeometry = (
  frontGeom: THREE.BufferGeometry,
  backGeom: THREE.BufferGeometry,
  turnProgress: number,
  grabV: number,
  motionDir: 1 | -1,
  rightDepth: number,
  leftDepth: number
): void => {
  const fPos = frontGeom.attributes.position as THREE.BufferAttribute;
  const bPos = backGeom.attributes.position as THREE.BufferAttribute;
  const cols = TURN_SEGS_X + 1;
  const rows = TURN_SEGS_Y + 1;
  const p = clamp(turnProgress, 0, 1);
  const gV = clamp(grabV, 0.08, 0.92);
  const globalLift = Math.sin(p * Math.PI);
  // Subtle grab-height bias: top drag leads slightly at top, bottom drag leads slightly at bottom
  const grabSign = clamp((gV - 0.5) * 2, -1, 1);
  const ds = (PAGE_W * 1.018) / TURN_SEGS_X;

  for (let iy = 0; iy < rows; iy += 1) {
    const v = iy / TURN_SEGS_Y; // 0 = top (+Y), 1 = bottom (-Y)
    const baseY = (0.5 - v) * PAGE_H;

    // Gentle vertical phase twist (±5.5% max) so outer vertical edge stays clean & sculptural
    const rowBias = (v - 0.5) * grabSign * 0.11 * globalLift;
    const pRow = clamp(p + rowBias, 0, 1);
    const rowLift = Math.sin(pRow * Math.PI);
    const tBase = smoothstep(0, 1, pRow);

    let x = 0;
    let z = 0.085 + 0.04 * globalLift;

    const restRightBlend = 1 - smoothstep(0, 0.035, pRow);
    const restLeftBlend = 1 - smoothstep(0, 0.035, 1 - pRow);

    for (let ix = 0; ix < cols; ix += 1) {
      const u = ix / TURN_SEGS_X;
      if (ix > 0) {
        const thetaR = computeStaticSlopeAngle(u, rightDepth, "right");
        const thetaL = computeStaticSlopeAngle(u, leftDepth, "left");
        let theta = thetaR + (thetaL - thetaR) * tBase;

        // Continuous S-curve flexural bend along u:
        //  - Convex arch rising out of the spine gutter across u = 0.15..0.72
        //  - Graceful trailing air-resistance flare near fore-edge u -> 1
        const sWave =
          motionDir * (0.34 * Math.sin(u * Math.PI) - 0.28 * Math.pow(u, 2.2)) * rowLift;
        theta += sWave;

        // Keep local slope strictly inside [thetaR, thetaL] so sheet NEVER dips below either stack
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
        const rz = computeStaticPageZ(u, rightDepth) + 0.045;
        fx = fx * (1 - restRightBlend) + rx * restRightBlend;
        fz = fz * (1 - restRightBlend) + rz * restRightBlend;
      } else if (restLeftBlend > 0) {
        const lx = -u * PAGE_W;
        const lz = computeStaticPageZ(u, leftDepth) + 0.045;
        fx = fx * (1 - restLeftBlend) + lx * restLeftBlend;
        fz = fz * (1 - restLeftBlend) + lz * restLeftBlend;
      }

      // Ironclad non-intersection floor: always clear the static page surface below by >= 0.45 mm
      const horizU = clamp(Math.abs(fx) / PAGE_W, 0, 1);
      const underlyingDepth = fx >= 0 ? rightDepth : leftDepth;
      const floorZ = computeStaticPageZ(horizU, underlyingDepth) + 0.045;
      fz = Math.max(fz, floorZ);

      fPos.setXYZ(iy * cols + ix, fx, baseY, fz);
    }
  }

  fPos.needsUpdate = true;
  frontGeom.computeVertexNormals();
  frontGeom.computeBoundingSphere();

  // Offset verso vertices cleanly by -normal * thickness so both sides cast & receive crisp lighting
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
}

export class ArticulatedBook {
  readonly root = new THREE.Group();
  readonly volume: VolumeDefinition;
  readonly closedMaterial: THREE.ShaderMaterial;

  private readonly atlas: BookAtlasTextures;
  private readonly closedGroup = new THREE.Group();
  private readonly caseMesh: THREE.Mesh;
  private readonly frontEndpaperPivot = new THREE.Group();
  private readonly backEndpaperPivot = new THREE.Group();
  private readonly frontPagesPivot = new THREE.Group();
  private readonly backPagesPivot = new THREE.Group();

  private readonly openGroup = new THREE.Group();
  private readonly leftBoardPivot = new THREE.Group();
  private readonly rightBoardPivot = new THREE.Group();
  private readonly leftStackGroup = new THREE.Group();
  private readonly rightStackGroup = new THREE.Group();
  private readonly leftTopMesh: THREE.Mesh;
  private readonly rightTopMesh: THREE.Mesh;
  private readonly leftWallsMesh: THREE.Mesh;
  private readonly rightWallsMesh: THREE.Mesh;
  private readonly leftPageMat: THREE.MeshStandardMaterial;
  private readonly rightPageMat: THREE.MeshStandardMaterial;
  private readonly totalBlockDepth: number;
  private leftStackDepth = 0;
  private rightStackDepth = 2.2;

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

  // Turning leaf state (supports animated click-turn, live interactive drag-to-turn, and subtle hover peek)
  private turnActive = false;
  private turnDragging = false;
  private turnDirection: 1 | -1 = 1;
  private turnCommit = true;
  private turnProgress = 0;
  private turnTargetProgress = 0;
  private turnGrabV = 0.78;
  private targetSpreadIndex = 0;
  private onTurnComplete: ((finalIndex: number) => void) | undefined = undefined;

  private peekDir: 1 | -1 | 0 = 0;
  private peekAmount = 0;
  private peekTarget = 0;
  private peekGrabV = 0.78;

  constructor({ volume }: ArticulatedBookOptions) {
    this.volume = volume;
    this.atlas = createBookAtlasTextures(volume);
    const shared = getSharedBookMaps();
    const split = getSplitBookGeometries();
    const widen = volume.theme.thickness / BOOK_MODEL_THICKNESS;
    this.totalBlockDepth = Math.max(1.85, (volume.theme.thickness - BOARD_T * 2) * 0.86);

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
      roughness: 0.92,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.018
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

    const frontPagesMesh = new THREE.Mesh(split.frontPagesGeom, this.closedMaterial);
    frontPagesMesh.castShadow = true;
    this.frontPagesPivot.position.set(0, 0, PAGE_SPINE);
    this.frontPagesPivot.add(frontPagesMesh);
    closedInner.add(this.frontPagesPivot);

    const backPagesMesh = new THREE.Mesh(split.backPagesGeom, this.closedMaterial);
    backPagesMesh.castShadow = true;
    this.backPagesPivot.position.set(0, 0, PAGE_SPINE);
    this.backPagesPivot.add(backPagesMesh);
    closedInner.add(this.backPagesPivot);

    this.root.add(this.closedGroup);

    // --- 2. Sculpted Open-Book Reading Spread ---
    const clothCol = new THREE.Color(volume.theme.cloth);
    const boardClothMat = new THREE.MeshStandardMaterial({
      color: clothCol,
      roughness: 0.86,
      metalness: 0.02,
      bumpMap: shared.bumpBuckram,
      bumpScale: 0.04
    });
    const edgesMat = new THREE.MeshStandardMaterial({
      map: this.atlas.pageEdges,
      roughness: 0.94,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.015
    });
    const headbandMat = new THREE.MeshStandardMaterial({
      map: this.atlas.headband,
      roughness: 0.88,
      metalness: 0.0
    });

    // Open boards with dark cloth turn-in framing an inset patterned pastedown!
    const boardGeom = new THREE.BoxGeometry(BOOK_W, BOOK_H, BOARD_T);
    const turnIn = 0.22;
    const pastedownW = BOOK_W - turnIn;
    const pastedownH = BOOK_H - turnIn * 2;
    const pastedownGeom = new THREE.PlaneGeometry(pastedownW, pastedownH);

    const leftBoard = new THREE.Mesh(boardGeom, boardClothMat);
    leftBoard.position.set(-BOOK_W * 0.5 - 0.14, 0, -BOARD_T * 0.5);
    leftBoard.castShadow = true;
    leftBoard.receiveShadow = true;
    const leftPastedown = new THREE.Mesh(pastedownGeom, endpaperMat);
    leftPastedown.position.set(-pastedownW * 0.5 - 0.14, 0, 0.014);
    leftPastedown.receiveShadow = true;
    this.leftBoardPivot.add(leftBoard, leftPastedown);

    const rightBoard = new THREE.Mesh(boardGeom, boardClothMat);
    rightBoard.position.set(BOOK_W * 0.5 + 0.14, 0, -BOARD_T * 0.5);
    rightBoard.castShadow = true;
    rightBoard.receiveShadow = true;
    const rightPastedown = new THREE.Mesh(pastedownGeom, endpaperMat);
    rightPastedown.position.set(pastedownW * 0.5 + 0.14, 0, 0.014);
    rightPastedown.receiveShadow = true;
    this.rightBoardPivot.add(rightBoard, rightPastedown);

    // Open rounded cloth spine hollow & woven endbands visible at top/bottom gutter
    const spineHollowGeom = new THREE.CylinderGeometry(
      1.15,
      1.15,
      BOOK_H,
      20,
      1,
      true,
      Math.PI * 0.68,
      Math.PI * 0.64
    );
    const spineHollow = new THREE.Mesh(spineHollowGeom, boardClothMat);
    spineHollow.position.set(0, 0, 0.55);
    spineHollow.castShadow = true;
    spineHollow.receiveShadow = true;

    const bandArcGeom = new THREE.TorusGeometry(0.76, 0.15, 10, 20, Math.PI * 0.72);
    const topBand = new THREE.Mesh(bandArcGeom, headbandMat);
    topBand.rotation.x = Math.PI * 0.5;
    topBand.rotation.z = Math.PI * 1.14;
    topBand.position.set(0, PAGE_H * 0.5 + 0.04, 0.44);
    const botBand = new THREE.Mesh(bandArcGeom, headbandMat);
    botBand.rotation.x = Math.PI * 0.5;
    botBand.rotation.z = Math.PI * 1.14;
    botBand.position.set(0, -PAGE_H * 0.5 - 0.04, 0.44);

    // Tactile uncoated book paper materials catching warm directional & cursor-tracked sheen
    this.leftPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.66,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.044
    });
    this.rightPageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.66,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.044
    });

    const leftTopGeom = new THREE.PlaneGeometry(PAGE_W, PAGE_H, STATIC_SEGS_X, STATIC_SEGS_Y);
    this.leftTopMesh = new THREE.Mesh(leftTopGeom, this.leftPageMat);
    this.leftTopMesh.receiveShadow = true;
    this.leftWallsMesh = new THREE.Mesh(
      createCurvedStackWallsGeometry("left", this.totalBlockDepth * 0.5),
      edgesMat
    );
    this.leftWallsMesh.castShadow = true;
    this.leftWallsMesh.receiveShadow = true;
    this.leftStackGroup.add(this.leftTopMesh, this.leftWallsMesh);

    const rightTopGeom = new THREE.PlaneGeometry(PAGE_W, PAGE_H, STATIC_SEGS_X, STATIC_SEGS_Y);
    this.rightTopMesh = new THREE.Mesh(rightTopGeom, this.rightPageMat);
    this.rightTopMesh.receiveShadow = true;
    this.rightWallsMesh = new THREE.Mesh(
      createCurvedStackWallsGeometry("right", this.totalBlockDepth),
      edgesMat
    );
    this.rightWallsMesh.castShadow = true;
    this.rightWallsMesh.receiveShadow = true;
    this.rightStackGroup.add(this.rightTopMesh, this.rightWallsMesh);

    // High-resolution dual-sided outward-normal turning leaf (casts & receives real-time shadows!)
    const turnGeoms = createTurningLeafGeometries();
    this.turningFrontGeom = turnGeoms.front;
    this.turningBackGeom = turnGeoms.back;
    this.turningFrontMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.66,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.044,
      side: THREE.FrontSide
    });
    this.turningBackMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.66,
      metalness: 0.0,
      bumpMap: shared.bumpPaper,
      bumpScale: 0.044,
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
      this.leftBoardPivot,
      this.rightBoardPivot,
      spineHollow,
      topBand,
      botBand,
      this.leftStackGroup,
      this.rightStackGroup,
      this.turningLeafFront,
      this.turningLeafBack
    );
    this.openGroup.visible = false;
    this.root.add(this.openGroup);

    this.applySpreadTextures(0);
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
    const openFan = this.openProgress < 0.35 ? (this.openProgress / 0.35) * 0.58 : 0.58;

    const frontCover = clamp(this.frontCoverSpring.angle + openFan, 0, 1.35);
    const backCover = clamp(this.backCoverSpring.angle + openFan * 0.85, 0, 1.35);
    const frontPaper = clamp(
      Math.min(this.frontPaperSpring.angle + openFan * 0.52, Math.max(0, frontCover - 0.028)),
      0,
      1.15
    );
    const backPaper = clamp(
      Math.min(this.backPaperSpring.angle + openFan * 0.48, Math.max(0, backCover - 0.028)),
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
    updateBookShaderLights(this.closedMaterial, input);
  }

  private computeStackDepths(spreadIdx: number): { left: number; right: number } {
    const total = this.volume.spreads.length;
    if (total <= 1) {
      return { left: this.totalBlockDepth * 0.5, right: this.totalBlockDepth * 0.5 };
    }
    if (spreadIdx <= 0) {
      // Spread 0: flat patterned pastedown on left board, full text block on right!
      return { left: 0, right: this.totalBlockDepth };
    }
    if (spreadIdx >= total - 1) {
      // Final spread: full text block on left, flat patterned pastedown on right!
      return { left: this.totalBlockDepth, right: 0 };
    }
    // Spread 1 starts with a crisp thin signature (~9%) so pastedown frames the left page!
    const frac = 0.09 + ((spreadIdx - 1) / Math.max(1, total - 2)) * 0.84;
    return {
      left: this.totalBlockDepth * frac,
      right: this.totalBlockDepth * (1 - frac)
    };
  }

  private rebuildStaticStacks(leftDepth: number, rightDepth: number): void {
    this.leftStackDepth = leftDepth;
    this.rightStackDepth = rightDepth;

    this.leftStackGroup.visible = leftDepth > 0.005;
    if (this.leftStackGroup.visible) {
      updateCurvedPageGeometry(this.leftTopMesh.geometry, "left", leftDepth);
      const oldLeftWalls = this.leftWallsMesh.geometry;
      this.leftWallsMesh.geometry = createCurvedStackWallsGeometry("left", leftDepth);
      oldLeftWalls.dispose();
    }

    this.rightStackGroup.visible = rightDepth > 0.005;
    if (this.rightStackGroup.visible) {
      updateCurvedPageGeometry(this.rightTopMesh.geometry, "right", rightDepth);
      const oldRightWalls = this.rightWallsMesh.geometry;
      this.rightWallsMesh.geometry = createCurvedStackWallsGeometry("right", rightDepth);
      oldRightWalls.dispose();
    }
  }

  private getSpreadTexture(spreadIdx: number, side: "left" | "right"): THREE.CanvasTexture {
    const safeIdx = clamp(spreadIdx, 0, this.volume.spreads.length - 1);
    const key = `${safeIdx}:${side}:${this.highlighter}`;
    const cached = this.spreadCache.get(key);
    if (cached) return cached;
    const spread = this.volume.spreads[safeIdx]!;
    const page = side === "left" ? spread.left : spread.right;
    // Pass the opposite side of the SAME physical leaf for subtle verso show-through!
    let versoBleedKind: VolumeDefinition["spreads"][number]["left"]["kind"] | undefined;
    if (side === "left" && safeIdx > 0) {
      versoBleedKind = this.volume.spreads[safeIdx - 1]?.right.kind;
    } else if (side === "right" && safeIdx + 1 < this.volume.spreads.length) {
      versoBleedKind = this.volume.spreads[safeIdx + 1]?.left.kind;
    }
    const tex = paintSpreadPageTexture(this.volume, page, side, this.highlighter, versoBleedKind);
    this.spreadCache.set(key, tex);
    return tex;
  }

  applySpreadTextures(spreadIdx: number): void {
    const total = this.volume.spreads.length;
    this.activeSpreadIndex = clamp(spreadIdx, 0, total - 1);
    this.leftPageMat.map = this.getSpreadTexture(this.activeSpreadIndex, "left");
    this.leftPageMat.needsUpdate = true;
    this.rightPageMat.map = this.getSpreadTexture(this.activeSpreadIndex, "right");
    this.rightPageMat.needsUpdate = true;

    const depths = this.computeStackDepths(this.activeSpreadIndex);
    this.rebuildStaticStacks(depths.left, depths.right);
  }

  setHighlighter(color: HighlighterColor): void {
    if (this.highlighter === color) return;
    this.highlighter = color;
    this.applySpreadTextures(this.activeSpreadIndex);
  }

  private setupLeafTexturesForTurn(fromIdx: number, toIdx: number, dir: 1 | -1): void {
    if (dir === 1) {
      // Lifting the right page of `fromIdx` (front) to reveal `toIdx.right` underneath,
      // while the back of the lifted sheet is `toIdx.left`!
      this.turningFrontMat.map = this.getSpreadTexture(fromIdx, "right");
      this.turningBackMat.map = this.getSpreadTexture(toIdx, "left");
      this.leftPageMat.map = this.getSpreadTexture(fromIdx, "left");
      this.rightPageMat.map = this.getSpreadTexture(toIdx, "right");
      const fromDepths = this.computeStackDepths(fromIdx);
      const toDepths = this.computeStackDepths(toIdx);
      this.rebuildStaticStacks(fromDepths.left, toDepths.right);
    } else {
      // Lifting the left page of `fromIdx` (back) to reveal `toIdx.left` underneath,
      // while the front of the lifted sheet is `toIdx.right`!
      this.turningBackMat.map = this.getSpreadTexture(fromIdx, "left");
      this.turningFrontMat.map = this.getSpreadTexture(toIdx, "right");
      this.leftPageMat.map = this.getSpreadTexture(toIdx, "left");
      this.rightPageMat.map = this.getSpreadTexture(fromIdx, "right");
      const fromDepths = this.computeStackDepths(fromIdx);
      const toDepths = this.computeStackDepths(toIdx);
      this.rebuildStaticStacks(toDepths.left, fromDepths.right);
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
    this.turnGrabV = clamp(grabV, 0.1, 0.9);
    this.onTurnComplete = onComplete;

    this.setupLeafTexturesForTurn(this.activeSpreadIndex, clamped, this.turnDirection);
    updateTurningLeafGeometry(
      this.turningFrontGeom,
      this.turningBackGeom,
      this.turnProgress,
      this.turnGrabV,
      this.turnDirection,
      this.rightStackDepth,
      this.leftStackDepth
    );
    return true;
  }

  /**
   * Begins an interactive pointer-dragged page turn (forward `dir = 1` from right
   * to left, or backward `dir = -1` from left to right).
   */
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
    this.onTurnComplete = undefined;

    this.setupLeafTexturesForTurn(this.activeSpreadIndex, nextIndex, dir);
    updateTurningLeafGeometry(
      this.turningFrontGeom,
      this.turningBackGeom,
      this.turnProgress,
      this.turnGrabV,
      this.turnDirection,
      this.rightStackDepth,
      this.leftStackDepth
    );
    return true;
  }

  updateDragPageTurn(progress: number, grabV: number): void {
    if (!this.turnActive || !this.turnDragging) return;
    this.turnTargetProgress = clamp(progress, 0.005, 0.995);
    this.turnGrabV = clamp(grabV, 0.08, 0.92);
  }

  releaseDragPageTurn(
    commit: boolean,
    onComplete?: (finalIndex: number) => void
  ): void {
    if (!this.turnActive || !this.turnDragging) return;
    this.turnDragging = false;
    this.turnCommit = commit;
    this.onTurnComplete = onComplete;
    if (commit) {
      this.turnTargetProgress = this.turnDirection === 1 ? 1 : 0;
    } else {
      this.turnTargetProgress = this.turnDirection === 1 ? 0 : 1;
    }
  }

  /**
   * Subtle inviting corner-lift preview when hovering the outer margin of a
   * turnable page while the book is open and idle.
   */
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

  advancePageTurn(dt: number): boolean {
    if (this.turnActive) {
      if (this.turnDragging) {
        // Smoothly follow pointer drag without abrupt jumps
        const alpha = 1 - Math.exp(-22 * dt);
        this.turnProgress += (this.turnTargetProgress - this.turnProgress) * alpha;
        updateTurningLeafGeometry(
          this.turningFrontGeom,
          this.turningBackGeom,
          this.turnProgress,
          this.turnGrabV,
          this.turnDirection,
          this.rightStackDepth,
          this.leftStackDepth
        );
        return true;
      }

      const stepSign = this.turnTargetProgress >= this.turnProgress ? 1 : -1;
      const dist = Math.abs(this.turnTargetProgress - this.turnProgress);
      // Fast natural settle speed with gentle deceleration near landing
      const speed = 1.65 + Math.min(1.6, dist * 1.9);
      this.turnProgress += stepSign * dt * speed;

      const done =
        (stepSign > 0 && this.turnProgress >= this.turnTargetProgress) ||
        (stepSign < 0 && this.turnProgress <= this.turnTargetProgress);

      if (done) {
        this.turnActive = false;
        this.turnDragging = false;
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
      updateTurningLeafGeometry(
        this.turningFrontGeom,
        this.turningBackGeom,
        t,
        this.turnGrabV,
        this.turnDirection,
        this.rightStackDepth,
        this.leftStackDepth
      );
      return true;
    }

    // Smoothly step subtle hover corner-peek when idle
    if (this.peekDir !== 0) {
      const alpha = 1 - Math.exp(-12 * dt);
      this.peekAmount += (this.peekTarget - this.peekAmount) * alpha;
      if (this.peekAmount < 0.002 && this.peekTarget === 0) {
        this.clearHoverCornerPeek(true);
        return false;
      }
      const p = this.peekDir === 1 ? this.peekAmount : 1 - this.peekAmount;
      updateTurningLeafGeometry(
        this.turningFrontGeom,
        this.turningBackGeom,
        p,
        this.peekGrabV,
        this.peekDir,
        this.rightStackDepth,
        this.leftStackDepth
      );
      return true;
    }

    return false;
  }

  setOpenProgress(raw: number): void {
    const t = clamp(raw, 0, 1);
    this.openProgress = t;

    if (t < 0.35) {
      const sub = t / 0.35;
      this.closedGroup.visible = true;
      this.openGroup.visible = false;
      this.closedGroup.rotation.y = -sub * 0.42;
      this.closedGroup.scale.setScalar(1 - sub * 0.04);
      this.applyHingeAngles();
    } else {
      const sub = (t - 0.35) / 0.65;
      const ease = 1 - Math.pow(1 - sub, 3);
      this.closedGroup.visible = false;
      this.openGroup.visible = true;
      const fold = (1 - ease) * 0.85;
      this.leftBoardPivot.rotation.y = fold;
      this.rightBoardPivot.rotation.y = -fold;
      this.leftStackGroup.rotation.y = fold * 0.92;
      this.rightStackGroup.rotation.y = -fold * 0.92;
      this.openGroup.scale.setScalar(0.94 + 0.06 * ease);
    }
  }

  getOpenProgress(): number {
    return this.openProgress;
  }

  dispose(): void {
    this.atlas.dispose();
    this.spreadCache.forEach((tex) => tex.dispose());
    this.spreadCache.clear();
    this.closedMaterial.dispose();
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
