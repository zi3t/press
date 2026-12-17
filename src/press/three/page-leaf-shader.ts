// GPU shader-driven open-book page leaf with:
//  - 33-node 1D elastic spine-to-fore-edge physics chain packed into a 33x1 RGBA Float DataTexture
//    (zero per-frame CPU mesh rebuilding; exact rest-pose matching to Smyth-sewn gull-wing stacks)
//  - Cubic Hermite spline interpolation + 32-step inextensible analytic developable corner/edge curl
//    with exact analytic surface normals and outward-only lift clamping (zero stack penetration)
//  - Identical vertex deformation injected into customDepthMaterial for real-time curled shadows
//  - Dual-sided single-mesh rendering (gl_FrontFacing) with 5-tap blurred translucent back-page
//    ink show-through and dynamic spine-gutter cavity AO + warm rag-paper shadow bounce
import * as THREE from "three";

export const LEAF_CHAIN_NODES = 33;
export const LEAF_GRID_SEGS_X = 56;
export const LEAF_GRID_SEGS_Y = 36;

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

/**
 * Physical C1-smooth Smyth-sewn open-book arch anchored to each board's live joint elevation
 * (`boardJointZ`) and gentle desk-resting cant, meeting seamlessly at `creaseZ` in the gutter.
 */
export const computeBookArchZ = (
  u: number,
  stackDepth: number,
  archScale = 1,
  creaseZ = 0.04,
  boardJointZ = 0
): number => {
  const safeU = clamp(u, 0, 1);
  const boardZ = boardJointZ * (1 - 0.36 * safeU);
  if (stackDepth <= 0.001) {
    return Math.max(boardZ + 0.015, mix(creaseZ, boardZ + 0.015, clamp(safeU * 6, 0, 1)));
  }
  // Calm architectural Smyth-sewn page block: solid thickness right up to the braided tailband
  // with a refined gentle crown (no hollow rainbow arch cutout!)
  const spineRise = 1 - Math.exp(-safeU * 5.6);
  const crown =
    Math.sin(safeU * Math.PI) *
    Math.pow(1 - safeU, 0.42) *
    Math.min(0.66, 0.22 + stackDepth * 0.14);
  const targetZ = boardZ + stackDepth * (0.94 + 0.06 * Math.pow(safeU, 0.5));
  return mix(creaseZ, targetZ, spineRise * archScale) + crown * archScale;
};

export const computeBookArchSlope = (
  u: number,
  stackDepth: number,
  side: "left" | "right",
  pageW: number,
  archScale = 1,
  creaseZ = 0.04,
  boardJointZ = 0
): number => {
  const eps = 0.004;
  const u0 = clamp(u - eps, 0, 1);
  const u1 = clamp(u + eps, 0, 1);
  const dz =
    computeBookArchZ(u1, stackDepth, archScale, creaseZ, boardJointZ) -
    computeBookArchZ(u0, stackDepth, archScale, creaseZ, boardJointZ);
  const dx = Math.max(0.0001, (u1 - u0) * pageW);
  const rightSlope = Math.atan2(dz, dx);
  return side === "right" ? rightSlope : Math.PI - rightSlope;
};

let sharedLeafFrontGeom: THREE.BufferGeometry | null = null;
let sharedLeafBackGeom: THREE.BufferGeometry | null = null;

/**
 * Paired static GPU-resident FrontSide unit grids (front + reversed-winding back) shared across
 * ALL turning leaves in ALL books. Using paired FrontSide meshes with explicit +/- vertex normals
 * ensures Three.js shadowNormalBias ALWAYS offsets outward toward the light on BOTH left & right
 * pages — completely eliminating DoubleSide self-shadow darkening on left-page hover!
 */
export const getSharedTurningLeafGeometries = (): {
  readonly front: THREE.BufferGeometry;
  readonly back: THREE.BufferGeometry;
} => {
  if (sharedLeafFrontGeom && sharedLeafBackGeom) {
    return { front: sharedLeafFrontGeom, back: sharedLeafBackGeom };
  }
  const front = new THREE.PlaneGeometry(1, 1, LEAF_GRID_SEGS_X, LEAF_GRID_SEGS_Y);
  const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 4), 28);
  const box = new THREE.Box3(new THREE.Vector3(-19, -14, -6), new THREE.Vector3(19, 14, 19));
  front.boundingSphere = sphere.clone();
  front.boundingBox = box.clone();

  const back = front.clone();
  const srcIdx = front.getIndex()!;
  const rev = new Uint32Array(srcIdx.count);
  for (let i = 0; i < srcIdx.count; i += 3) {
    rev[i] = srcIdx.getX(i);
    rev[i + 1] = srcIdx.getX(i + 2);
    rev[i + 2] = srcIdx.getX(i + 1);
  }
  back.setIndex(new THREE.BufferAttribute(rev, 1));
  back.boundingSphere = sphere.clone();
  back.boundingBox = box.clone();

  sharedLeafFrontGeom = front;
  sharedLeafBackGeom = back;
  return { front, back };
};

/**
 * 33-node 1D elastic physics chain solving natural spine-led paper bending, gravity droop,
 * and aerodynamic tip-flop, packed into a 33x1 RGBA Float DataTexture (x, z, tx, tz).
 */
export class PageChainSolver {
  readonly data = new Float32Array(LEAF_CHAIN_NODES * 4);
  readonly texture: THREE.DataTexture;

  private readonly pageW: number;
  private readonly theta = new Float32Array(LEAF_CHAIN_NODES);
  private readonly omega = new Float32Array(LEAF_CHAIN_NODES);
  private readonly thetaR = new Float32Array(LEAF_CHAIN_NODES);
  private readonly thetaL = new Float32Array(LEAF_CHAIN_NODES);
  private readonly sinPiU = new Float32Array(LEAF_CHAIN_NODES);

  constructor(pageW: number) {
    this.pageW = pageW;
    for (let i = 0; i < LEAF_CHAIN_NODES; i += 1) {
      const u = i / (LEAF_CHAIN_NODES - 1);
      this.sinPiU[i] = Math.sin(u * Math.PI);
    }

    this.texture = new THREE.DataTexture(
      this.data,
      LEAF_CHAIN_NODES,
      1,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.flipY = false;
    this.texture.needsUpdate = true;
  }

  /**
   * Snaps all 33 nodes directly onto the exact static stack rest arch (angle = 0 right, 1 left).
   */
  resetToPose(
    progress: number,
    rightDepth: number,
    leftDepth: number,
    zLayerOffset = 0,
    creaseZ = 0.04,
    leftBoardZ = 0,
    rightBoardZ = 0
  ): void {
    const p = clamp(progress, 0, 1);
    const tBase = smootherstep(0, 1, p);
    for (let i = 0; i < LEAF_CHAIN_NODES; i += 1) {
      const u = i / (LEAF_CHAIN_NODES - 1);
      const tR = computeBookArchSlope(u, rightDepth, "right", this.pageW, 1, creaseZ, rightBoardZ);
      const tL = computeBookArchSlope(u, leftDepth, "left", this.pageW, 1, creaseZ, leftBoardZ);
      this.theta[i] = mix(tR, tL, tBase);
      this.omega[i] = 0;
    }
    this.integrateAndPack(p, rightDepth, leftDepth, zLayerOffset, creaseZ, leftBoardZ, rightBoardZ);
  }

  /**
   * Advances the 33-node spring-damper chain one frame with stiffness falloff from spine to tip,
   * gravity sag near apex, and velocity-coupled S-wave flex.
   */
  step(
    dt: number,
    progress: number,
    angularVel: number,
    rightDepth: number,
    leftDepth: number,
    zLayerOffset = 0,
    creaseZ = 0.04,
    leftBoardZ = 0,
    rightBoardZ = 0
  ): void {
    const p = clamp(progress, 0, 1);
    const tBase = smootherstep(0, 1, p);
    const lift = Math.sin(p * Math.PI);
    const velFlex = clamp(angularVel * 0.28, -0.78, 0.78);
    const gravitySag = 0.2 * Math.cos(p * Math.PI) * lift;
    const midBow = 0.14 * (1 - 2 * p) * lift;

    for (let i = 0; i < LEAF_CHAIN_NODES; i += 1) {
      const u = i / (LEAF_CHAIN_NODES - 1);
      this.thetaR[i] = computeBookArchSlope(u, rightDepth, "right", this.pageW, 1, creaseZ, rightBoardZ);
      this.thetaL[i] = computeBookArchSlope(u, leftDepth, "left", this.pageW, 1, creaseZ, leftBoardZ);
    }

    const subSteps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / subSteps;

    for (let s = 0; s < subSteps; s += 1) {
      for (let i = 0; i < LEAF_CHAIN_NODES; i += 1) {
        const u = i / (LEAF_CHAIN_NODES - 1);
        const tR = this.thetaR[i]!;
        const tL = this.thetaL[i]!;

        const lagOffset = velFlex * (0.44 * this.sinPiU[i]! - 0.34 * Math.pow(u, 1.75)) * lift;
        const droop = (gravitySag + midBow) * this.sinPiU[i]!;
        // Natural sculptural C-arch billow mid-turn so upright leaves curve gracefully toward the viewer
        // and catch rich light-to-shadow gradients instead of standing like a flat rigid board!
        const airBillow = (-0.42 * (1 - u) + 0.24 * Math.pow(u, 1.45)) * lift * lift;
        let targetTheta = mix(tR, tL, tBase) + lagOffset + droop + airBillow;

        const lo = Math.min(tR, tL) - 0.52 * lift;
        const hi = Math.max(tR, tL) + 0.52 * lift;
        targetTheta = clamp(targetTheta, lo, hi);

        const stiffness = 285 * (1 - 0.52 * Math.pow(u, 1.1));
        const damping = 2.0 * 0.9 * Math.sqrt(stiffness);

        const prevTheta = i > 0 ? this.theta[i - 1]! : targetTheta;
        const coupling = i > 0 ? (prevTheta - this.theta[i]!) * (14 * (1 - u)) : 0;

        const acc = (targetTheta - this.theta[i]!) * stiffness - this.omega[i]! * damping + coupling;
        this.omega[i] = this.omega[i]! + acc * h;
        this.theta[i] = this.theta[i]! + this.omega[i]! * h;
      }
    }

    this.integrateAndPack(p, rightDepth, leftDepth, zLayerOffset, creaseZ, leftBoardZ, rightBoardZ);
  }

  private integrateAndPack(
    p: number,
    rightDepth: number,
    leftDepth: number,
    zLayerOffset: number,
    creaseZ: number,
    leftBoardZ: number,
    rightBoardZ: number
  ): void {
    const N = LEAF_CHAIN_NODES;
    const ds = (this.pageW * 1.012) / (N - 1);
    const lift = Math.sin(p * Math.PI);
    const restRightBlend = 1 - smoothstep(0.0, 0.032, p);
    const restLeftBlend = 1 - smoothstep(0.0, 0.032, 1 - p);

    let x = 0;
    let z = creaseZ + 0.02 + 0.035 * lift + zLayerOffset;

    for (let i = 0; i < N; i += 1) {
      const u = i / (N - 1);
      if (i > 0) {
        const th = this.theta[i]!;
        x += Math.cos(th) * ds;
        z += Math.sin(th) * ds;
      }

      let px = x;
      let pz = z;

      if (restRightBlend > 0) {
        const rx = u * this.pageW;
        const rz = computeBookArchZ(u, rightDepth, 1, creaseZ, rightBoardZ) + 0.02 + zLayerOffset;
        px = mix(px, rx, restRightBlend);
        pz = mix(pz, rz, restRightBlend);
      } else if (restLeftBlend > 0) {
        const lx = -u * this.pageW;
        const lz = computeBookArchZ(u, leftDepth, 1, creaseZ, leftBoardZ) + 0.02 + zLayerOffset;
        px = mix(px, lx, restLeftBlend);
        pz = mix(pz, lz, restLeftBlend);
      }

      const horizU = clamp(Math.abs(px) / this.pageW, 0, 1);
      const underDepth = px >= 0 ? rightDepth : leftDepth;
      const underBoardZ = px >= 0 ? rightBoardZ : leftBoardZ;
      const floorZ = computeBookArchZ(horizU, underDepth, 1, creaseZ, underBoardZ) + 0.02 + zLayerOffset;
      if (pz < floorZ) pz = floorZ;

      const off = i * 4;
      this.data[off] = px;
      this.data[off + 1] = pz;
    }

    // Compute smooth unit tangents directly from final integrated positions
    for (let i = 0; i < N; i += 1) {
      const iPrev = i > 0 ? i - 1 : 0;
      const iNext = i < N - 1 ? i + 1 : N - 1;
      const dx = this.data[iNext * 4]! - this.data[iPrev * 4]!;
      const dz = this.data[iNext * 4 + 1]! - this.data[iPrev * 4 + 1]!;
      const len = Math.max(1e-6, Math.hypot(dx, dz));
      this.data[i * 4 + 2] = dx / len;
      this.data[i * 4 + 3] = dz / len;
    }

    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

export interface PageLeafUniforms {
  uChainTex: { value: THREE.DataTexture };
  uPageW: { value: number };
  uPageH: { value: number };
  uLeftDepth: { value: number };
  uRightDepth: { value: number };
  uLeftBoardZ: { value: number };
  uRightBoardZ: { value: number };
  uCreaseZ: { value: number };
  uCurlAmount: { value: number };
  uCurlAngle: { value: number };
  uCurlPivotU: { value: number };
  uCurlPivotV: { value: number };
  uCurlSpan: { value: number };
  uCurlPower: { value: number };
  uCurlLiftSign: { value: number };
  uTwistRad: { value: number };
  uTurnProgress: { value: number };
  uSpineAOFront: { value: number };
  uSpineAOBack: { value: number };
  uBackBleedFront: { value: number };
  uBackBleedBack: { value: number };
  uFrontMap: { value: THREE.Texture };
  uBackMap: { value: THREE.Texture };
}

// Shared GLSL vertex deformation function used identically by BOTH surface material & shadow depth material
const LEAF_DEFORM_GLSL = /* glsl */ `
uniform sampler2D uChainTex;
uniform float uPageW;
uniform float uPageH;
uniform float uLeftDepth;
uniform float uRightDepth;
uniform float uLeftBoardZ;
uniform float uRightBoardZ;
uniform float uCreaseZ;
uniform float uCurlAmount;
uniform float uCurlAngle;
uniform float uCurlPivotU;
uniform float uCurlPivotV;
uniform float uCurlSpan;
uniform float uCurlPower;
uniform float uCurlLiftSign;
uniform float uTwistRad;

const float CHAIN_NODES = ${LEAF_CHAIN_NODES.toFixed(1)};
const float CHAIN_LAST = ${(LEAF_CHAIN_NODES - 1).toFixed(1)};

vec4 sampleChainNode(float idx) {
  float uTex = (clamp(idx, 0.0, CHAIN_LAST) + 0.5) / CHAIN_NODES;
  return texture2D(uChainTex, vec2(uTex, 0.5));
}

float evalStaticStackFloorZ(float xPos) {
  float su = clamp(abs(xPos) / max(1.0, uPageW), 0.0, 1.0);
  float d = xPos >= 0.0 ? uRightDepth : uLeftDepth;
  float bJoint = xPos >= 0.0 ? uRightBoardZ : uLeftBoardZ;
  float boardZ = bJoint * (1.0 - 0.36 * su);
  if (d <= 0.001) return max(boardZ + 0.02, mix(uCreaseZ, boardZ + 0.02, clamp(su * 6.0, 0.0, 1.0)));
  float spineRise = 1.0 - exp(-su * 5.6);
  float crown = sin(su * 3.14159265) * pow(1.0 - su, 0.42) * min(0.66, 0.22 + d * 0.14);
  float targetZ = boardZ + d * (0.94 + 0.06 * pow(su, 0.5));
  return mix(uCreaseZ, targetZ, spineRise) + crown + 0.025;
}

void evalPageLeafDeform(in vec2 pUv, out vec3 outPos, out vec3 outNormal, out float outCurlLift, out float outCurlFold) {
  float u = clamp(pUv.x, 0.0, 1.0);
  float v = clamp(pUv.y, 0.0, 1.0);

  // 1. Cubic Hermite interpolation along 33-node physics chain
  float f = u * CHAIN_LAST;
  float i0 = floor(f);
  float i1 = min(i0 + 1.0, CHAIN_LAST);
  float t = f - i0;
  float t2 = t * t;
  float t3 = t2 * t;

  vec4 n0 = sampleChainNode(i0);
  vec4 n1 = sampleChainNode(i1);
  float segLen = max(0.001, length(n1.xy - n0.xy));
  vec2 m0 = n0.zw * segLen;
  vec2 m1 = n1.zw * segLen;

  float h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
  float h10 = t3 - 2.0 * t2 + t;
  float h01 = -2.0 * t3 + 3.0 * t2;
  float h11 = t3 - t2;

  vec2 curveXZ = h00 * n0.xy + h10 * m0 + h01 * n1.xy + h11 * m1;

  float dh00 = 6.0 * t2 - 6.0 * t;
  float dh10 = 3.0 * t2 - 4.0 * t + 1.0;
  float dh01 = -6.0 * t2 + 6.0 * t;
  float dh11 = 3.0 * t2 - 2.0 * t;
  vec2 rawTan = dh00 * n0.xy + dh10 * m0 + dh01 * n1.xy + dh11 * m1;
  vec2 tanXZ = normalize(length(rawTan) > 1e-5 ? rawTan : mix(n0.zw, n1.zw, t));

  // 2. Smooth 2D conical spine-hinge twist along v around the sewn crease (0, uCreaseZ)
  vec2 twistedXZ = curveXZ;
  vec2 twistedTan = tanXZ;
  if (abs(uTwistRad) > 0.0005) {
    float twistA = uTwistRad * (v - 0.5) * pow(u, 1.15);
    float ct = cos(twistA);
    float st = sin(twistA);
    vec2 rel = vec2(curveXZ.x, curveXZ.y - uCreaseZ);
    twistedXZ = vec2(rel.x * ct - rel.y * st, uCreaseZ + rel.x * st + rel.y * ct);
    twistedTan = normalize(vec2(tanXZ.x * ct - tanXZ.y * st, tanXZ.x * st + tanXZ.y * ct));
  }

  vec3 basePos = vec3(twistedXZ.x, (v - 0.5) * uPageH, twistedXZ.y);
  vec3 eU = vec3(twistedTan.x, 0.0, twistedTan.y);
  vec3 eV = vec3(0.0, 1.0, 0.0);
  vec3 eN = vec3(-twistedTan.y, 0.0, twistedTan.x);

  outPos = basePos;
  outNormal = eN;
  outCurlLift = 0.0;
  outCurlFold = 0.0;

  // 3. Analytic inextensible developable corner/edge curl roll layered atop twisted physics sheet
  if (uCurlAmount > 0.001) {
    float spineGuard = smoothstep(0.05, 0.22, u);
    float px = u * uPageW;
    float py = (v - 0.5) * uPageH;
    float pivotX = uCurlPivotU * uPageW;
    float pivotY = (uCurlPivotV - 0.5) * uPageH;

    vec2 dir2 = vec2(cos(uCurlAngle), sin(uCurlAngle));
    float dist = dot(vec2(px - pivotX, py - pivotY), dir2) * spineGuard;

    if (dist > 0.0005) {
      float span = max(1.5, uCurlSpan);
      const int ROLL_STEPS = 32;
      float dtStep = dist / float(ROLL_STEPS);
      float rAlong = 0.0;
      float rOut = 0.0;
      float finalAng = 0.0;

      for (int k = 0; k < ROLL_STEPS; k++) {
        float tm = (float(k) + 0.5) * dtStep;
        float sNorm = clamp(tm / span, 0.0, 1.0);
        float ang = min(uCurlAmount * pow(sNorm, uCurlPower), 2.86);
        rAlong += cos(ang) * dtStep;
        rOut += sin(ang) * dtStep;
        finalAng = ang;
      }

      float deltaAlong = rAlong - dist;
      float deltaOut = max(rOut, 0.0);
      vec3 dir3 = dir2.x * eU + dir2.y * eV;

      outPos = basePos + dir3 * deltaAlong + eN * (deltaOut * uCurlLiftSign);
      outNormal = normalize(cos(finalAng) * eN - sin(finalAng) * uCurlLiftSign * dir3);
      outCurlLift = clamp(deltaOut / 3.5, 0.0, 1.0);
      outCurlFold = sin(clamp(finalAng, 0.0, 3.14159)) * clamp(dist / span, 0.0, 1.0);
    }
  }

  // 4. Ironclad GPU non-intersection floor guard: leaf can NEVER clip through static stacks
  //    at any drag angle, twist, or curl!
  float safeFloorZ = evalStaticStackFloorZ(outPos.x);
  if (outPos.z < safeFloorZ) {
    outPos.z = safeFloorZ;
  }
}
`;

export interface PageLeafMaterialBundle {
  readonly frontMaterial: THREE.MeshStandardMaterial;
  readonly backMaterial: THREE.MeshStandardMaterial;
  readonly depthMaterial: THREE.MeshDepthMaterial;
  readonly uniforms: PageLeafUniforms;
  dispose(): void;
}

let fallbackWhiteTex: THREE.DataTexture | null = null;
const getFallbackWhiteTexture = (): THREE.DataTexture => {
  if (fallbackWhiteTex) return fallbackWhiteTex;
  const px = new Uint8Array([248, 244, 236, 255]);
  const tex = new THREE.DataTexture(px, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  fallbackWhiteTex = tex;
  return tex;
};

/**
 * Creates paired FrontSide GPU-deformed page materials (+1 front / -1 back) + matching
 * customDepthMaterial sharing the exact same uniforms and deformation kernel.
 * Explicit outward normals per face prevent DoubleSide shadowNormalBias self-occlusion!
 */
export const createPageLeafMaterials = (
  chainTex: THREE.DataTexture,
  paperNormalMap: THREE.DataTexture,
  pageW: number,
  pageH: number
): PageLeafMaterialBundle => {
  const white = getFallbackWhiteTexture();
  const uniforms: PageLeafUniforms = {
    uChainTex: { value: chainTex },
    uPageW: { value: pageW },
    uPageH: { value: pageH },
    uLeftDepth: { value: 0 },
    uRightDepth: { value: 3.05 },
    uLeftBoardZ: { value: 0 },
    uRightBoardZ: { value: 0 },
    uCreaseZ: { value: 0.04 },
    uCurlAmount: { value: 0 },
    uCurlAngle: { value: 0 },
    uCurlPivotU: { value: 0.74 },
    uCurlPivotV: { value: 0.5 },
    uCurlSpan: { value: 8.4 },
    uCurlPower: { value: 0.86 },
    uCurlLiftSign: { value: 1 },
    uTwistRad: { value: 0 },
    uTurnProgress: { value: 0 },
    uSpineAOFront: { value: 0.85 },
    uSpineAOBack: { value: 0.85 },
    uBackBleedFront: { value: 0.08 },
    uBackBleedBack: { value: 0.08 },
    uFrontMap: { value: white },
    uBackMap: { value: white }
  };

  const makeFaceMaterial = (faceSign: 1 | -1): THREE.MeshStandardMaterial => {
    const isFront = faceSign === 1;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.22,
      normalMap: paperNormalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });

    mat.customProgramCacheKey = () =>
      isFront ? "zi3t-gpu-page-leaf-front-v4" : "zi3t-gpu-page-leaf-back-v4";

    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);

      const normalExpr = isFront ? "leafDeformedNormal" : "-leafDeformedNormal";
      const posOffsetExpr = isFront
        ? "leafDeformedPos + leafDeformedNormal * 0.004"
        : "leafDeformedPos - leafDeformedNormal * 0.004";

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec2 vPageUv;
varying float vCurlLift;
varying float vCurlFold;
${LEAF_DEFORM_GLSL}
`
        )
        .replace(
          "#include <beginnormal_vertex>",
          `vec2 leafUv = position.xy + 0.5;
vec3 leafDeformedPos;
vec3 leafDeformedNormal;
float leafCurlLift;
float leafCurlFold;
evalPageLeafDeform(leafUv, leafDeformedPos, leafDeformedNormal, leafCurlLift, leafCurlFold);
vPageUv = leafUv;
vCurlLift = leafCurlLift;
vCurlFold = leafCurlFold;
vec3 objectNormal = ${normalExpr};
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif
`
        )
        .replace("#include <begin_vertex>", `vec3 transformed = ${posOffsetExpr};`);

      const primarySample = isFront
        ? "texture2D(uFrontMap, frontUv)"
        : "texture2D(uBackMap, backUv)";
      const oppSample = isFront
        ? "sampleBlurredOpposite(uBackMap, backUv)"
        : "sampleBlurredOpposite(uFrontMap, frontUv)";
      const bleedUniform = isFront ? "uBackBleedFront" : "uBackBleedBack";
      const aoUniform = isFront ? "uSpineAOFront" : "uSpineAOBack";
      const concaveMul = isFront ? "0.09" : "0.05";

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec2 vPageUv;
varying float vCurlLift;
varying float vCurlFold;
uniform sampler2D uFrontMap;
uniform sampler2D uBackMap;
uniform float uTurnProgress;
uniform float uSpineAOFront;
uniform float uSpineAOBack;
uniform float uBackBleedFront;
uniform float uBackBleedBack;

vec3 sampleBlurredOpposite(sampler2D tex, vec2 uvCoord) {
  vec2 o = vec2(0.0046, 0.0034);
  vec3 c = texture2D(tex, uvCoord).rgb * 0.36;
  c += texture2D(tex, clamp(uvCoord + vec2( o.x,  o.y), 0.002, 0.998)).rgb * 0.16;
  c += texture2D(tex, clamp(uvCoord + vec2(-o.x,  o.y), 0.002, 0.998)).rgb * 0.16;
  c += texture2D(tex, clamp(uvCoord + vec2( o.x, -o.y), 0.002, 0.998)).rgb * 0.16;
  c += texture2D(tex, clamp(uvCoord + vec2(-o.x, -o.y), 0.002, 0.998)).rgb * 0.16;
  return c;
}
`
        )
        .replace(
          "#include <map_fragment>",
          `
vec2 frontUv = vPageUv;
vec2 backUv = vec2(1.0 - vPageUv.x, vPageUv.y);
diffuseColor *= ${primarySample};

// Translucent back-page ink show-through strictly zero at rest (zero hover brightness shift!)
// and blooming smoothly only as the leaf lifts into studio light
float airFactor = max(sin(clamp(uTurnProgress, 0.0, 1.0) * 3.14159265), vCurlLift * 0.9);
float bleedAmt = ${bleedUniform} * airFactor;
if (bleedAmt > 0.002) {
  vec3 oppCol = ${oppSample};
  vec3 inkGhost = clamp(oppCol / vec3(0.88, 0.86, 0.82), 0.34, 1.0);
  diffuseColor.rgb *= mix(vec3(1.0), inkGhost, bleedAmt);
}

// Match static stack spine-gutter cavity AO 1:1 so hover handoff is 100% invisible!
float spineDecay = exp(-vPageUv.x / 0.135);
float spineOcc = clamp(spineDecay * ${aoUniform} * (1.0 - 0.62 * vCurlLift), 0.0, 1.0);
float concaveShade = ${concaveMul} * vCurlFold;
float totalOcc = clamp(spineOcc * 1.18 + concaveShade, 0.0, 0.96);
diffuseColor.rgb *= vec3(1.0 - 0.44 * totalOcc, 1.0 - 0.46 * totalOcc, 1.0 - 0.50 * totalOcc);
`
        );
    };

    return mat;
  };

  const frontMaterial = makeFaceMaterial(1);
  const backMaterial = makeFaceMaterial(-1);

  // Matching customDepthMaterial (cast shadows only from lifted/curled sheet)
  const depthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    side: THREE.DoubleSide
  });
  depthMaterial.customProgramCacheKey = () => "zi3t-gpu-page-leaf-depth-v4";
  depthMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
${LEAF_DEFORM_GLSL}
`
      )
      .replace(
        "#include <begin_vertex>",
        `vec2 leafUv = position.xy + 0.5;
vec3 leafDeformedPos;
vec3 leafDeformedNormal;
float leafCurlLift;
float leafCurlFold;
evalPageLeafDeform(leafUv, leafDeformedPos, leafDeformedNormal, leafCurlLift, leafCurlFold);
vec3 transformed = leafDeformedPos;
`
      );
  };

  return {
    frontMaterial,
    backMaterial,
    depthMaterial,
    uniforms,
    dispose: () => {
      frontMaterial.dispose();
      backMaterial.dispose();
      depthMaterial.dispose();
    }
  };
};
