import * as THREE from "three";
import type { VolumeDefinition } from "../content/volumes";
import { ArticulatedBook, OPEN_PAGE_H, OPEN_PAGE_W } from "./book-mesh";
import type { HighlighterColor } from "./cover-painter";
import { FEATURED_VOLUME_COUNT, type PressShelfMode } from "../runtime/catalogue-state";

export type PressThemeMode = "morning" | "noon" | "night";

export interface PressStageCallbacks {
  readonly onBookClick?: () => void;
  readonly onOpenPageClick?: (side: "left" | "right", grabV: number) => void;
  readonly onSpreadCommitted?: (spreadIndex: number) => void;
  readonly onPageTurnDragChange?: (active: boolean) => void;
  readonly onOpenCenterHoverChange?: (hoveringCenter: boolean) => void;
  readonly onSelectVolume?: (index: number, direction: 1 | -1) => void;
  readonly onHoverActiveChange?: (hovering: boolean) => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  readonly onActiveBookCenterChange?: (centerPct: number) => void;
}

export interface PressStageElements {
  /** Full-viewport unclipped WebGL canvas host */
  readonly canvasHost: HTMLElement;
  /** Reference stage plate element (books align to this plate's center & size) */
  readonly plateEl: HTMLElement;
  /** Interactive pointer-capture surface positioned over the plate */
  readonly hitEl: HTMLElement;
}

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const damp = (cur: number, target: number, lambda: number, dt: number): number =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};
const smootherstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

const CAMERA_FOV_CLOSED = 25;
const CAMERA_FOV_OPEN = 18;

interface CachedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Builds a zero-external-asset procedural 6-panel studio softbox HDR environment
 * via PMREMGenerator so matte cotton paper & rolled buckram receive soft, silky
 * indirect radiance with zero flat Lambertian dark cutoffs.
 */
const createStudioEnvironment = (renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget => {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const disposables: { dispose(): void }[] = [];

  const addPanel = (
    geom: THREE.BufferGeometry,
    r: number,
    g: number,
    b: number,
    pos: [number, number, number],
    opts?: { rotX?: number; lookAtOrigin?: boolean; backSide?: boolean }
  ) => {
    const col = new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      side: opts?.backSide ? THREE.BackSide : THREE.FrontSide
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (opts?.rotX !== undefined) mesh.rotation.x = opts.rotX;
    if (opts?.lookAtOrigin) mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
    disposables.push(geom, mat);
  };

  // Warm-neutral limestone cyclorama enclosure
  addPanel(new THREE.BoxGeometry(32, 24, 32), 0.26, 0.25, 0.23, [0, 0, 0], { backSide: true });
  // Overhead diffused skylight
  addPanel(new THREE.PlaneGeometry(15, 11), 2.45, 2.38, 2.26, [0, 10.5, 4.5], { rotX: Math.PI * 0.44 });
  // Upper-right sculpting key softbox (matches open keyLight direction)
  addPanel(new THREE.PlaneGeometry(7.5, 11.5), 3.2, 3.0, 2.72, [11.5, 6.5, 8.5], { lookAtOrigin: true });
  // Left cool-stone fill card
  addPanel(new THREE.PlaneGeometry(10, 12), 0.95, 1.02, 1.14, [-13, 2.0, 7.0], { lookAtOrigin: true });
  // Lower desk bounce strip illuminating downward-facing striated page edges & braided tailband
  addPanel(new THREE.PlaneGeometry(20, 10), 1.45, 1.38, 1.26, [0, -9.5, 6.5], { rotX: -Math.PI * 0.42 });
  // Top-rear rim strip catching hairline top turn-in & silk headband sheen
  addPanel(new THREE.PlaneGeometry(13, 2.0), 1.65, 1.68, 1.76, [0, 8.2, -11], { lookAtOrigin: true });

  const envTarget = pmrem.fromScene(envScene, 0.045);
  disposables.forEach((d) => d.dispose());
  pmrem.dispose();
  return envTarget;
};

const cyclicOffset = (index: number, active: number, count: number): number => {
  let d = index - active;
  const half = Math.floor(count / 2);
  while (d > half) d -= count;
  while (d < -half) d += count;
  return d;
};

interface BookSlot {
  readonly index: number;
  readonly book: ArticulatedBook;
  posX: number;
  posY: number;
  posZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scale: number;
  hoverLift: number;
  lastOffset: number;
}

export class PressThreeStage {
  private readonly canvasHost: HTMLElement;
  private readonly plateEl: HTMLElement;
  private readonly hitEl: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly studioEnvTarget: THREE.WebGLRenderTarget;
  private readonly maxAnisotropy: number;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: PressStageCallbacks;
  private readonly raycaster = new THREE.Raycaster();
  private readonly rayNdc = new THREE.Vector2();
  private readonly pickTargets: THREE.Object3D[] = [];

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly cursorPointLight: THREE.PointLight;
  private readonly mouseLightWorldPos = new THREE.Vector3(0, 0, 18);
  private readonly tmpColor = new THREE.Color();
  private mouseLightStrength = 0;
  private readonly shadowPlane: THREE.Mesh;
  private readonly shadowMat: THREE.ShadowMaterial;
  private shadowFrustumMode = 0;
  private tanHalfFov = Math.tan((CAMERA_FOV_CLOSED * 0.5 * Math.PI) / 180);

  private readonly cRect: CachedRect = { left: 0, top: 0, width: 1, height: 1 };
  private readonly pRect: CachedRect = { left: 0, top: 0, width: 1, height: 1 };
  private layoutDirty = true;
  private layoutTransitionUntil = 0;
  private hoverDirty = false;
  private lastCursor = "";

  private readonly tmpSlotTarget = {
    x: 0,
    y: 0,
    z: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    scale: 1,
    visible: false
  };
  private readonly tmpLightInput: {
    viewMatrix: THREE.Matrix4;
    theme: PressThemeMode;
    bookClothHex: string;
    pointerX: number;
    pointerY: number;
    mouseLightWorldPos: THREE.Vector3;
    mouseLightStrength: number;
  };
  private readonly onWindowScroll: () => void;
  private loupeSheenGrad: CanvasGradient | null = null;
  private loupeSheenSize = 0;

  private readonly shelfRig = new THREE.Group();
  private slots: BookSlot[] = [];

  private activeIndex = 0;
  private shelfMode: PressShelfMode = "featured";

  // Continuous vertical scroll progress in [0, FEATURED_VOLUME_COUNT]:
  // 0.0 = Book 0, 1.0 = Book 1, 2.0 = Book 2, 3.0 = [ FULL CATALOGUE ] 3D bookshelf
  private targetScrollP = 0;
  private smoothScrollP = 0;
  private prevScrollP = 0;

  private catalogueBlend = 0;
  private shelfTargetPos = 0;
  private shelfSmoothPos = 0;
  private shelfDragActive = false;
  private shelfDragVel = 0;
  private shelfWheelSettleTimer = 0;
  private readonly shelfLayoutCenters: number[] = [];
  private readonly shelfLayoutActs: number[] = [];
  private readonly shelfTightCenters: number[] = [];
  private lastActiveCenterPct = 50;
  private theme: PressThemeMode = "morning";
  private targetOpen = 0;
  private openAnimLinear = 0;
  private currentOpen = 0;
  private detailOpen = false;
  private highlighter: HighlighterColor = "none";

  // Pointer parallax, picking & 360 orbital drag
  private pointerInside = false;
  private pointerClientX = 0;
  private pointerClientY = 0;
  private pointerCanvasNx = 0.5;
  private pointerCanvasNy = 0.5;
  private pointerPlateNx = 0.5;
  private pointerPlateNy = 0.5;
  private smoothPx = 0;
  private smoothPy = 0;
  private hoveredIndex = -1;
  private lastHoverActive = false;
  private lastOpenCenterHover = false;
  private externalHoverActive = false;
  private hoverPeekBlend = 0;
  private hoverLockedAfterTurn = false;
  private hoverLockX = 0;
  private hoverLockY = 0;

  private dragActive = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private dragDownBookIndex = -1;
  private pageDrag: {
    dir: 1 | -1;
    startX: number;
    startY: number;
    spineX: number;
    leftX: number;
    rightX: number;
    topY: number;
    botY: number;
    grabU: number;
    grabV: number;
    maxDragDist: number;
    started: boolean;
    progress: number;
    vel: number;
    lastTime: number;
  } | null = null;
  private readonly tmpProjVec = new THREE.Vector3();
  private readonly identityQuat = new THREE.Quaternion();
  private readonly userQuat = new THREE.Quaternion();
  private readonly autoReturnStartQuat = new THREE.Quaternion();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly tmpDeltaQuat = new THREE.Quaternion();
  private readonly tmpBaseEuler = new THREE.Euler(0, 0, 0, "ZYX");
  private readonly tmpBaseQuat = new THREE.Quaternion();
  private readonly tmpBlendedUserQuat = new THREE.Quaternion();
  private angVelX = 0;
  private angVelY = 0;
  private dragLastMoveTime = 0;
  private autoReturnIdleSec = 0;
  private autoReturnActive = false;
  private autoReturnProgress = 0;

  // Optical Magnifier Loupe & Freehand Chisel Highlighter Marker
  private magnifierEnabled = false;
  private readonly loupeEl: HTMLDivElement;
  private readonly loupeCanvas: HTMLCanvasElement;
  private readonly loupeCtx: CanvasRenderingContext2D;
  private readonly markerEl: HTMLDivElement;
  private highlightDragSide: "left" | "right" | null = null;
  private backdropImage: HTMLImageElement | null = null;

  private rafId = 0;
  private lastTime = 0;
  private canvasW = 1;
  private canvasH = 1;
  private reducedMotion = false;
  private disposed = false;
  private resizeObserver: ResizeObserver;

  constructor(elements: PressStageElements, callbacks: PressStageCallbacks = {}) {
    this.canvasHost = elements.canvasHost;
    this.plateEl = elements.plateEl;
    this.hitEl = elements.hitEl;
    this.callbacks = callbacks;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance"
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.domElement.className = "press-three-canvas";
    this.canvasHost.appendChild(this.renderer.domElement);
    this.maxAnisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());

    this.studioEnvTarget = createStudioEnvironment(this.renderer);
    this.scene.environment = this.studioEnvTarget.texture;
    this.scene.environmentIntensity = 0.78;

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_CLOSED, 1, 6, 420);
    this.camera.position.set(0, 0.4, 82);

    this.hemiLight = new THREE.HemisphereLight(0xfffaf2, 0x6b6358, 0.62);
    this.keyLight = new THREE.DirectionalLight(0xfff6e9, 1.2);
    this.keyLight.position.set(-14, 18, 56);
    this.keyLight.castShadow = true;
    const shadowMapRes = window.innerWidth >= 900 ? 2048 : 1024;
    this.keyLight.shadow.mapSize.set(shadowMapRes, shadowMapRes);
    this.keyLight.shadow.camera.near = 8;
    this.keyLight.shadow.camera.far = 115;
    this.keyLight.shadow.camera.left = -26;
    this.keyLight.shadow.camera.right = 26;
    this.keyLight.shadow.camera.top = 18;
    this.keyLight.shadow.camera.bottom = -18;
    this.keyLight.shadow.bias = -0.00018;
    this.keyLight.shadow.normalBias = 0.025;
    this.keyLight.shadow.radius = 2.4;

    this.fillLight = new THREE.DirectionalLight(0xdbe5f4, 0.42);
    this.fillLight.position.set(24, -8, 36);

    // Subtle broad studio sheen lamp tracking the cursor across curved open pages
    this.cursorPointLight = new THREE.PointLight(0xfff9ec, 0, 64, 1.4);
    this.cursorPointLight.position.set(0, 0, 17);

    this.tmpLightInput = {
      viewMatrix: this.camera.matrixWorldInverse,
      theme: this.theme,
      bookClothHex: "#2c3527",
      pointerX: 0,
      pointerY: 0,
      mouseLightWorldPos: this.mouseLightWorldPos,
      mouseLightStrength: 0
    };

    this.scene.add(
      this.hemiLight,
      this.keyLight,
      this.keyLight.target,
      this.fillLight,
      this.cursorPointLight
    );

    this.shadowMat = new THREE.ShadowMaterial({ opacity: 0.28, depthWrite: false });
    this.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(220, 180), this.shadowMat);
    this.shadowPlane.position.set(0, 0, -8.5);
    this.shadowPlane.receiveShadow = true;
    this.shelfRig.add(this.shadowPlane);

    this.scene.add(this.shelfRig);

    // Optical Magnifier Loupe overlay mounted cleanly inside plateEl
    this.loupeEl = document.createElement("div");
    this.loupeEl.className = "press-loupe";
    this.loupeEl.setAttribute("aria-hidden", "true");
    this.loupeCanvas = document.createElement("canvas");
    this.loupeCanvas.width = 360;
    this.loupeCanvas.height = 360;
    this.loupeCtx = this.loupeCanvas.getContext("2d")!;
    this.loupeCtx.imageSmoothingEnabled = true;
    this.loupeCtx.imageSmoothingQuality = "high";
    this.loupeEl.appendChild(this.loupeCanvas);
    this.plateEl.appendChild(this.loupeEl);

    // Chisel-tip Highlighter Marker cursor overlay mounted cleanly inside plateEl
    this.markerEl = document.createElement("div");
    this.markerEl.className = "press-marker-pen";
    this.markerEl.setAttribute("aria-hidden", "true");
    this.markerEl.innerHTML =
      '<svg viewBox="0 0 46 230" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<defs>' +
      '<linearGradient id="zpMarkerBody" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="var(--marker-dark)"/>' +
      '<stop offset="28%" stop-color="var(--marker-light)"/>' +
      '<stop offset="56%" stop-color="var(--marker-main)"/>' +
      '<stop offset="86%" stop-color="var(--marker-dark)"/>' +
      '<stop offset="100%" stop-color="var(--marker-edge)"/>' +
      '</linearGradient>' +
      '<linearGradient id="zpMarkerNeck" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="var(--marker-edge)"/>' +
      '<stop offset="35%" stop-color="var(--marker-light)"/>' +
      '<stop offset="100%" stop-color="var(--marker-dark)"/>' +
      '</linearGradient>' +
      '</defs>' +
      '<rect x="7" y="4" width="32" height="162" rx="14" fill="url(#zpMarkerBody)"/>' +
      '<rect x="12" y="14" width="5" height="142" rx="2.5" fill="rgba(255,255,255,0.34)"/>' +
      '<path d="M11 164 H35 L31 196 H15 Z" fill="url(#zpMarkerNeck)"/>' +
      '<rect x="13" y="195" width="20" height="8" rx="2" fill="rgba(0,0,0,0.12)"/>' +
      '<path d="M16 202 H30 L28 228 L17 224 Z" fill="var(--marker-tip)"/>' +
      '<path d="M18 203 H22 L21 225 L18 224 Z" fill="rgba(255,255,255,0.32)"/>' +
      '</svg>';
    this.plateEl.appendChild(this.markerEl);

    this.onWindowScroll = () => {
      this.layoutDirty = true;
    };
    window.addEventListener("scroll", this.onWindowScroll, { passive: true });

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.canvasHost);
    this.resizeObserver.observe(this.plateEl);
    this.handleResize();

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  setVolumes(volumes: readonly VolumeDefinition[], initialIndex = 0, initialScrollP = 0): void {
    this.slots.forEach((slot) => {
      this.shelfRig.remove(slot.book.root);
      slot.book.dispose();
    });
    this.slots = volumes.map((volume, index) => {
      const book = new ArticulatedBook({ volume, maxAnisotropy: this.maxAnisotropy });
      // ZYX order ensures screen-space CCW roll (+Z) composes cleanly after yaw (+Y) & pitch (X)
      // across Featured scroll tumbles, Catalogue morph, and orbital inspection with zero order swaps.
      book.root.rotation.order = "ZYX";
      book.root.userData.volumeIndex = index;
      book.caseMesh.userData.volumeIndex = index;
      book.root.traverse((child) => {
        child.userData.volumeIndex = index;
      });
      this.shelfRig.add(book.root);
      const offset = cyclicOffset(index, initialIndex, volumes.length);
      return {
        index,
        book,
        posX: 0,
        posY: 0,
        posZ: 0,
        rotX: -0.15,
        rotY: 0.38,
        rotZ: 0.11,
        scale: 1,
        hoverLift: 0,
        lastOffset: offset
      };
    });
    this.activeIndex = clamp(initialIndex, 0, Math.max(0, volumes.length - 1));
    this.shelfTargetPos = this.activeIndex;
    this.shelfSmoothPos = this.activeIndex;
    this.targetScrollP = clamp(initialScrollP, 0, FEATURED_VOLUME_COUNT);
    this.smoothScrollP = this.targetScrollP;
    this.prevScrollP = this.targetScrollP;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Handles horizontal trackpad/mouse-wheel scrolling across the Full Catalogue bookshelf
   * without disturbing vertical page scroll.
   */
  nudgeCatalogueShelf(deltaX: number): void {
    const count = this.slots.length;
    if (
      count === 0 ||
      this.shelfMode !== "catalogue" ||
      this.detailOpen ||
      this.targetOpen >= 0.5
    ) {
      return;
    }
    this.shelfTargetPos = clamp(this.shelfTargetPos + deltaX * 0.0055, 0, count - 1);
    if (this.shelfWheelSettleTimer) {
      window.clearTimeout(this.shelfWheelSettleTimer);
    }
    this.shelfWheelSettleTimer = window.setTimeout(() => {
      this.shelfWheelSettleTimer = 0;
      const snapped = clamp(Math.round(this.shelfTargetPos), 0, count - 1);
      this.shelfTargetPos = snapped;
      if (snapped !== this.activeIndex) {
        this.callbacks.onSelectVolume?.(snapped, snapped >= this.activeIndex ? 1 : -1);
      }
    }, 150);
  }

  /**
   * Computes exact non-overlapping 1D bookshelf rail coordinates for every volume at continuous
   * focus `smoothPos` with clean left/right viewport edge clamping (zero empty space, zero wrap pop).
   */
  private computeShelfLayout(smoothPos: number, open: number, viewHalfW: number): void {
    const count = this.slots.length;
    if (count === 0) return;

    this.shelfLayoutCenters.length = count;
    this.shelfLayoutActs.length = count;
    this.shelfTightCenters.length = count;

    const openSlotW = 18.2 + 3.4 * open;
    let cursor = 0;
    let tightCursor = 0;

    for (let i = 0; i < count; i += 1) {
      const slot = this.slots[i]!;
      const spineW = slot.book.volume.theme.thickness + 0.34;
      const act = smootherstep(0, 1, clamp(1 - Math.abs(i - smoothPos), 0, 1));
      this.shelfLayoutActs[i] = act;

      const w = spineW + (openSlotW - spineW) * act;
      this.shelfLayoutCenters[i] = cursor + w * 0.5;
      cursor += w;

      this.shelfTightCenters[i] = tightCursor + spineW * 0.5;
      tightCursor += spineW;
    }

    const totalW = cursor;
    const clampedPos = clamp(smoothPos, 0, count - 1);
    const i0 = Math.floor(clampedPos);
    const i1 = Math.min(count - 1, i0 + 1);
    const frac = clampedPos - i0;
    const focusX =
      this.shelfLayoutCenters[i0]! +
      (this.shelfLayoutCenters[i1]! - this.shelfLayoutCenters[i0]!) * frac;

    let railOffset = -focusX;
    if (totalW > viewHalfW * 2 - 1.2) {
      const maxOffset = -viewHalfW + 0.9;
      const minOffset = viewHalfW - 0.9 - totalW;
      const clampedOffset = clamp(railOffset, minOffset, maxOffset);
      // Smoothly recenter when opening a book directly from the ends of the shelf
      railOffset = clampedOffset + (-focusX - clampedOffset) * open;
    } else {
      railOffset = -totalW * 0.5;
    }

    const tightFocusX =
      this.shelfTightCenters[i0]! +
      (this.shelfTightCenters[i1]! - this.shelfTightCenters[i0]!) * frac;
    let tightOffset = -tightFocusX;
    if (tightCursor > viewHalfW * 2 - 1.2) {
      tightOffset = clamp(tightOffset, viewHalfW - 0.9 - tightCursor, -viewHalfW + 0.9);
    } else {
      tightOffset = -tightCursor * 0.5;
    }

    for (let i = 0; i < count; i += 1) {
      this.shelfLayoutCenters[i] = this.shelfLayoutCenters[i]! + railOffset;
      this.shelfTightCenters[i] = this.shelfTightCenters[i]! + tightOffset;
    }
  }

  refreshTypographyTextures(): void {
    for (const slot of this.slots) {
      slot.book.invalidateSpreadTextures();
    }
    const active = this.slots[this.activeIndex]?.book;
    if (active && this.targetOpen >= 0.5) {
      active.prewarmSpreads(this.renderer, active.getActiveSpreadIndex());
    }
  }

  /**
   * Sets the continuous vertical scroll progress [0..3]:
   * 0 = Book 0, 1 = Book 1, 2 = Book 2, 3 = [ FULL CATALOGUE ].
   */
  setScrollProgress(p: number, instant = false): void {
    this.targetScrollP = clamp(p, 0, FEATURED_VOLUME_COUNT);
    if (instant || this.reducedMotion) {
      this.smoothScrollP = this.targetScrollP;
      this.prevScrollP = this.targetScrollP;
    }
  }

  getSmoothScrollProgress(): number {
    return this.smoothScrollP;
  }

  private setCursor(cursor: string): void {
    if (cursor !== this.lastCursor) {
      this.lastCursor = cursor;
      this.hitEl.style.cursor = cursor;
    }
  }

  private refreshLayoutRects(): void {
    const cr = this.canvasHost.getBoundingClientRect();
    this.cRect.left = cr.left;
    this.cRect.top = cr.top;
    this.cRect.width = Math.max(1, cr.width);
    this.cRect.height = Math.max(1, cr.height);
    const pr = this.plateEl.getBoundingClientRect();
    this.pRect.left = pr.left;
    this.pRect.top = pr.top;
    this.pRect.width = Math.max(1, pr.width);
    this.pRect.height = Math.max(1, pr.height);
    this.layoutDirty = false;
  }

  private pickBookAtPointer(): number {
    if (!this.pointerInside || this.slots.length === 0 || this.targetOpen >= 0.5) return -1;
    this.rayNdc.set(this.pointerCanvasNx * 2 - 1, -(this.pointerCanvasNy * 2 - 1));
    this.raycaster.setFromCamera(this.rayNdc, this.camera);
    this.pickTargets.length = 0;
    for (const s of this.slots) {
      if (s.book.root.visible) this.pickTargets.push(s.book.caseMesh);
    }
    if (this.pickTargets.length === 0) return -1;
    const hits = this.raycaster.intersectObjects(this.pickTargets, false);
    for (const hit of hits) {
      const idx = hit.object.userData.volumeIndex;
      if (typeof idx === "number") return idx;
    }
    return -1;
  }

  /**
   * Projects the active open book's exact 3D spine, fore-edges, head, and tail into client pixel space
   * so hover, stationary hold, and drag coordinates match the rendered geometry 1:1 across every layout.
   */
  private computeOpenBookPointerCoords(clientX: number, clientY: number): {
    inside: boolean;
    dir: 1 | -1 | 0;
    onSpine: boolean;
    dxFromSpine: number;
    sideNorm: number;
    grabU: number;
    grabV: number;
    spineX: number;
    leftX: number;
    rightX: number;
    topY: number;
    botY: number;
  } {
    const activeBook = this.slots[this.activeIndex]?.book;
    const cRect = this.cRect;
    if (!activeBook || cRect.width <= 1 || cRect.height <= 1) {
      return {
        inside: false,
        dir: 0,
        onSpine: false,
        dxFromSpine: 0,
        sideNorm: 0,
        grabU: 0.5,
        grabV: 0.5,
        spineX: cRect.left + cRect.width * 0.5,
        leftX: cRect.left,
        rightX: cRect.left + cRect.width,
        topY: cRect.top,
        botY: cRect.top + cRect.height
      };
    }

    activeBook.openGroup.updateWorldMatrix(true, false);
    const projectLocal = (lx: number, ly: number, lz: number): { x: number; y: number } => {
      this.tmpProjVec.set(lx, ly, lz).applyMatrix4(activeBook.openGroup.matrixWorld).project(this.camera);
      return {
        x: cRect.left + (this.tmpProjVec.x * 0.5 + 0.5) * cRect.width,
        y: cRect.top + (-this.tmpProjVec.y * 0.5 + 0.5) * cRect.height
      };
    };

    const spinePt = projectLocal(0, 0, 0.3);
    const leftPt = projectLocal(-OPEN_PAGE_W, 0, 0.3);
    const rightPt = projectLocal(OPEN_PAGE_W, 0, 0.3);
    const topPt = projectLocal(0, OPEN_PAGE_H * 0.5, 0.3);
    const botPt = projectLocal(0, -OPEN_PAGE_H * 0.5, 0.3);

    const leftX = Math.min(leftPt.x, rightPt.x);
    const rightX = Math.max(leftPt.x, rightPt.x);
    const topY = Math.min(topPt.y, botPt.y);
    const botY = Math.max(topPt.y, botPt.y);
    const spineX = spinePt.x;

    const insideX = clientX >= leftX - 24 && clientX <= rightX + 24;
    const insideY = clientY >= topY - 22 && clientY <= botY + 22;
    const inside = insideX && insideY;

    const dxFromSpine = clientX - spineX;
    const halfSpan = dxFromSpine >= 0 ? Math.max(40, rightX - spineX) : Math.max(40, spineX - leftX);
    const sideNorm = Math.abs(dxFromSpine) / halfSpan;
    const onSpine = inside && sideNorm < 0.075;
    const dir: 1 | -1 | 0 = !inside || onSpine ? 0 : dxFromSpine >= 0 ? 1 : -1;
    const grabU = clamp(sideNorm, 0.04, 1.0);
    // v = 0 at bottom tail edge -> 1 at top head edge
    const grabV = clamp((botY - clientY) / Math.max(1, botY - topY), 0.04, 0.96);

    return {
      inside,
      dir,
      onSpine,
      dxFromSpine,
      sideNorm,
      grabU,
      grabV,
      spineX,
      leftX,
      rightX,
      topY,
      botY
    };
  }

  private pickOpenStaticPageAtPointer(): { readonly side: "left" | "right"; readonly uv: THREE.Vector2 } | null {
    if (!this.pointerInside || this.targetOpen < 0.5) return null;
    const activeBook = this.slots[this.activeIndex]?.book;
    if (!activeBook) return null;
    const targets = activeBook.getStaticPageMeshes();
    if (targets.length === 0) return null;
    this.rayNdc.set(this.pointerCanvasNx * 2 - 1, -(this.pointerCanvasNy * 2 - 1));
    this.raycaster.setFromCamera(this.rayNdc, this.camera);
    const hits = this.raycaster.intersectObjects(
      targets.map((t) => t.mesh),
      false
    );
    for (const hit of hits) {
      if (!hit.uv) continue;
      const entry = targets.find((t) => t.mesh === hit.object);
      if (entry) {
        return { side: entry.side, uv: hit.uv };
      }
    }
    return null;
  }

  private updateHoverState(): void {
    this.hoverDirty = false;
    const hit =
      this.pointerInside && !this.dragActive && this.targetOpen < 0.5
        ? this.pickBookAtPointer()
        : -1;
    this.hoveredIndex = hit;

    if (this.targetOpen >= 0.5) {
      if (this.highlighter !== "none" && !this.magnifierEnabled) {
        this.setCursor("none");
      } else if (this.pageDrag?.started) {
        this.setCursor("grabbing");
      } else {
        const activeBook = this.slots[this.activeIndex]?.book;
        const coords = this.pointerInside
          ? this.computeOpenBookPointerCoords(this.pointerClientX, this.pointerClientY)
          : null;
        const canTurnRight =
          activeBook != null && activeBook.getActiveSpreadIndex() < activeBook.getSpreadCount() - 1;
        const canTurnLeft = activeBook != null && activeBook.getActiveSpreadIndex() > 0;
        const overTurnable =
          coords != null &&
          ((coords.dir === 1 && canTurnRight) || (coords.dir === -1 && canTurnLeft));
        this.setCursor(overTurnable ? "grab" : "default");
      }
    } else if (this.shelfMode === "catalogue" && !this.detailOpen) {
      if (this.shelfDragActive && this.dragMoved) {
        this.setCursor("grabbing");
      } else if (hit >= 0 && hit !== this.activeIndex) {
        this.setCursor("pointer");
      } else {
        this.setCursor("grab");
      }
    } else {
      this.setCursor(this.dragActive ? "grabbing" : "grab");
    }

    // Show cover action pills only when settled cleanly at a book stop (never mid-scroll or mid-shelf-slide!)
    const midScroll =
      !this.detailOpen &&
      (Math.abs(this.smoothScrollP - Math.round(this.smoothScrollP)) > 0.06 ||
        Math.abs(this.targetScrollP - this.smoothScrollP) > 0.05);
    const midShelfSlide =
      this.shelfMode === "catalogue" &&
      !this.detailOpen &&
      (this.shelfDragActive || Math.abs(this.shelfSmoothPos - this.activeIndex) > 0.12);

    const hoveringActive =
      !midScroll &&
      !midShelfSlide &&
      hit === this.activeIndex &&
      this.targetOpen < 0.5 &&
      !this.dragActive &&
      !this.magnifierEnabled &&
      Math.hypot(this.angVelX, this.angVelY) < 0.8;
    if (hoveringActive !== this.lastHoverActive) {
      this.lastHoverActive = hoveringActive;
      this.callbacks.onHoverActiveChange?.(hoveringActive);
    }

    const hoveringOpenCenter =
      this.pointerInside &&
      this.targetOpen >= 0.5 &&
      this.highlighter === "none" &&
      !this.pageDrag?.started &&
      !this.magnifierEnabled &&
      this.computeOpenBookPointerCoords(this.pointerClientX, this.pointerClientY).onSpine;
    if (hoveringOpenCenter !== this.lastOpenCenterHover) {
      this.lastOpenCenterHover = hoveringOpenCenter;
      this.callbacks.onOpenCenterHoverChange?.(hoveringOpenCenter);
    }
  }

  private bindEvents(): void {
    const el = this.hitEl;

    el.addEventListener("pointerenter", (e) => {
      this.pointerInside = true;
      this.updatePointerNorm(e);
      this.hoverDirty = true;
    });

    el.addEventListener("pointerleave", () => {
      this.pointerInside = false;
      this.hoverDirty = false;
      this.hoveredIndex = -1;
      if (this.lastHoverActive) {
        this.lastHoverActive = false;
        this.callbacks.onHoverActiveChange?.(false);
      }
      if (this.lastOpenCenterHover) {
        this.lastOpenCenterHover = false;
        this.callbacks.onOpenCenterHoverChange?.(false);
      }
      this.loupeEl.classList.remove("is-visible");
      this.markerEl.classList.remove("is-visible", "is-drawing");
    });

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.pointerInside = true;
      this.updatePointerNorm(e);
      this.dragDownBookIndex = this.pickBookAtPointer();
      this.dragActive = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
      this.dragLastMoveTime = performance.now();
      this.angVelX = 0;
      this.angVelY = 0;
      this.autoReturnIdleSec = 0;
      this.autoReturnActive = false;
      this.autoReturnProgress = 0;
      this.pageDrag = null;
      this.highlightDragSide = null;
      this.shelfDragActive = false;
      this.shelfDragVel = 0;
      el.setPointerCapture(e.pointerId);

      if (this.targetOpen >= 0.5 && !this.magnifierEnabled) {
        const activeBook = this.slots[this.activeIndex]?.book;
        if (this.highlighter !== "none" && activeBook) {
          const hit = this.pickOpenStaticPageAtPointer();
          if (hit && activeBook.beginHighlightStroke(hit.side, hit.uv, this.highlighter)) {
            this.highlightDragSide = hit.side;
            this.markerEl.classList.add("is-drawing");
          }
          return;
        }
        const coords = this.computeOpenBookPointerCoords(e.clientX, e.clientY);
        if (activeBook && coords.inside && !coords.onSpine) {
          const dir: 1 | -1 = coords.dxFromSpine >= 0 ? 1 : -1;
          // Immediately engage tactile hold-curl on pointerdown (zero 6px deadzone!)
          if (activeBook.beginHoldOrDragTurn(dir, coords.grabU, coords.grabV)) {
            this.pageDrag = {
              dir,
              startX: e.clientX,
              startY: e.clientY,
              spineX: coords.spineX,
              leftX: coords.leftX,
              rightX: coords.rightX,
              topY: coords.topY,
              botY: coords.botY,
              grabU: coords.grabU,
              grabV: coords.grabV,
              maxDragDist: 0,
              started: true,
              progress: dir === 1 ? 0 : 1,
              vel: 0,
              lastTime: performance.now()
            };
            this.setCursor("grabbing");
            this.callbacks.onPageTurnDragChange?.(true);
          }
        }
      } else if (
        this.targetOpen < 0.5 &&
        this.shelfMode === "catalogue" &&
        !this.detailOpen &&
        !this.magnifierEnabled
      ) {
        this.shelfDragActive = true;
        this.callbacks.onDragStateChange?.(true);
      } else if (this.targetOpen < 0.5 && this.dragDownBookIndex === this.activeIndex) {
        this.callbacks.onDragStateChange?.(true);
      }
    });

    el.addEventListener("pointermove", (e) => {
      this.pointerInside = true;
      this.updatePointerNorm(e);

      if (!this.dragActive) {
        this.hoverDirty = true;
        if (
          this.hoverLockedAfterTurn &&
          Math.hypot(e.clientX - this.hoverLockX, e.clientY - this.hoverLockY) >= 12
        ) {
          this.hoverLockedAfterTurn = false;
        }
        return;
      }

      const totalDist = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
      if (totalDist > 6) this.dragMoved = true;

      if (this.targetOpen >= 0.5 && this.highlightDragSide !== null) {
        const activeBook = this.slots[this.activeIndex]?.book;
        const hit = this.pickOpenStaticPageAtPointer();
        if (activeBook && hit && hit.side === this.highlightDragSide) {
          activeBook.extendHighlightStroke(hit.side, hit.uv);
        }
      } else if (this.targetOpen >= 0.5 && this.pageDrag?.started) {
        const activeBook = this.slots[this.activeIndex]?.book;
        const horizDelta = this.pageDrag.startX - e.clientX; // positive pulling left
        const intendedPull = this.pageDrag.dir === 1 ? horizDelta : -horizDelta;
        this.pageDrag.maxDragDist = Math.max(this.pageDrag.maxDragDist, Math.abs(horizDelta));
        const grabV = clamp(
          (this.pageDrag.botY - e.clientY) / Math.max(1, this.pageDrag.botY - this.pageDrag.topY),
          0.05,
          0.95
        );
        const halfW =
          this.pageDrag.dir === 1
            ? Math.max(40, this.pageDrag.rightX - this.pageDrag.spineX)
            : Math.max(40, this.pageDrag.spineX - this.pageDrag.leftX);
        const grabU = clamp(Math.abs(e.clientX - this.pageDrag.spineX) / halfW, 0.05, 1.0);
        this.pageDrag.grabV = grabV;
        this.pageDrag.grabU = grabU;

        // Keep deep stationary hold-curl alive until horizontal pull actually crosses 10px!
        // Sliding vertically while holding smoothly pivots the curled corner top <-> mid <-> bottom.
        if (activeBook && (this.pageDrag.maxDragDist > 10 || intendedPull > 10)) {
          const bookSpanPx = Math.max(160, (this.pageDrag.rightX - this.pageDrag.leftX) * 0.8);
          const nextP =
            this.pageDrag.dir === 1
              ? clamp(horizDelta / bookSpanPx, 0.002, 0.998)
              : clamp(1 + horizDelta / bookSpanPx, 0.002, 0.998);
          const now = performance.now();
          const dtSec = Math.max(0.008, (now - this.pageDrag.lastTime) / 1000);
          const instVel = (nextP - this.pageDrag.progress) / dtSec;
          this.pageDrag.vel = this.pageDrag.vel * 0.55 + instVel * 0.45;
          this.pageDrag.progress = nextP;
          this.pageDrag.lastTime = now;
          activeBook.updateDragPageTurn(nextP, grabU, grabV);
        } else if (activeBook) {
          activeBook.updateHoldPageTurn(grabU, grabV);
        }
      } else if (this.shelfDragActive && this.dragMoved) {
        const now = performance.now();
        const moveDt = Math.max(0.008, Math.min(0.06, (now - this.dragLastMoveTime) / 1000));
        const dx = e.clientX - this.dragLastX;
        const count = Math.max(1, this.slots.length);
        const pxPerBook = Math.max(72, Math.min(115, this.cRect.width * 0.068));
        const deltaBooks = -dx / pxPerBook;
        const rawNext = this.shelfTargetPos + deltaBooks;
        // Soft rubber-band past shelf ends
        if (rawNext < 0) {
          this.shelfTargetPos = Math.max(-0.35, this.shelfTargetPos + deltaBooks * 0.28);
        } else if (rawNext > count - 1) {
          this.shelfTargetPos = Math.min(count - 1 + 0.35, this.shelfTargetPos + deltaBooks * 0.28);
        } else {
          this.shelfTargetPos = rawNext;
        }
        const instVel = deltaBooks / moveDt;
        this.shelfDragVel = this.shelfDragVel * 0.45 + instVel * 0.55;
        this.dragLastMoveTime = now;
        this.setCursor("grabbing");
      } else if (
        this.targetOpen < 0.5 &&
        this.dragMoved &&
        (this.dragDownBookIndex === this.activeIndex || this.dragDownBookIndex === -1)
      ) {
        const now = performance.now();
        const moveDt = Math.max(0.008, Math.min(0.06, (now - this.dragLastMoveTime) / 1000));
        const dx = e.clientX - this.dragLastX;
        const dy = e.clientY - this.dragLastY;
        const dragRate = 0.0095;
        const dAngleX = dy * dragRate;
        const dAngleY = dx * dragRate;
        const mag = Math.hypot(dAngleX, dAngleY);
        if (mag > 1e-6) {
          // True unconstrained 360-deg screen-space quaternion trackball rotation
          this.tmpAxis.set(dAngleX / mag, dAngleY / mag, 0);
          this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, mag);
          this.userQuat.premultiply(this.tmpDeltaQuat).normalize();

          const instWx = dAngleX / moveDt;
          const instWy = dAngleY / moveDt;
          this.angVelX = this.angVelX * 0.35 + instWx * 0.65;
          this.angVelY = this.angVelY * 0.35 + instWy * 0.65;
          const speed = Math.hypot(this.angVelX, this.angVelY);
          const maxSpinSpeed = 34;
          if (speed > maxSpinSpeed) {
            const s = maxSpinSpeed / speed;
            this.angVelX *= s;
            this.angVelY *= s;
          }
        }
        this.dragLastMoveTime = now;
        this.autoReturnIdleSec = 0;
        this.autoReturnActive = false;
      }

      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
    });

    const finishPointer = (e: PointerEvent, isCancel: boolean) => {
      if (!this.dragActive) return;
      const clickedIndex = this.dragDownBookIndex;
      const activePageDrag = this.pageDrag;
      const wasHighlighting = this.highlightDragSide !== null;
      const wasShelfDrag = this.shelfDragActive;
      this.pageDrag = null;
      this.highlightDragSide = null;
      this.shelfDragActive = false;
      this.markerEl.classList.remove("is-drawing");
      this.dragActive = false;
      this.dragDownBookIndex = -1;
      if (performance.now() - this.dragLastMoveTime > 75 || isCancel) {
        this.angVelX = 0;
        this.angVelY = 0;
        this.shelfDragVel = 0;
      }
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
      this.callbacks.onDragStateChange?.(false);

      if (wasHighlighting) {
        this.slots[this.activeIndex]?.book.endHighlightStroke();
        this.updateHoverState();
        return;
      }
      if (this.targetOpen >= 0.5 && this.highlighter !== "none") {
        this.updateHoverState();
        return;
      }
      if (wasShelfDrag && this.dragMoved) {
        const count = Math.max(1, this.slots.length);
        const projected = this.shelfTargetPos + this.shelfDragVel * 0.14;
        const snapped = clamp(Math.round(projected), 0, count - 1);
        this.shelfTargetPos = snapped;
        this.shelfDragVel = 0;
        if (snapped !== this.activeIndex) {
          this.callbacks.onSelectVolume?.(snapped, snapped >= this.activeIndex ? 1 : -1);
        }
        this.updateHoverState();
        return;
      }

      if (activePageDrag?.started) {
        const activeBook = this.slots[this.activeIndex]?.book;
        if (activeBook) {
          // Stationary press-hold-release (< 12px drag) commits turn cleanly;
          // dragged turns commit past threshold/flick or cancel smoothly when returned to edge!
          const stationaryHoldClick = activePageDrag.maxDragDist < 12;
          const draggedCommit =
            activePageDrag.dir === 1
              ? activePageDrag.progress > 0.34 || activePageDrag.vel > 0.62
              : activePageDrag.progress < 0.66 || activePageDrag.vel < -0.62;
          const commit = !isCancel && (stationaryHoldClick || draggedCommit);
          const targetSpread = clamp(
            activeBook.getActiveSpreadIndex() + (commit ? activePageDrag.dir : 0),
            0,
            activeBook.getSpreadCount() - 1
          );
          if (commit) {
            this.hoverLockedAfterTurn = true;
            this.hoverLockX = e.clientX;
            this.hoverLockY = e.clientY;
          }
          activeBook.releaseDragPageTurn(
            commit,
            () => {
              this.callbacks.onPageTurnDragChange?.(false);
            },
            activePageDrag.vel
          );
          if (commit) {
            this.callbacks.onSpreadCommitted?.(targetSpread);
            activeBook.prewarmSpreads(this.renderer, targetSpread);
          }
        } else {
          this.callbacks.onPageTurnDragChange?.(false);
        }
      } else if (!isCancel && !this.dragMoved) {
        if (this.targetOpen >= 0.5) {
          const coords = this.computeOpenBookPointerCoords(e.clientX, e.clientY);
          if (coords.inside) {
            this.callbacks.onOpenPageClick?.(coords.dxFromSpine < 0 ? "left" : "right", coords.grabV);
          }
        } else if (
          this.shelfMode === "catalogue" &&
          !this.detailOpen &&
          clickedIndex >= 0 &&
          clickedIndex !== this.activeIndex
        ) {
          this.shelfTargetPos = clickedIndex;
          this.callbacks.onSelectVolume?.(clickedIndex, clickedIndex >= this.activeIndex ? 1 : -1);
        } else {
          this.callbacks.onBookClick?.();
        }
      }
      this.updateHoverState();
    };

    el.addEventListener("pointerup", (e) => finishPointer(e, false));
    el.addEventListener("pointercancel", (e) => finishPointer(e, true));

    el.addEventListener("dblclick", () => {
      if (this.targetOpen < 0.5) {
        this.angVelX = 0;
        this.angVelY = 0;
        this.autoReturnIdleSec = 0;
        this.autoReturnStartQuat.copy(this.userQuat);
        this.autoReturnProgress = 0.25;
        this.autoReturnActive = true;
      }
    });
  }

  private updatePointerNorm(e: PointerEvent): void {
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;
    const cRect = this.cRect;
    if (cRect.width > 0 && cRect.height > 0) {
      this.pointerCanvasNx = clamp((e.clientX - cRect.left) / cRect.width, 0, 1);
      this.pointerCanvasNy = clamp((e.clientY - cRect.top) / cRect.height, 0, 1);
    }
    const pRect = this.pRect;
    if (pRect.width > 0 && pRect.height > 0) {
      this.pointerPlateNx = clamp((e.clientX - pRect.left) / pRect.width, 0, 1);
      this.pointerPlateNy = clamp((e.clientY - pRect.top) / pRect.height, 0, 1);
    }
  }

  private handleResize(): void {
    this.refreshLayoutRects();
    this.canvasW = Math.max(1, Math.round(this.cRect.width));
    this.canvasH = Math.max(1, Math.round(this.cRect.height));
    this.renderer.setSize(this.canvasW, this.canvasH, false);
    this.camera.aspect = this.canvasW / this.canvasH;
    this.camera.updateProjectionMatrix();
    this.tanHalfFov = Math.tan((this.camera.fov * 0.5 * Math.PI) / 180);
    this.renderer.shadowMap.needsUpdate = true;
  }

  setBackdropImageUrl(url: string): void {
    const img = new Image();
    img.src = url;
    img.addEventListener(
      "load",
      () => {
        this.backdropImage = img;
      },
      { once: true }
    );
  }

  private resetUserOrientation(): void {
    this.userQuat.copy(this.identityQuat);
    this.angVelX = 0;
    this.angVelY = 0;
    this.autoReturnIdleSec = 0;
    this.autoReturnActive = false;
    this.autoReturnProgress = 0;
  }

  setShelfMode(mode: PressShelfMode): void {
    if (this.shelfMode === mode) return;
    this.shelfMode = mode;
    this.layoutDirty = true;
    this.layoutTransitionUntil = performance.now() + 560;
    this.resetUserOrientation();
    this.shelfTargetPos = this.activeIndex;
    this.shelfSmoothPos = this.activeIndex;
  }

  setTheme(mode: PressThemeMode): void {
    this.theme = mode;
    if (mode === "morning") {
      this.hemiLight.color.setHex(0xfffaf2);
      this.keyLight.color.setHex(0xfff6e9);
      this.fillLight.color.setHex(0xdbe5f4);
      this.renderer.toneMappingExposure = 0.98;
    } else if (mode === "noon") {
      this.hemiLight.color.setHex(0xfff7ec);
      this.keyLight.color.setHex(0xfff5e4);
      this.fillLight.color.setHex(0xd2cee2);
      this.renderer.toneMappingExposure = 0.96;
    } else {
      this.hemiLight.color.setHex(0xd6e1f2);
      this.keyLight.color.setHex(0xeef2fa);
      this.fillLight.color.setHex(0x687996);
      this.renderer.toneMappingExposure = 0.92;
    }
  }

  setActiveIndex(nextIndex: number, spreadIndex = 0): void {
    const count = this.slots.length;
    if (count === 0) return;
    const clamped = clamp(nextIndex, 0, count - 1);
    const activeSlot = this.slots[clamped];
    if (!activeSlot) return;

    activeSlot.book.setHighlighter(this.highlighter);
    if (
      this.targetOpen >= 0.5 &&
      !activeSlot.book.isTurningOrPeeking() &&
      spreadIndex !== activeSlot.book.getActiveSpreadIndex()
    ) {
      activeSlot.book.applySpreadTextures(spreadIndex);
      activeSlot.book.prewarmSpreads(this.renderer, spreadIndex);
    }

    if (clamped === this.activeIndex) {
      if (!this.shelfDragActive && !this.shelfWheelSettleTimer) {
        this.shelfTargetPos = clamped;
      }
      return;
    }
    this.activeIndex = clamped;
    if (!this.shelfDragActive && !this.shelfWheelSettleTimer) {
      this.shelfTargetPos = clamped;
      if (this.shelfMode !== "catalogue") {
        this.shelfSmoothPos = clamped;
      }
    }

    this.resetUserOrientation();
    activeSlot.book.setOpenProgress(this.currentOpen);
  }

  setBookOpen(open: boolean, spreadIndex?: number, instant = false): void {
    const wasOpen = this.targetOpen >= 0.5;
    this.targetOpen = open ? 1 : 0;
    if (instant) {
      this.openAnimLinear = this.targetOpen;
      this.currentOpen = this.targetOpen;
    }
    this.layoutDirty = true;
    const activeSlot = this.slots[this.activeIndex];
    if (open && activeSlot) {
      const targetSpread =
        typeof spreadIndex === "number" ? spreadIndex : activeSlot.book.getActiveSpreadIndex();
      if (!wasOpen && !instant && targetSpread > 0 && !this.reducedMotion) {
        this.hoverLockedAfterTurn = true;
        this.hoverLockX = this.pointerClientX;
        this.hoverLockY = this.pointerClientY;
        activeSlot.book.triggerOpenCascade(targetSpread);
      } else if (
        !activeSlot.book.isTurningOrPeeking() &&
        (!wasOpen || targetSpread !== activeSlot.book.getActiveSpreadIndex())
      ) {
        activeSlot.book.applySpreadTextures(targetSpread);
      }
      activeSlot.book.prewarmSpreads(this.renderer, targetSpread);
      this.angVelX = 0;
      this.angVelY = 0;
      this.autoReturnIdleSec = 0;
      this.autoReturnActive = false;
      if (this.lastHoverActive) {
        this.lastHoverActive = false;
        this.callbacks.onHoverActiveChange?.(false);
      }
    }
  }

  setDetailOpen(open: boolean): void {
    if (this.detailOpen !== open) {
      this.detailOpen = open;
      this.layoutDirty = true;
      this.layoutTransitionUntil = performance.now() + 560;
    }
  }

  turnToSpread(index: number, onComplete?: () => void, grabV = 0.78): boolean {
    const activeSlot = this.slots[this.activeIndex];
    if (!activeSlot) return false;
    if (this.currentOpen < 0.75) {
      activeSlot.book.applySpreadTextures(index);
      activeSlot.book.prewarmSpreads(this.renderer, index);
      onComplete?.();
      return true;
    }
    this.callbacks.onPageTurnDragChange?.(true);
    this.hoverLockedAfterTurn = true;
    this.hoverLockX = this.pointerClientX;
    this.hoverLockY = this.pointerClientY;
    const started = activeSlot.book.startPageTurn(
      index,
      () => {
        this.callbacks.onPageTurnDragChange?.(false);
        activeSlot.book.prewarmSpreads(this.renderer, index);
        onComplete?.();
      },
      grabV
    );
    if (!started) {
      this.callbacks.onPageTurnDragChange?.(false);
    }
    return started;
  }

  setHighlighter(color: HighlighterColor): void {
    this.highlighter = color;
    this.slots[this.activeIndex]?.book.setHighlighter(color);
    this.markerEl.dataset.color = color;
    if (color === "none") {
      this.highlightDragSide = null;
      this.markerEl.classList.remove("is-visible", "is-drawing");
    }
    this.hoverDirty = true;
  }

  private renderMarker(): void {
    const show =
      this.targetOpen >= 0.5 &&
      this.currentOpen >= 0.92 &&
      this.highlighter !== "none" &&
      !this.magnifierEnabled &&
      this.pointerInside;
    if (!show) {
      this.markerEl.classList.remove("is-visible", "is-drawing");
      return;
    }
    const px = this.pointerPlateNx * Math.max(1, this.pRect.width);
    const py = this.pointerPlateNy * Math.max(1, this.pRect.height);
    // Align the chisel tip (bottom-center of the 46x230 SVG) directly to the cursor contact point
    this.markerEl.style.transform = `translate3d(${px - 22}px, ${py - 224}px, 0)`;
    this.markerEl.classList.add("is-visible");
  }

  setMagnifierEnabled(enabled: boolean): void {
    this.magnifierEnabled = enabled;
    if (!enabled) {
      this.loupeEl.classList.remove("is-visible");
    }
  }

  setExternalHoverActive(active: boolean): void {
    this.externalHoverActive = active;
  }

  private renderLoupe(): void {
    if (!this.magnifierEnabled || !this.pointerInside || this.dragActive) {
      this.loupeEl.classList.remove("is-visible");
      return;
    }

    const pRect = this.pRect;
    const pw = Math.max(1, pRect.width);
    const ph = Math.max(1, pRect.height);
    const loupePx = Math.min(280, Math.round(Math.min(pw, ph) * 0.42));
    const left = clamp(this.pointerPlateNx * pw, loupePx * 0.35, pw - loupePx * 0.35);
    const top = clamp(this.pointerPlateNy * ph, loupePx * 0.35, ph - loupePx * 0.35);

    this.loupeEl.style.width = `${loupePx}px`;
    this.loupeEl.style.height = `${loupePx}px`;
    this.loupeEl.style.transform = `translate3d(${left - loupePx * 0.5}px, ${top - loupePx * 0.5}px, 0)`;
    this.loupeEl.classList.add("is-visible");

    const zoom = 2.35;
    const cw = this.loupeCanvas.width;
    const ch = this.loupeCanvas.height;
    const ctx = this.loupeCtx;
    ctx.clearRect(0, 0, cw, ch);

    if (this.shelfMode === "featured" && this.backdropImage && this.backdropImage.naturalWidth > 0) {
      const iw = this.backdropImage.naturalWidth;
      const ih = this.backdropImage.naturalHeight;
      const boxAspect = pw / ph;
      const imgAspect = iw / ih;
      let visW = iw;
      let visH = ih;
      let visX = 0;
      let visY = 0;
      if (imgAspect > boxAspect) {
        visW = ih * boxAspect;
        visX = (iw - visW) * 0.5;
      } else {
        visH = iw / boxAspect;
        visY = (ih - visH) * 0.5;
      }
      const focusImgX = visX + this.pointerPlateNx * visW;
      const focusImgY = visY + this.pointerPlateNy * visH;
      const cropW = ((loupePx / pw) * visW) / zoom;
      const cropH = ((loupePx / ph) * visH) / zoom;
      ctx.drawImage(
        this.backdropImage,
        focusImgX - cropW * 0.5,
        focusImgY - cropH * 0.5,
        cropW,
        cropH,
        0,
        0,
        cw,
        ch
      );
    }

    const fullW = this.canvasW * zoom;
    const fullH = this.canvasH * zoom;
    const focusX = this.pointerCanvasNx * fullW;
    const focusY = this.pointerCanvasNy * fullH;
    this.camera.setViewOffset(
      fullW,
      fullH,
      focusX - loupePx * 0.5,
      focusY - loupePx * 0.5,
      loupePx,
      loupePx
    );
    this.renderer.shadowMap.needsUpdate = false;
    this.renderer.render(this.scene, this.camera);
    ctx.drawImage(this.renderer.domElement, 0, 0, cw, ch);
    this.camera.clearViewOffset();

    if (!this.loupeSheenGrad || this.loupeSheenSize !== cw) {
      this.loupeSheenSize = cw;
      const sheen = ctx.createRadialGradient(cw * 0.34, ch * 0.28, 12, cw * 0.5, ch * 0.5, cw * 0.52);
      sheen.addColorStop(0, "rgba(255, 255, 255, 0.14)");
      sheen.addColorStop(0.7, "rgba(255, 255, 255, 0)");
      sheen.addColorStop(1, "rgba(0, 0, 0, 0.24)");
      this.loupeSheenGrad = sheen;
    }
    ctx.fillStyle = this.loupeSheenGrad;
    ctx.fillRect(0, 0, cw, ch);
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // 1. Smoothly follow continuous scroll progress & deterministic 580ms open-book cover swing
    const lambda = this.reducedMotion ? 40 : 9.0;
    this.prevScrollP = this.smoothScrollP;
    // Crisp 1:1 scrubbed scroll tracking (lambda = 18) with zero snap-back or sluggish lag
    this.smoothScrollP = damp(this.smoothScrollP, this.targetScrollP, this.reducedMotion ? 40 : 18.0, dt);
    const scrollVel = (this.smoothScrollP - this.prevScrollP) / dt;

    const openDuration = this.reducedMotion ? 0.36 : 0.58;
    if (this.openAnimLinear < this.targetOpen) {
      this.openAnimLinear = Math.min(this.targetOpen, this.openAnimLinear + dt / openDuration);
    } else if (this.openAnimLinear > this.targetOpen) {
      this.openAnimLinear = Math.max(this.targetOpen, this.openAnimLinear - dt / openDuration);
    }
    this.currentOpen = smootherstep(0, 1, this.openAnimLinear);

    const inScrollStage = !this.detailOpen && this.targetOpen < 0.5;
    const morphStart = FEATURED_VOLUME_COUNT - 1; // 2.0 (last Featured book)
    const morphU = inScrollStage ? clamp(this.smoothScrollP - morphStart, 0, 1) : 0;
    const targetCat = inScrollStage ? smoothstep(0.05, 0.96, morphU) : 0;
    this.catalogueBlend = damp(this.catalogueBlend, targetCat, lambda, dt);

    // Immediately dismiss cover action pills if the user begins scrolling
    if (
      this.lastHoverActive &&
      inScrollStage &&
      (Math.abs(this.smoothScrollP - Math.round(this.smoothScrollP)) > 0.06 ||
        Math.abs(scrollVel) > 0.15)
    ) {
      this.lastHoverActive = false;
      this.callbacks.onHoverActiveChange?.(false);
    }

    // 2. Unconstrained 360-deg trackball throw-spin (~2.5-3 turns on brisk flick) + delayed auto-return
    if (this.targetOpen >= 0.5) {
      this.angVelX = 0;
      this.angVelY = 0;
      this.autoReturnIdleSec = 0;
      this.autoReturnActive = false;
      this.userQuat.slerp(this.identityQuat, 1 - Math.exp(-9 * dt));
    } else if (this.dragActive) {
      if (now - this.dragLastMoveTime > 80) {
        const holdDecay = Math.exp(-16 * dt);
        this.angVelX *= holdDecay;
        this.angVelY *= holdDecay;
      }
      this.autoReturnIdleSec = 0;
      this.autoReturnActive = false;
    } else {
      const angSpeed = Math.hypot(this.angVelX, this.angVelY);
      if (angSpeed > 0.04) {
        this.autoReturnIdleSec = 0;
        this.autoReturnActive = false;
        this.tmpAxis.set(this.angVelX / angSpeed, this.angVelY / angSpeed, 0);
        this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, angSpeed * dt);
        this.userQuat.premultiply(this.tmpDeltaQuat).normalize();
        // Silky low-friction damping: ~26 rad/s throw coasts for ~2.9 full turns!
        const friction = Math.exp(-1.45 * dt);
        this.angVelX *= friction;
        this.angVelY *= friction;
        if (Math.hypot(this.angVelX, this.angVelY) < 0.04) {
          this.angVelX = 0;
          this.angVelY = 0;
          if (this.pointerInside) this.hoverDirty = true;
        }
      } else {
        this.angVelX = 0;
        this.angVelY = 0;
        const poseAngle = 2 * Math.acos(clamp(Math.abs(this.userQuat.w), 0, 1));
        if (poseAngle > 0.02) {
          if (this.magnifierEnabled) {
            this.autoReturnIdleSec = 0;
            this.autoReturnActive = false;
          } else if (!this.autoReturnActive) {
            this.autoReturnIdleSec += dt;
            if (this.autoReturnIdleSec >= 2.6) {
              this.autoReturnActive = true;
              this.autoReturnProgress = 0;
              this.autoReturnStartQuat.copy(this.userQuat);
            }
          }
          if (this.autoReturnActive) {
            const retDuration = this.reducedMotion ? 0.45 : 1.15;
            this.autoReturnProgress = Math.min(1, this.autoReturnProgress + dt / retDuration);
            const ease = smootherstep(0, 1, this.autoReturnProgress);
            this.userQuat.slerpQuaternions(this.autoReturnStartQuat, this.identityQuat, ease);
            if (this.autoReturnProgress >= 1) {
              this.userQuat.copy(this.identityQuat);
              this.autoReturnActive = false;
              this.autoReturnIdleSec = 0;
            }
          }
        } else {
          this.userQuat.copy(this.identityQuat);
          this.autoReturnActive = false;
          this.autoReturnIdleSec = 0;
        }
      }
    }

    // 3. Smooth pointer coordinates
    const rawPx = this.pointerInside ? (this.pointerPlateNx - 0.5) * 2 : 0;
    const rawPy = this.pointerInside ? (this.pointerPlateNy - 0.5) * 2 : 0;
    this.smoothPx = damp(this.smoothPx, rawPx, 6, dt);
    this.smoothPy = damp(this.smoothPy, rawPy, 6, dt);

    // Refresh cached layout rects only on ResizeObserver/scroll or active CSS transition!
    if (this.layoutDirty || now < this.layoutTransitionUntil) {
      this.refreshLayoutRects();
    }

    // 4. Align 3D books cleanly to cached plateEl rect while staying completely UNCLIPPED.
    //    Smoothly widen FOV 25° (closed) -> 36° (open) with cached tanHalfFov.
    const open = this.currentOpen;
    const activeFov = CAMERA_FOV_CLOSED + (CAMERA_FOV_OPEN - CAMERA_FOV_CLOSED) * open;
    if (
      Math.abs(this.camera.fov - activeFov) > 0.005 ||
      ((open === 0 || open === 1) && this.camera.fov !== activeFov)
    ) {
      this.camera.fov = activeFov;
      this.camera.updateProjectionMatrix();
      this.tanHalfFov = Math.tan((this.camera.fov * 0.5 * Math.PI) / 180);
    }
    const tanHalfFov = this.tanHalfFov;

    const cRect = this.cRect;
    const pRect = this.pRect;
    const plateW = Math.max(1, pRect.width);
    const plateH = Math.max(1, pRect.height);
    const heightRatio = plateH / Math.max(1, cRect.height);
    const plateAspect = plateW / plateH;

    const closedFitH = 25.4 / (2 * tanHalfFov * heightRatio * (this.detailOpen ? 0.85 : 0.88));
    const closedFitW = 19.8 / (2 * tanHalfFov * heightRatio * plateAspect * 0.88);
    const featuredZ = Math.max(closedFitH, closedFitW);

    const catFitH = 23.68 / (2 * tanHalfFov * heightRatio * 0.78);
    const catFitW = 34.0 / (2 * tanHalfFov * heightRatio * plateAspect * 0.94);
    const catalogueZ = Math.max(catFitH, catFitW);

    const viewportAspect = Math.max(0.5, cRect.width / Math.max(1, cRect.height));
    // Monumental open-book scale in Featured, Full Catalogue, AND Details split view
    // (in Details, the huge open book extends gracefully over the editorial column & ticker like stripe.press!)
    const openFitH = 23.68 / (2 * tanHalfFov * heightRatio * (this.detailOpen ? 0.94 : 0.91));
    const openFitViewportW = 35.2 / (2 * tanHalfFov * viewportAspect * 0.94);
    const openZ = Math.max(openFitH, openFitViewportW);

    const shelfZ = featuredZ + (catalogueZ - featuredZ) * this.catalogueBlend;
    const targetCamZ = shelfZ + (openZ - shelfZ) * open;
    this.camera.position.z = damp(this.camera.position.z, targetCamZ, 8, dt);

    // Align shelfRig center to plateEl center inside the full-viewport canvas
    const worldPerPx = (2 * this.camera.position.z * tanHalfFov) / Math.max(1, cRect.height);
    const dxPx = pRect.left + plateW * 0.5 - (cRect.left + cRect.width * 0.5);
    const dyPx = pRect.top + plateH * 0.5 - (cRect.top + cRect.height * 0.5);
    this.shelfRig.position.x = dxPx * worldPerPx;
    this.shelfRig.position.y = -dyPx * worldPerPx;

    // Dramatic gallery studio lighting rig for open book:
    // Dominant raking upper-right key light aimed directly at the active book casts long, velvety
    // shadows leftward across the opposing page and carves deep cool shadow across turning leaves!
    const envBase = this.theme === "morning" ? 0.78 : this.theme === "noon" ? 0.68 : 0.5;
    const envOpen = this.theme === "morning" ? 0.36 : this.theme === "noon" ? 0.30 : 0.22;
    this.scene.environmentIntensity = envBase + (envOpen - envBase) * open;
    this.scene.environmentRotation.set(0, open * 0.22, 0);

    const baseHemi = this.theme === "morning" ? 0.62 : this.theme === "noon" ? 0.54 : 0.42;
    const openHemi = this.theme === "morning" ? 0.25 : this.theme === "noon" ? 0.22 : 0.16;
    this.hemiLight.intensity = baseHemi + (openHemi - baseHemi) * open;

    const closedGround =
      this.theme === "morning" ? 0x6b6358 : this.theme === "noon" ? 0x3a3146 : 0x181a24;
    const openGround =
      this.theme === "morning" ? 0x767a84 : this.theme === "noon" ? 0x564e5c : 0x262c3a;
    this.hemiLight.groundColor.setHex(closedGround);
    if (open > 0.001) {
      this.tmpColor.setHex(openGround);
      this.hemiLight.groundColor.lerp(this.tmpColor, open);
    }

    const baseKey = this.theme === "morning" ? 1.2 : this.theme === "noon" ? 1.28 : 1.18;
    const openKey = this.theme === "morning" ? 2.22 : this.theme === "noon" ? 2.18 : 1.85;
    this.keyLight.intensity = baseKey + (openKey - baseKey) * open;

    const baseFill = this.theme === "morning" ? 0.42 : this.theme === "noon" ? 0.38 : 0.34;
    const openFill = this.theme === "morning" ? 0.12 : this.theme === "noon" ? 0.11 : 0.09;
    this.fillLight.intensity = baseFill + (openFill - baseFill) * open;

    // Track keyLight target directly onto the open book's world center so the 2048x2048 shadow map
    // stays dead-centered in Featured, Full Catalogue, AND Details split view!
    const activeSlotNow = this.slots[this.activeIndex];
    const lightTargetX =
      open > 0.05 && activeSlotNow
        ? this.shelfRig.position.x + activeSlotNow.posX
        : 0;
    const lightTargetY =
      open > 0.05 && activeSlotNow
        ? this.shelfRig.position.y + activeSlotNow.posY
        : 0;
    this.keyLight.target.position.set(lightTargetX, lightTargetY, 0);
    this.keyLight.target.updateMatrixWorld();

    // Closed/Catalogue: upper-left key; Open Book: eye-level right-side studio softbox (+25, +4, +34)
    // producing a nearly vertical (~7 deg), velvety leftward cast shadow reaching ~50% across the left page
    // and silky cylindrical shading across the curved rising leaf (matching studio daylight geometry 1:1)!
    const catKeyBlend = this.catalogueBlend * (1 - open);
    const closedKeyX = -14 + 4 * catKeyBlend;
    const closedKeyY = 18 + 9 * catKeyBlend;
    const closedKeyZ = 56 - 4 * catKeyBlend;
    const openKeyX = lightTargetX + 25;
    const openKeyY = lightTargetY + 4;
    const openKeyZ = 34;
    this.keyLight.position.set(
      closedKeyX + (openKeyX - closedKeyX) * open,
      closedKeyY + (openKeyY - closedKeyY) * open,
      closedKeyZ + (openKeyZ - closedKeyZ) * open
    );
    this.keyLight.shadow.radius = 2.4 + 2.8 * catKeyBlend + 6.0 * open;
    // Soft opposing cool fill from lower-left-front so deep turning-leaf shadows retain crisp ink readability
    this.fillLight.position.set(
      24 - 46 * open,
      -8 - 8 * open,
      36 - 12 * open
    );

    // Tighten shadow frustum dynamically whenever open (all modes!) for crisp 2048px page-turn shadows
    const wantShadowMode =
      open >= 0.35
        ? 2
        : this.catalogueBlend > 0.35 || this.shelfMode === "catalogue"
          ? 1
          : 0;
    if (wantShadowMode !== this.shadowFrustumMode) {
      this.shadowFrustumMode = wantShadowMode;
      const sc = this.keyLight.shadow.camera;
      if (wantShadowMode === 2) {
        sc.left = -24;
        sc.right = 24;
        sc.top = 20;
        sc.bottom = -20;
        sc.near = 6;
        sc.far = 115;
      } else if (wantShadowMode === 1) {
        sc.left = -52;
        sc.right = 52;
        sc.top = 28;
        sc.bottom = -28;
        sc.near = 8;
        sc.far = 135;
      } else {
        sc.left = -26;
        sc.right = 26;
        sc.top = 18;
        sc.bottom = -18;
        sc.near = 8;
        sc.far = 115;
      }
      sc.updateProjectionMatrix();
    }

    // Exact 1:1 vertical world stride matching the stacked painting cards (plateH + 18px gap)
    const worldStrideY = (plateH + 18) * worldPerPx;
    const shadowZ = (-6.2 - this.catalogueBlend * 5.2) * (1 - open) + -5.5 * open;
    this.shadowPlane.visible = open < 0.85;
    this.shadowPlane.position.z = shadowZ;
    // Clamp shadow receiver cleanly inside the painting card in Featured & Details modes
    // with exact projective center alignment so cast shadows NEVER spill outside the card on scroll!
    if (this.detailOpen || this.catalogueBlend < 0.25) {
      const camZ = Math.max(10, this.camera.position.z);
      const dShadow = Math.max(8, camZ - shadowZ);
      const depthRatio = dShadow / camZ;
      this.shadowPlane.position.x = this.shelfRig.position.x * (depthRatio - 1);
      this.shadowPlane.position.y = this.shelfRig.position.y * (depthRatio - 1);
      const shadowWorldPerPx = (2 * dShadow * tanHalfFov) / Math.max(1, cRect.height);
      const cardShadowW = Math.max(4, (plateW - 14) * shadowWorldPerPx);
      const cardShadowH = Math.max(4, (plateH - 14) * shadowWorldPerPx);
      this.shadowPlane.scale.set(cardShadowW / 220, cardShadowH / 180, 1);
    } else {
      this.shadowPlane.position.x = 0;
      this.shadowPlane.position.y = 0;
      this.shadowPlane.scale.set(1, 1, 1);
    }
    const baseShadowOpacity =
      this.catalogueBlend >= 0.35
        ? this.theme === "morning"
          ? 0.2
          : this.theme === "noon"
            ? 0.26
            : 0.3
        : this.theme === "morning"
          ? 0.28
          : this.theme === "noon"
            ? 0.34
            : 0.38;
    this.shadowMat.opacity = baseShadowOpacity * (1 - open);

    // Subtle broad studio sheen lamp gliding smoothly with cursor across curved open pages
    const restingLampX = this.shelfRig.position.x + 5.0;
    const restingLampY = this.shelfRig.position.y + 4.8;
    const pointerWorldX =
      this.shelfRig.position.x + (this.pointerPlateNx - 0.5) * plateW * worldPerPx;
    const pointerWorldY =
      this.shelfRig.position.y - (this.pointerPlateNy - 0.5) * plateH * worldPerPx;

    const targetMouseX = this.pointerInside ? pointerWorldX : restingLampX;
    const targetMouseY = this.pointerInside ? pointerWorldY : restingLampY;
    this.mouseLightWorldPos.x = damp(this.mouseLightWorldPos.x, targetMouseX, 9.5, dt);
    this.mouseLightWorldPos.y = damp(this.mouseLightWorldPos.y, targetMouseY, 9.5, dt);
    this.mouseLightWorldPos.z = 16.5 + open * 1.2;
    const targetMouseStrength = this.pointerInside ? 1 : 0;
    this.mouseLightStrength = damp(this.mouseLightStrength, targetMouseStrength, 7.5, dt);

    if (this.theme === "noon") {
      this.cursorPointLight.color.setHex(0xffe6b8);
    } else if (this.theme === "night") {
      this.cursorPointLight.color.setHex(0xf6efe0);
    } else {
      this.cursorPointLight.color.setHex(0xfff9ec);
    }
    this.cursorPointLight.position.copy(this.mouseLightWorldPos);
    // Whisper-subtle specular grazing sheen only — never washes out turning-leaf cast shadows!
    const openLampCandela =
      (this.theme === "noon" ? 0.9 : this.theme === "night" ? 0.7 : 0.75) *
      (0.25 + 0.75 * this.mouseLightStrength);
    this.cursorPointLight.intensity = open * openLampCandela;

    // 5. Position & choreograph every book continuously!
    this.camera.updateMatrixWorld();
    const viewMatrix = this.camera.matrixWorldInverse;
    const count = this.slots.length;
    const idleFloat = this.reducedMotion
      ? 0
      : Math.sin(now * 0.0011) * 0.22 * (1 - this.currentOpen) * (1 - this.catalogueBlend);

    const hoveringActiveNow =
      (this.lastHoverActive || this.externalHoverActive) &&
      !this.dragActive &&
      this.targetOpen < 0.5 &&
      Math.abs(scrollVel) < 0.25;
    this.hoverPeekBlend = damp(this.hoverPeekBlend, hoveringActiveNow ? 1 : 0, 7, dt);

    const isFeaturedScroll = inScrollStage && this.smoothScrollP <= morphStart + 0.001;
    const isCatalogueMorph =
      inScrollStage && this.smoothScrollP > morphStart + 0.001 && this.smoothScrollP < FEATURED_VOLUME_COUNT - 0.015;
    const inCatalogueRow = this.shelfMode === "catalogue" && !this.detailOpen;

    // Smooth continuous Full Catalogue shelf cursor (drives drag scrub, wheel scroll, and click transitions!)
    const shelfLambda = this.reducedMotion ? 45 : this.shelfDragActive ? 26 : 10.5;
    if (inCatalogueRow && open < 0.1) {
      this.shelfSmoothPos = damp(this.shelfSmoothPos, this.shelfTargetPos, shelfLambda, dt);
      const nearest = clamp(Math.round(this.shelfSmoothPos), 0, Math.max(0, count - 1));
      if (nearest !== this.activeIndex && (this.shelfDragActive || this.shelfWheelSettleTimer !== 0)) {
        this.callbacks.onSelectVolume?.(nearest, nearest >= this.activeIndex ? 1 : -1);
      }
    } else {
      this.shelfTargetPos = this.activeIndex;
      this.shelfSmoothPos = damp(this.shelfSmoothPos, this.activeIndex, shelfLambda, dt);
    }

    const viewHalfW = this.camera.position.z * tanHalfFov * viewportAspect;
    if (isCatalogueMorph || inCatalogueRow) {
      this.computeShelfLayout(this.shelfSmoothPos, open, viewHalfW);
    }

    const liveSpinSpeed = Math.hypot(this.angVelX, this.angVelY);
    const shelfRailBaseY = 1.05;

    for (const slot of this.slots) {
      const offset = slot.index - this.activeIndex;
      const isActive = slot.index === this.activeIndex;
      let activeUserInfluence = isActive && !inCatalogueRow ? 1 : 0;

      // Smooth vertical hover lift (+Y) for standing neighbor spines in Full Catalogue!
      const wantSpineLift =
        inCatalogueRow &&
        open < 0.05 &&
        !this.shelfDragActive &&
        this.hoveredIndex === slot.index &&
        !isActive &&
        Math.abs(this.shelfSmoothPos - this.activeIndex) < 0.25;
      slot.hoverLift = damp(slot.hoverLift, wantSpineLift ? 1.15 : 0, 13, dt);

      if (isFeaturedScroll) {
        if (slot.index < FEATURED_VOLUME_COUNT) {
          // Continuous scroll-linked 3D choreography across Featured books 0 <-> 1 <-> 2 (ZYX Euler):
          const d = slot.index - this.smoothScrollP;
          const absD = Math.abs(d);
          const visible = absD < 0.88;

          const pScale = this.reducedMotion ? 0 : Math.max(0, 1 - absD * 2.4);
          activeUserInfluence = isActive ? Math.max(0, 1 - absD * 3.0) : 0;

          let x = 0;
          let y = 0;
          let z = 0;
          let rx = -0.15;
          let ry = 0.38;
          let rz = 0.11;

          if (d < 0) {
            const t = Math.min(1.2, -d);
            const liftEase = Math.pow(t, 1.62);
            const rotEase = smoothstep(0.12, 0.70, t);
            y = liftEase * worldStrideY * 1.92;
            x = rotEase * 5.2;
            z = rotEase * 2.6;
            rx = -0.15 - rotEase * 0.68;
            ry = 0.38 + rotEase * 0.24;
            rz = 0.11 + rotEase * 0.66;
          } else if (d > 0) {
            const t = Math.min(1.2, d);
            const dropEase = Math.pow(t, 1.24);
            const yawEase = smoothstep(0.18, 0.48, t);
            const rollEase = smoothstep(0.14, 0.58, t);
            const settleTail = clamp(t * 0.14, 0, 0.06);
            y = -dropEase * worldStrideY * 1.24;
            x = -Math.sin(Math.min(1, t / 0.65) * Math.PI) * 2.1;
            z = Math.sin(Math.min(1, t / 0.68) * Math.PI) * 1.6;
            rx = -0.15 + yawEase * 0.44;
            ry = 0.38 + yawEase * 1.82 + settleTail * 0.4;
            rz = 0.11 + rollEase * 1.42 + settleTail * 0.5;
          }

          slot.posX = x;
          slot.posY = y + (isActive ? idleFloat : 0);
          slot.posZ = z;
          slot.rotX = rx + this.smoothPy * 0.065 * pScale;
          slot.rotY = ry + this.smoothPx * 0.11 * pScale;
          slot.rotZ = rz;
          slot.scale = 1 + (isActive ? this.hoverPeekBlend * 0.042 : 0);
          slot.book.root.visible = visible;
          slot.book.setCastShadow(absD < 0.56);
        } else {
          slot.book.root.visible = false;
          slot.book.setCastShadow(false);
        }
      } else if (isCatalogueMorph) {
        activeUserInfluence = 0;
        // Seamless 3-phase morph from last Featured book into exact Full Catalogue rail coordinates:
        //  Phase 1 (u: 0.00 -> 0.28): active book straightens & rotates 90 deg spine-out onto shelf Z
        //  Phase 2 (u: 0.16 -> 0.72): flanking spines rise from below in a center-first V-stagger
        //  Phase 3 (u: 0.66 -> 1.00): flanking spines part to exact rail centers & active book pivots face-on!
        const u = morphU;
        const turnSpine = smoothstep(0.0, 0.28, u);
        const part = smoothstep(0.66, 1.0, u);
        const tightX = this.shelfTightCenters[slot.index] ?? 0;
        const openX = this.shelfLayoutCenters[slot.index] ?? 0;

        if (isActive) {
          const ry = 0.38 * (1 - turnSpine) + Math.PI * 0.5 * turnSpine * (1 - part);
          slot.posX = tightX * turnSpine * (1 - part) + openX * part;
          slot.posY = shelfRailBaseY * smoothstep(0.08, 0.85, u);
          slot.posZ = -5.6 * turnSpine * (1 - part) + 1.3 * part;
          slot.rotX = -0.15 * (1 - turnSpine);
          slot.rotY = ry;
          slot.rotZ = 0.11 * (1 - turnSpine);
          slot.scale = 1;
          slot.book.root.visible = true;
          slot.book.setCastShadow(true);
        } else {
          const rank = Math.abs(offset);
          const staggerRank = Math.min(rank - 1, 6);
          const riseStart = 0.14 + staggerRank * 0.055;
          const riseEnd = 0.56 + staggerRank * 0.055;
          const rise = smoothstep(riseStart, riseEnd, u);

          slot.posX = tightX + (openX - tightX) * part;
          slot.posY = shelfRailBaseY - (1 - rise) * worldStrideY * 1.15;
          slot.posZ = -5.6;
          slot.rotX = 0;
          slot.rotY = Math.PI * 0.5;
          slot.rotZ = 0;
          slot.scale = 1;
          slot.book.root.visible = rise > 0.005 && Math.abs(slot.posX) < viewHalfW + 14;
          slot.book.setCastShadow(slot.book.root.visible && rise > 0.2);
        }
      } else if (inCatalogueRow && open < 0.01) {
        // Settled Full Catalogue bookshelf: continuous rail X, uniform spine Z = -5.6, active Z = +1.3,
        // zero hover tilt/scale/peek on active cover, vertical +Y lift on hovered neighbor spines!
        activeUserInfluence = 0;
        const act = this.shelfLayoutActs[slot.index] ?? 0;
        const targetX = this.shelfLayoutCenters[slot.index] ?? 0;
        const targetY = shelfRailBaseY + slot.hoverLift;
        const targetZ = -5.6 + (1.3 - -5.6) * act + Math.sin(act * Math.PI) * 1.4;
        const targetRy = Math.PI * 0.5 * (1 - act);
        const speed = this.reducedMotion ? 45 : 18.0;

        slot.posX = damp(slot.posX, targetX, speed, dt);
        slot.posY = damp(slot.posY, targetY, speed, dt);
        slot.posZ = damp(slot.posZ, targetZ, speed, dt);
        slot.rotX = damp(slot.rotX, 0, speed, dt);
        slot.rotY = damp(slot.rotY, targetRy, speed, dt);
        slot.rotZ = damp(slot.rotZ, 0, speed, dt);
        slot.scale = damp(slot.scale, 1, speed, dt);
        slot.book.root.visible = Math.abs(slot.posX) < viewHalfW + 16;
        slot.book.setCastShadow(slot.book.root.visible);
      } else {
        // Open Book spread (from Featured, Full Catalogue, or Details) or Split Details
        const tgt = this.computeCatalogueSlot(slot.index, offset);
        const speed = this.reducedMotion ? 40 : 10.5;
        slot.posX = damp(slot.posX, tgt.x, speed, dt);
        slot.posY = damp(slot.posY, tgt.y + (isActive ? idleFloat : 0), speed, dt);
        slot.posZ = damp(slot.posZ, tgt.z, speed, dt);
        slot.rotX = damp(slot.rotX, tgt.rx, speed, dt);
        slot.rotY = damp(slot.rotY, tgt.ry, speed, dt);
        slot.rotZ = damp(slot.rotZ, tgt.rz, speed, dt);
        slot.scale = damp(slot.scale, tgt.scale, speed, dt);
        slot.book.root.visible = tgt.visible || (this.catalogueBlend > 0.04 && Math.abs(slot.posX) < viewHalfW + 16);
        slot.book.setCastShadow(slot.book.root.visible);
      }

      slot.book.root.position.set(slot.posX, slot.posY, slot.posZ);
      this.tmpBaseEuler.set(slot.rotX, slot.rotY, slot.rotZ, "ZYX");
      this.tmpBaseQuat.setFromEuler(this.tmpBaseEuler);
      if (isActive && activeUserInfluence > 0.0005) {
        if (activeUserInfluence >= 0.9995) {
          slot.book.root.quaternion.copy(this.userQuat).multiply(this.tmpBaseQuat);
        } else {
          this.tmpBlendedUserQuat.slerpQuaternions(
            this.identityQuat,
            this.userQuat,
            activeUserInfluence
          );
          slot.book.root.quaternion.copy(this.tmpBlendedUserQuat).multiply(this.tmpBaseQuat);
        }
      } else {
        slot.book.root.quaternion.copy(this.tmpBaseQuat);
      }
      slot.book.root.scale.setScalar(slot.scale);

      if (isActive) {
        slot.book.setOpenProgress(this.currentOpen);
        if (
          this.targetOpen >= 0.5 &&
          this.currentOpen >= 0.94 &&
          this.pointerInside &&
          this.highlighter === "none" &&
          !this.pageDrag?.started &&
          !this.magnifierEnabled &&
          !this.hoverLockedAfterTurn &&
          !slot.book.isPageTurnActive()
        ) {
          const openCoords = this.computeOpenBookPointerCoords(
            this.pointerClientX,
            this.pointerClientY
          );
          slot.book.setHoverPage(openCoords.dir, openCoords.grabU, openCoords.grabV);
        } else {
          slot.book.setHoverPage(0, 0.5, 0.5);
        }
        slot.book.advancePageTurn(dt);
        // Only Featured/Details floating books peek their front cover on hover;
        // Full Catalogue shelf covers remain 100% still and closed (matching stripe.press)!
        const allowCoverHoverPeek =
          hoveringActiveNow && !inCatalogueRow && liveSpinSpeed < 0.8;
        slot.book.stepFlexPhysics(
          dt,
          this.dragActive || inCatalogueRow ? 0 : liveSpinSpeed,
          0,
          !inCatalogueRow && this.dragActive && this.dragMoved && this.targetOpen < 0.5,
          allowCoverHoverPeek
        );

        // Keep centered hover pills aligned over the active book even when edge-clamped at Book 0 or 14
        if (this.targetOpen < 0.5 && this.pRect.width > 1) {
          this.tmpProjVec
            .set(slot.posX + this.shelfRig.position.x, slot.posY + this.shelfRig.position.y, slot.posZ + 1.7)
            .project(this.camera);
          const screenX = this.cRect.left + (this.tmpProjVec.x * 0.5 + 0.5) * this.cRect.width;
          const pct = clamp(((screenX - this.pRect.left) / this.pRect.width) * 100, 12, 88);
          if (Math.abs(pct - this.lastActiveCenterPct) > 0.15) {
            this.lastActiveCenterPct = pct;
            this.callbacks.onActiveBookCenterChange?.(pct);
          }
        }
      } else {
        if (slot.book.getOpenProgress() > 0) {
          slot.book.setOpenProgress(0);
        }
        slot.book.stepFlexPhysics(dt, 0, 0, false, false);
      }

      if (slot.book.root.visible) {
        this.tmpLightInput.viewMatrix = viewMatrix;
        this.tmpLightInput.theme = this.theme;
        this.tmpLightInput.bookClothHex = slot.book.volume.theme.cloth;
        this.tmpLightInput.pointerX = this.smoothPx;
        this.tmpLightInput.pointerY = this.smoothPy;
        this.tmpLightInput.mouseLightStrength = this.mouseLightStrength;
        slot.book.updateLighting(this.tmpLightInput);
      }
    }

    // Run throttled hover raycast once per rAF after scene transforms settle
    if (this.hoverDirty) {
      this.updateHoverState();
    }

    // Always keep unified PCF shadows live (zero pop between idle, hover peel, hold, and drag!)
    this.keyLight.castShadow = true;

    // Render loupe BEFORE main pass with shadowMap.needsUpdate = false so shadow map never renders twice
    this.renderLoupe();
    this.renderMarker();
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
  };

  private computeCatalogueSlot(index: number, offset: number): typeof this.tmpSlotTarget {
    const out = this.tmpSlotTarget;
    const isActive = index === this.activeIndex;
    // Keep the standing 3D catalogue shelf spines visible right behind the opened book
    // when opening directly from Full Catalogue mode (without Details drawer)!
    const inCatalogueRow = this.shelfMode === "catalogue" && !this.detailOpen;

    if (isActive) {
      const cat = this.catalogueBlend;
      const open = this.currentOpen;
      const pScale = this.reducedMotion ? 0 : 1 - open * 0.78;

      const closedRotY = 0.38 * (1 - cat);
      const closedRotX = -0.15 * (1 - cat);
      const closedRotZ = 0.11 * (1 - cat);

      const baseRotY = closedRotY * (1 - open);
      // Sculptural reading pitch (-0.39 rad) displays the deep curved bottom signatures, wide
      // patterned pastedown border, hollow spine trough, and braided tailband cleanly above toolbar!
      const baseRotX = closedRotX * (1 - open) - 0.39 * open;
      const baseRotZ = closedRotZ * (1 - open);

      const openParallax = this.reducedMotion ? 0 : open * (this.pageDrag?.started ? 0.45 : 1);
      const viewportAspect = Math.max(0.5, this.cRect.width / Math.max(1, this.cRect.height));
      const canvasHalfWorldW = this.camera.position.z * this.tanHalfFov * viewportAspect;
      const openHalfW = 16.45;
      const minLeftShiftX = -canvasHalfWorldW + openHalfW + 0.55 - this.shelfRig.position.x;
      const baseDetailShift = 0.75;
      const detailOpenShiftX = this.detailOpen
        ? Math.max(baseDetailShift, minLeftShiftX) * open
        : 0;
      const rawOpenPanX = detailOpenShiftX - this.smoothPx * 1.15 * openParallax;
      const openPanX =
        this.detailOpen && open > 0.25 ? Math.max(minLeftShiftX * open, rawOpenPanX) : rawOpenPanX;
      // Responsive pointer pitch (+10° up / -12° down feel) & horizontal follow exposing splayed fore-edges
      const openTiltY = -this.smoothPx * 0.145 * openParallax;
      const openTiltX = this.smoothPy * 0.145 * openParallax;

      out.x = openPanX;
      out.y = open * 1.65 + (inCatalogueRow ? 1.05 * (1 - open) : 0);
      out.z =
        cat * 1.3 * (1 - open) +
        (inCatalogueRow ? 4.8 : 0) * open +
        Math.abs(this.smoothPx) * 0.65 * openParallax;
      out.rx = baseRotX + this.smoothPy * 0.065 * pScale + openTiltX;
      out.ry = baseRotY + this.smoothPx * 0.11 * pScale + openTiltY;
      out.rz = baseRotZ;
      out.scale = 1 + (inCatalogueRow ? 0 : this.hoverPeekBlend * 0.042 * (1 - open));
      out.visible = true;
      return out;
    }

    if (inCatalogueRow) {
      const open = this.currentOpen;
      const railX = this.shelfLayoutCenters[index] ?? offset * 4;
      out.x = railX;
      out.y = 1.05 * (1 - open) + 0.35 * open;
      // Standing shelf books sit on uniform Z = -5.6 closed, receding cleanly to -14.2 when opened!
      out.z = -5.6 * (1 - open) + -14.2 * open;
      out.rx = 0;
      out.ry = Math.PI * 0.5;
      out.rz = 0;
      out.scale = 1;
      out.visible = Math.abs(railX) < 58;
      return out;
    }

    const sign = offset === 0 ? 1 : Math.sign(offset);
    const rank = Math.max(1, Math.abs(offset));
    out.x = sign * (30 + rank * 8);
    out.y = this.shelfMode === "featured" ? -4 : 0;
    out.z = -6;
    out.rx = 0;
    out.ry = Math.PI * 0.5;
    out.rz = 0;
    out.scale = 0.9;
    out.visible = false;
    return out;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (this.shelfWheelSettleTimer) {
      window.clearTimeout(this.shelfWheelSettleTimer);
      this.shelfWheelSettleTimer = 0;
    }
    window.removeEventListener("scroll", this.onWindowScroll);
    this.resizeObserver.disconnect();
    this.slots.forEach((s) => s.book.dispose());
    this.slots = [];
    this.studioEnvTarget.dispose();
    this.shadowPlane.geometry.dispose();
    this.shadowMat.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.loupeEl.remove();
    this.markerEl.remove();
  }
}
