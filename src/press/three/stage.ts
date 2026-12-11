import * as THREE from "three";
import type { VolumeDefinition } from "../content/volumes";
import { ArticulatedBook } from "./book-mesh";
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
const CAMERA_FOV_OPEN = 36;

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
  // Lower desk bounce strip lifting bottom curved signatures & spine trough
  addPanel(new THREE.PlaneGeometry(18, 8), 0.58, 0.54, 0.48, [0, -9.5, 6.5], { rotX: -Math.PI * 0.42 });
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
  private theme: PressThemeMode = "morning";
  private targetOpen = 0;
  private openAnimLinear = 0;
  private currentOpen = 0;
  private detailOpen = false;
  private highlighter: HighlighterColor = "none";

  // Pointer parallax, picking & 360 orbital drag
  private pointerInside = false;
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
    grabV: number;
    started: boolean;
    progress: number;
    vel: number;
    lastTime: number;
  } | null = null;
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

  // Optical Magnifier Loupe
  private magnifierEnabled = false;
  private readonly loupeEl: HTMLDivElement;
  private readonly loupeCanvas: HTMLCanvasElement;
  private readonly loupeCtx: CanvasRenderingContext2D;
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

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_CLOSED, 1, 6, 260);
    this.camera.position.set(0, 0.4, 82);

    this.hemiLight = new THREE.HemisphereLight(0xfffaf2, 0x6b6358, 0.62);
    this.keyLight = new THREE.DirectionalLight(0xfff6e9, 1.2);
    this.keyLight.position.set(-14, 18, 56);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 12;
    this.keyLight.shadow.camera.far = 110;
    this.keyLight.shadow.camera.left = -26;
    this.keyLight.shadow.camera.right = 26;
    this.keyLight.shadow.camera.top = 18;
    this.keyLight.shadow.camera.bottom = -18;
    this.keyLight.shadow.bias = -0.00025;
    this.keyLight.shadow.normalBias = 0.04;
    this.keyLight.shadow.radius = 3.2;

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

    this.scene.add(this.hemiLight, this.keyLight, this.fillLight, this.cursorPointLight);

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
        lastOffset: offset
      };
    });
    this.activeIndex = clamp(initialIndex, 0, Math.max(0, volumes.length - 1));
    this.targetScrollP = clamp(initialScrollP, 0, FEATURED_VOLUME_COUNT);
    this.smoothScrollP = this.targetScrollP;
    this.prevScrollP = this.targetScrollP;
    this.renderer.shadowMap.needsUpdate = true;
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

  private updateHoverState(): void {
    this.hoverDirty = false;
    const hit =
      this.pointerInside && !this.dragActive && this.targetOpen < 0.5
        ? this.pickBookAtPointer()
        : -1;
    this.hoveredIndex = hit;

    if (this.targetOpen >= 0.5) {
      if (this.pageDrag?.started) {
        this.setCursor("grabbing");
      } else {
        const activeBook = this.slots[this.activeIndex]?.book;
        const canTurnRight =
          activeBook != null && activeBook.getActiveSpreadIndex() < activeBook.getSpreadCount() - 1;
        const canTurnLeft = activeBook != null && activeBook.getActiveSpreadIndex() > 0;
        const overTurnable =
          (this.pointerPlateNx >= 0.5 && canTurnRight) || (this.pointerPlateNx < 0.5 && canTurnLeft);
        this.setCursor(overTurnable ? "grab" : "default");
      }
    } else if (this.shelfMode === "catalogue" && hit >= 0 && hit !== this.activeIndex) {
      this.setCursor("pointer");
    } else {
      this.setCursor(this.dragActive ? "grabbing" : "grab");
    }

    // Show cover action pills only when settled cleanly at a book stop (never mid-scroll!)
    const midScroll =
      !this.detailOpen &&
      (Math.abs(this.smoothScrollP - Math.round(this.smoothScrollP)) > 0.06 ||
        Math.abs(this.targetScrollP - this.smoothScrollP) > 0.05);

    const hoveringActive =
      !midScroll &&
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
      !this.pageDrag?.started &&
      !this.magnifierEnabled &&
      Math.abs(this.pointerPlateNx - 0.5) < 0.095 &&
      this.pointerPlateNy > 0.38 &&
      this.pointerPlateNy < 0.62;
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
      el.setPointerCapture(e.pointerId);

      if (this.targetOpen >= 0.5 && !this.magnifierEnabled) {
        const activeBook = this.slots[this.activeIndex]?.book;
        if (activeBook && !activeBook.isPageTurnActive()) {
          const dir: 1 | -1 = this.pointerPlateNx >= 0.5 ? 1 : -1;
          const nextIdx = activeBook.getActiveSpreadIndex() + dir;
          if (nextIdx >= 0 && nextIdx < activeBook.getSpreadCount()) {
            const grabV = clamp((this.pointerPlateNy - 0.1) / 0.8, 0.08, 0.92);
            this.pageDrag = {
              dir,
              startX: e.clientX,
              grabV,
              started: false,
              progress: dir === 1 ? 0 : 1,
              vel: 0,
              lastTime: performance.now()
            };
          }
        }
      } else if (this.targetOpen < 0.5 && this.dragDownBookIndex === this.activeIndex) {
        this.callbacks.onDragStateChange?.(true);
      }
    });

    el.addEventListener("pointermove", (e) => {
      this.pointerInside = true;
      this.updatePointerNorm(e);

      if (!this.dragActive) {
        this.hoverDirty = true;
        return;
      }

      const totalDist = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
      if (totalDist > 6) this.dragMoved = true;

      if (this.targetOpen >= 0.5 && this.pageDrag) {
        const activeBook = this.slots[this.activeIndex]?.book;
        const grabV = clamp((this.pointerPlateNy - 0.1) / 0.8, 0.08, 0.92);
        this.pageDrag.grabV = grabV;
        const horizDelta = this.pageDrag.startX - e.clientX; // positive when dragging left
        const intendedPull = this.pageDrag.dir === 1 ? horizDelta : -horizDelta;

        if (!this.pageDrag.started && Math.abs(horizDelta) > 6 && intendedPull > 2 && activeBook) {
          if (activeBook.beginDragPageTurn(this.pageDrag.dir, grabV)) {
            this.pageDrag.started = true;
            this.dragMoved = true;
            this.setCursor("grabbing");
            this.callbacks.onPageTurnDragChange?.(true);
          }
        }

        if (this.pageDrag.started && activeBook) {
          const bookSpanPx = Math.max(180, this.pRect.width * 0.74);
          const nextP =
            this.pageDrag.dir === 1
              ? clamp(horizDelta / bookSpanPx, 0.008, 0.992)
              : clamp(1 + horizDelta / bookSpanPx, 0.008, 0.992);
          const now = performance.now();
          const dtSec = Math.max(0.008, (now - this.pageDrag.lastTime) / 1000);
          const instVel = (nextP - this.pageDrag.progress) / dtSec;
          this.pageDrag.vel = this.pageDrag.vel * 0.55 + instVel * 0.45;
          this.pageDrag.progress = nextP;
          this.pageDrag.lastTime = now;
          activeBook.updateDragPageTurn(nextP, grabV);
        }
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
      this.pageDrag = null;
      this.dragActive = false;
      this.dragDownBookIndex = -1;
      if (performance.now() - this.dragLastMoveTime > 75 || isCancel) {
        this.angVelX = 0;
        this.angVelY = 0;
      }
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
      this.callbacks.onDragStateChange?.(false);

      if (activePageDrag?.started) {
        const activeBook = this.slots[this.activeIndex]?.book;
        if (activeBook) {
          const commit =
            !isCancel &&
            (activePageDrag.dir === 1
              ? activePageDrag.progress > 0.4 || activePageDrag.vel > 0.72
              : activePageDrag.progress < 0.6 || activePageDrag.vel < -0.72);
          activeBook.releaseDragPageTurn(
            commit,
            (finalIndex) => {
              this.callbacks.onPageTurnDragChange?.(false);
              if (commit) {
                this.callbacks.onSpreadCommitted?.(finalIndex);
                activeBook.prewarmSpreads(this.renderer, finalIndex);
              }
            },
            activePageDrag.vel
          );
        } else {
          this.callbacks.onPageTurnDragChange?.(false);
        }
      } else if (!isCancel && !this.dragMoved) {
        if (this.targetOpen >= 0.5) {
          const grabV = clamp((this.pointerPlateNy - 0.1) / 0.8, 0.12, 0.88);
          this.callbacks.onOpenPageClick?.(this.pointerPlateNx < 0.5 ? "left" : "right", grabV);
        } else if (
          this.shelfMode === "catalogue" &&
          !this.detailOpen &&
          clickedIndex >= 0 &&
          clickedIndex !== this.activeIndex
        ) {
          const off = cyclicOffset(clickedIndex, this.activeIndex, this.slots.length);
          this.callbacks.onSelectVolume?.(clickedIndex, off >= 0 ? 1 : -1);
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
    if (mode === "catalogue") {
      const count = this.slots.length;
      for (const slot of this.slots) {
        const off = cyclicOffset(slot.index, this.activeIndex, count);
        slot.lastOffset = off;
        if (off !== 0) {
          const sign = Math.sign(off);
          slot.posX = sign * (22 + Math.abs(off) * 6);
          slot.posY = -2;
          slot.posZ = -4;
          slot.rotX = 0;
          slot.rotY = Math.PI * 0.5;
          slot.rotZ = 0;
        }
      }
    }
  }

  setTheme(mode: PressThemeMode): void {
    this.theme = mode;
    if (mode === "morning") {
      this.hemiLight.color.setHex(0xfffaf2);
      this.keyLight.color.setHex(0xfff6e9);
      this.fillLight.color.setHex(0xdbe5f4);
      this.renderer.toneMappingExposure = 0.98;
    } else if (mode === "noon") {
      this.hemiLight.color.setHex(0xffe9c8);
      this.keyLight.color.setHex(0xffe3b3);
      this.fillLight.color.setHex(0xa499c2);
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
    if (this.targetOpen >= 0.5 && !activeSlot.book.isPageTurnActive()) {
      activeSlot.book.applySpreadTextures(spreadIndex);
      activeSlot.book.prewarmSpreads(this.renderer, spreadIndex);
    }

    if (clamped === this.activeIndex) return;
    this.activeIndex = clamped;

    this.resetUserOrientation();

    if (this.shelfMode === "catalogue") {
      for (const slot of this.slots) {
        const nextOff = cyclicOffset(slot.index, this.activeIndex, count);
        if (Math.abs(nextOff - slot.lastOffset) > 4) {
          const sign = Math.sign(nextOff);
          slot.posX = sign * 44;
          slot.posZ = -2.4;
          slot.rotY = Math.PI * 0.5;
        }
        slot.lastOffset = nextOff;
      }
    }

    activeSlot.book.setOpenProgress(this.currentOpen);
  }

  setBookOpen(open: boolean, spreadIndex?: number, instant = false): void {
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
      if (!activeSlot.book.isPageTurnActive()) {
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

    const closedFitH = 23.68 / (2 * tanHalfFov * heightRatio * (this.detailOpen ? 0.74 : 0.82));
    const closedFitW = 19.8 / (2 * tanHalfFov * heightRatio * plateAspect * 0.82);
    const featuredZ = Math.max(closedFitH, closedFitW);

    const catFitH = 23.68 / (2 * tanHalfFov * heightRatio * 0.76);
    const catFitW = 34.0 / (2 * tanHalfFov * heightRatio * plateAspect * 0.92);
    const catalogueZ = Math.max(catFitH, catFitW);

    const viewportAspect = Math.max(0.5, cRect.width / Math.max(1, cRect.height));
    const openFitH = 23.68 / (2 * tanHalfFov * heightRatio * 0.85);
    const openFitViewportW = 35.6 / (2 * tanHalfFov * viewportAspect * 0.94);
    const openZ = Math.max(openFitH, openFitViewportW);

    const shelfZ = featuredZ + (catalogueZ - featuredZ) * this.catalogueBlend;
    const targetCamZ = shelfZ + (openZ - shelfZ) * open;
    this.camera.position.z = damp(this.camera.position.z, targetCamZ, 8, dt);

    // PMREM-harmonized studio lighting rig (Morning / Noon / Night):
    // Softbox IBL supplies natural indirect bounce + grazing buckram sheen while
    // upper-right directional key sculpts the gull-wing arches and turning-leaf shadows.
    const envBase = this.theme === "morning" ? 0.78 : this.theme === "noon" ? 0.68 : 0.5;
    const envOpen = this.theme === "morning" ? 0.85 : this.theme === "noon" ? 0.74 : 0.58;
    this.scene.environmentIntensity = envBase + (envOpen - envBase) * open;
    this.scene.environmentRotation.set(0, open * 0.22, 0);

    const baseHemi = this.theme === "morning" ? 0.62 : this.theme === "noon" ? 0.54 : 0.42;
    const openHemi = this.theme === "morning" ? 0.48 : this.theme === "noon" ? 0.44 : 0.36;
    this.hemiLight.intensity = baseHemi + (openHemi - baseHemi) * open;

    const closedGround =
      this.theme === "morning" ? 0x6b6358 : this.theme === "noon" ? 0x3a3146 : 0x181a24;
    const openGround =
      this.theme === "morning" ? 0xa39a8c : this.theme === "noon" ? 0x8c775c : 0x4c5366;
    this.hemiLight.groundColor.setHex(closedGround);
    if (open > 0.001) {
      this.tmpColor.setHex(openGround);
      this.hemiLight.groundColor.lerp(this.tmpColor, open);
    }

    const baseKey = this.theme === "morning" ? 1.2 : this.theme === "noon" ? 1.28 : 1.18;
    const openKey = this.theme === "morning" ? 1.62 : this.theme === "noon" ? 1.7 : 1.48;
    this.keyLight.intensity = baseKey + (openKey - baseKey) * open;

    const baseFill = this.theme === "morning" ? 0.42 : this.theme === "noon" ? 0.38 : 0.34;
    const openFill = this.theme === "morning" ? 0.26 : this.theme === "noon" ? 0.24 : 0.2;
    this.fillLight.intensity = baseFill + (openFill - baseFill) * open;

    this.keyLight.position.set(
      -14 + 40 * open,
      18 + 12 * open,
      56 - 14 * open
    );
    this.fillLight.position.set(
      24 - 48 * open,
      -8 + 16 * open,
      36 + 4 * open
    );

    // Tighten shadow frustum dynamically for open-book turning-leaf vs wide 15-book catalogue shelf
    const wantShadowMode = open >= 0.5 ? 2 : this.catalogueBlend > 0.35 ? 1 : 0;
    if (wantShadowMode !== this.shadowFrustumMode) {
      this.shadowFrustumMode = wantShadowMode;
      const sc = this.keyLight.shadow.camera;
      if (wantShadowMode === 2) {
        sc.left = -19;
        sc.right = 19;
        sc.top = 15;
        sc.bottom = -15;
        sc.far = 95;
      } else if (wantShadowMode === 1) {
        sc.left = -42;
        sc.right = 42;
        sc.top = 18;
        sc.bottom = -18;
        sc.far = 115;
      } else {
        sc.left = -26;
        sc.right = 26;
        sc.top = 18;
        sc.bottom = -18;
        sc.far = 110;
      }
      sc.updateProjectionMatrix();
    }

    // Align shelfRig center to plateEl center inside the full-viewport canvas
    const worldPerPx = (2 * this.camera.position.z * tanHalfFov) / Math.max(1, cRect.height);
    const dxPx = pRect.left + plateW * 0.5 - (cRect.left + cRect.width * 0.5);
    const dyPx = pRect.top + plateH * 0.5 - (cRect.top + cRect.height * 0.5);
    this.shelfRig.position.x = dxPx * worldPerPx;
    this.shelfRig.position.y = -dyPx * worldPerPx;

    // Exact 1:1 vertical world stride matching the stacked painting cards (plateH + 18px gap)
    const worldStrideY = (plateH + 18) * worldPerPx;
    this.shadowPlane.visible = open < 0.85;
    this.shadowPlane.position.z =
      (-6.2 - this.catalogueBlend * 3.4) * (1 - open) + -5.5 * open;
    const baseShadowOpacity = this.theme === "morning" ? 0.28 : this.theme === "noon" ? 0.34 : 0.38;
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
    const openLampCandela =
      (this.theme === "noon" ? 30 : this.theme === "night" ? 28 : 26) *
      (0.55 + 0.45 * this.mouseLightStrength);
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

    const liveSpinSpeed = Math.hypot(this.angVelX, this.angVelY);

    for (const slot of this.slots) {
      const offset = cyclicOffset(slot.index, this.activeIndex, count);
      const isActive = slot.index === this.activeIndex;
      let activeUserInfluence = isActive ? 1 : 0;

      if (isFeaturedScroll) {
        if (slot.index < FEATURED_VOLUME_COUNT) {
          // Continuous scroll-linked 3D choreography across Featured books 0 <-> 1 <-> 2 (ZYX Euler):
          // - Resting pose: rx = -0.15 (bottom page block subtly visible), ry = +0.38 (spine + front cover),
          //   rz = +0.11 (+6 deg CCW cant).
          // - Outgoing (d < 0): calm ease-in across 0..15%, then accelerates upward-right past the header
          //   pitching backward (-X) and rolling CCW (+Z ~41 deg) to reveal the bottom page block.
          // - Incoming (d > 0): rises from below nearly horizontal & spine-leading (~+87 deg CCW roll,
          //   ~+124 deg Y yaw showing spine + back cover + bottom edge), then rolls upright & unfolds
          //   into the front-cover resting pose across 55%..95%.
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
        // Exact 3-phase morph from last Featured book into [ FULL CATALOGUE ]:
        //  Phase 1 (u: 0.00 -> 0.28): center book straightens & rotates 90 deg spine-out
        //  Phase 2 (u: 0.20 -> 0.72): ALL flanking books rise cleanly from BELOW in a center-first arched V-stagger
        //  Phase 3 (u: 0.68 -> 1.00): flanking spines part horizontally & center book rotates 90 deg face-forward!
        const u = morphU;
        const turnSpine = smoothstep(0.0, 0.28, u);
        const part = smoothstep(0.68, 1.0, u);
        const spinePitch = 3.95;

        if (isActive) {
          const ry =
            0.38 * (1 - turnSpine) +
            Math.PI * 0.5 * turnSpine * (1 - part);
          slot.posX = 0;
          slot.posY = 0;
          slot.posZ = part * 2.4;
          slot.rotX = -0.15 * (1 - turnSpine);
          slot.rotY = ry;
          slot.rotZ = 0.11 * (1 - turnSpine);
          slot.scale = 1;
          slot.book.root.visible = true;
          slot.book.setCastShadow(true);
        } else {
          const sign = Math.sign(offset);
          const rank = Math.abs(offset);
          const staggerRank = Math.min(rank - 1, 5);
          const riseStart = 0.14 + staggerRank * 0.065;
          const riseEnd = 0.56 + staggerRank * 0.065;
          const rise = smoothstep(riseStart, riseEnd, u);

          const tightX = sign * rank * spinePitch;
          const openX = sign * (10.95 + (rank - 1) * spinePitch);
          slot.posX = tightX + (openX - tightX) * part;
          slot.posY = -(1 - rise) * worldStrideY * 1.15;
          slot.posZ = (-0.6 - staggerRank * 0.18) * (1 - part) + (-1.25 - staggerRank * 0.2) * part;
          slot.rotX = 0;
          slot.rotY = Math.PI * 0.5;
          slot.rotZ = 0;
          slot.scale = 1;
          slot.book.root.visible = rise > 0.005 && rank <= 7;
          slot.book.setCastShadow(rise > 0.2 && rank <= 7);
        }
      } else {
        // Settled Full Catalogue bookshelf, Open Book spread, or Split Details
        const tgt = this.computeCatalogueSlot(slot.index, offset);
        const speed = this.reducedMotion ? 40 : 8.5;
        slot.posX = damp(slot.posX, tgt.x, speed, dt);
        slot.posY = damp(slot.posY, tgt.y + (isActive ? idleFloat : 0), speed, dt);
        slot.posZ = damp(slot.posZ, tgt.z, speed, dt);
        slot.rotX = damp(slot.rotX, tgt.rx, speed, dt);
        slot.rotY = damp(slot.rotY, tgt.ry, speed, dt);
        slot.rotZ = damp(slot.rotZ, tgt.rz, speed, dt);
        slot.scale = damp(slot.scale, tgt.scale, speed, dt);
        slot.book.root.visible = tgt.visible || (this.catalogueBlend > 0.04 && Math.abs(slot.posX) < 46);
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
        slot.book.setHoverCornerPeek(0, 0, 0.78);
        slot.book.advancePageTurn(dt);
        // Hovering opens only the front cover (~24 deg); fast thrown spins gently flex it wider!
        slot.book.stepFlexPhysics(
          dt,
          this.dragActive ? 0 : liveSpinSpeed,
          0,
          this.dragActive && this.dragMoved && this.targetOpen < 0.5,
          hoveringActiveNow && liveSpinSpeed < 0.8
        );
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

    // Gate shadow-map updates: skip completely when open & idle (zero shadow casters!)
    const activeBook = this.slots[this.activeIndex]?.book;
    const turningNow = activeBook?.isTurningOrPeeking() ?? false;
    const needShadows = open < 0.85 || turningNow;
    this.keyLight.castShadow = needShadows;

    // Render loupe BEFORE main pass with shadowMap.needsUpdate = false so shadow map never renders twice
    this.renderLoupe();
    this.renderer.shadowMap.needsUpdate = needShadows;
    this.renderer.render(this.scene, this.camera);
  };

  private computeCatalogueSlot(index: number, offset: number): typeof this.tmpSlotTarget {
    const out = this.tmpSlotTarget;
    const isActive = index === this.activeIndex;
    const inCatalogueRow =
      this.shelfMode === "catalogue" && !this.detailOpen && this.targetOpen < 0.5;

    if (isActive) {
      const cat = this.catalogueBlend;
      const open = this.currentOpen;
      const pScale = this.reducedMotion ? 0 : 1 - open * 0.75;

      const closedRotY = 0.38 * (1 - cat);
      const closedRotX = -0.15 * (1 - cat);
      const closedRotZ = 0.11 * (1 - cat);

      const baseRotY = closedRotY * (1 - open);
      // Negative X pitch tilts the bottom tail-edge toward the reader (right-hand rule:
      // -X rotates -Y toward +Z), revealing the thick 10-strata curved bottom signatures,
      // recessed cloth spine trough, hollow pocket, and braided tailband — just like stripe.press!
      const baseRotX = closedRotX * (1 - open) - 0.34 * open;
      const baseRotZ = closedRotZ * (1 - open);

      const openParallax = this.reducedMotion || this.pageDrag?.started ? 0 : open;
      const viewportAspect = Math.max(0.5, this.cRect.width / Math.max(1, this.cRect.height));
      const canvasHalfWorldW = this.camera.position.z * this.tanHalfFov * viewportAspect;
      const openHalfW = 16.45;
      const minLeftShiftX = -canvasHalfWorldW + openHalfW + 0.55 - this.shelfRig.position.x;
      const baseDetailShift = 0.75;
      const detailOpenShiftX = this.detailOpen
        ? Math.max(baseDetailShift, minLeftShiftX) * open
        : 0;
      const rawOpenPanX = detailOpenShiftX - this.smoothPx * 1.45 * openParallax;
      const openPanX =
        this.detailOpen && open > 0.25 ? Math.max(minLeftShiftX * open, rawOpenPanX) : rawOpenPanX;
      const openTiltY = -this.smoothPx * 0.14 * openParallax;
      const openTiltX = this.smoothPy * 0.065 * openParallax;

      out.x = openPanX;
      out.y = open * 1.2;
      out.z = cat * 2.4 * (1 - open) + Math.abs(this.smoothPx) * 0.9 * openParallax;
      out.rx = baseRotX + this.smoothPy * 0.065 * pScale + openTiltX;
      out.ry = baseRotY + this.smoothPx * 0.11 * pScale + openTiltY;
      out.rz = baseRotZ;
      out.scale = 1 + this.hoverPeekBlend * 0.042 * (1 - open);
      out.visible = true;
      return out;
    }

    if (inCatalogueRow) {
      const sign = Math.sign(offset);
      const rank = Math.abs(offset);
      const baseGap = 10.95;
      const spinePitch = 3.95;
      const hoverPull = this.hoveredIndex === index ? 0.85 : 0;

      out.x = sign * (baseGap + (rank - 1) * spinePitch);
      out.y = 0;
      out.z = -1.25 - Math.min(rank - 1, 5) * 0.2 + hoverPull;
      out.rx = 0;
      out.ry = Math.PI * 0.5;
      out.rz = 0;
      out.scale = 1;
      out.visible = rank <= 7;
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
  }
}
