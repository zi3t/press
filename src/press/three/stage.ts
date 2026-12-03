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

const CAMERA_FOV = 25;
const TAN_HALF_FOV = Math.tan((CAMERA_FOV * 0.5 * Math.PI) / 180);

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
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: PressStageCallbacks;
  private readonly raycaster = new THREE.Raycaster();
  private readonly rayNdc = new THREE.Vector2();

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly cursorPointLight: THREE.PointLight;
  private readonly mouseLightWorldPos = new THREE.Vector3(0, 0, 18);
  private mouseLightStrength = 0;
  private readonly shadowPlane: THREE.Mesh;
  private readonly shadowMat: THREE.ShadowMaterial;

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
  private userRotX = 0;
  private userRotY = 0;
  private velX = 0;
  private velY = 0;
  private prevVelY = 0;
  private dragInstantVelY = 0;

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
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = "press-three-canvas";
    this.canvasHost.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 2, 460);
    this.camera.position.set(0, 0.4, 82);

    this.hemiLight = new THREE.HemisphereLight(0xfffaf2, 0x5c554c, 1.05);
    this.keyLight = new THREE.DirectionalLight(0xfff6e9, 1.25);
    this.keyLight.position.set(-14, 18, 56);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 12;
    this.keyLight.shadow.camera.far = 140;
    this.keyLight.shadow.camera.left = -36;
    this.keyLight.shadow.camera.right = 36;
    this.keyLight.shadow.camera.top = 34;
    this.keyLight.shadow.camera.bottom = -34;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.06;
    this.keyLight.shadow.radius = 7.2;

    this.fillLight = new THREE.DirectionalLight(0xdce6f5, 0.55);
    this.fillLight.position.set(24, -8, 36);

    // Luminous warm cursor-tracked reading lamp (candela-scaled for centimetre world units!)
    this.cursorPointLight = new THREE.PointLight(0xfff2cf, 0, 56, 1.55);
    this.cursorPointLight.position.set(0, 0, 12);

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
    this.loupeEl.appendChild(this.loupeCanvas);
    this.plateEl.appendChild(this.loupeEl);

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
      const book = new ArticulatedBook({ volume });
      book.root.userData.volumeIndex = index;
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
        rotX: 0,
        rotY: 0.34,
        rotZ: 0.05,
        scale: 1,
        lastOffset: offset
      };
    });
    this.activeIndex = clamp(initialIndex, 0, Math.max(0, volumes.length - 1));
    this.targetScrollP = clamp(initialScrollP, 0, FEATURED_VOLUME_COUNT);
    this.smoothScrollP = this.targetScrollP;
    this.prevScrollP = this.targetScrollP;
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

  private pickBookAtPointer(): number {
    if (!this.pointerInside || this.slots.length === 0) return -1;
    this.rayNdc.set(this.pointerCanvasNx * 2 - 1, -(this.pointerCanvasNy * 2 - 1));
    this.raycaster.setFromCamera(this.rayNdc, this.camera);
    const roots = this.slots.filter((s) => s.book.root.visible).map((s) => s.book.root);
    const hits = this.raycaster.intersectObjects(roots, true);
    for (const hit of hits) {
      const idx = hit.object.userData.volumeIndex;
      if (typeof idx === "number") return idx;
    }
    return -1;
  }

  private updateHoverState(): void {
    const hit = this.pointerInside && !this.dragActive ? this.pickBookAtPointer() : -1;
    this.hoveredIndex = hit;

    if (this.targetOpen >= 0.5) {
      if (this.pageDrag?.started) {
        this.hitEl.style.cursor = "grabbing";
      } else {
        const activeBook = this.slots[this.activeIndex]?.book;
        const canTurnRight =
          activeBook != null && activeBook.getActiveSpreadIndex() < activeBook.getSpreadCount() - 1;
        const canTurnLeft = activeBook != null && activeBook.getActiveSpreadIndex() > 0;
        const overTurnable =
          (this.pointerPlateNx >= 0.5 && canTurnRight) || (this.pointerPlateNx < 0.5 && canTurnLeft);
        this.hitEl.style.cursor = overTurnable ? "grab" : "default";
      }
    } else if (this.shelfMode === "catalogue" && hit >= 0 && hit !== this.activeIndex) {
      this.hitEl.style.cursor = "pointer";
    } else {
      this.hitEl.style.cursor = this.dragActive ? "grabbing" : "grab";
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
      !this.magnifierEnabled;
    if (hoveringActive !== this.lastHoverActive) {
      this.lastHoverActive = hoveringActive;
      this.callbacks.onHoverActiveChange?.(hoveringActive);
    }

    const hoveringOpenCenter =
      this.pointerInside &&
      this.targetOpen >= 0.5 &&
      !this.pageDrag?.started &&
      !this.magnifierEnabled &&
      Math.abs(this.pointerPlateNx - 0.5) < 0.16 &&
      this.pointerPlateNy > 0.3 &&
      this.pointerPlateNy < 0.7;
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
      this.updateHoverState();
    });

    el.addEventListener("pointerleave", () => {
      this.pointerInside = false;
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
      this.velX = 0;
      this.velY = 0;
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
        this.updateHoverState();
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
            this.hitEl.style.cursor = "grabbing";
            this.callbacks.onPageTurnDragChange?.(true);
          }
        }

        if (this.pageDrag.started && activeBook) {
          const bookSpanPx = Math.max(180, this.plateEl.clientWidth * 0.74);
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
        const dx = e.clientX - this.dragLastX;
        const dy = e.clientY - this.dragLastY;
        const rate = 0.0075;
        this.userRotY += dx * rate;
        this.userRotX = clamp(this.userRotX + dy * rate, -1.05, 1.05);
        this.velY = dx * rate * 24;
        this.velX = dy * rate * 16;
        this.dragInstantVelY = dx * rate * 36;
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
          activeBook.releaseDragPageTurn(commit, (finalIndex) => {
            this.callbacks.onPageTurnDragChange?.(false);
            if (commit) {
              this.callbacks.onSpreadCommitted?.(finalIndex);
            }
          });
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
        this.userRotX = 0;
        this.userRotY = 0;
        this.velX = 0;
        this.velY = 0;
      }
    });
  }

  private updatePointerNorm(e: PointerEvent): void {
    const cRect = this.canvasHost.getBoundingClientRect();
    if (cRect.width > 0 && cRect.height > 0) {
      this.pointerCanvasNx = clamp((e.clientX - cRect.left) / cRect.width, 0, 1);
      this.pointerCanvasNy = clamp((e.clientY - cRect.top) / cRect.height, 0, 1);
    }
    const pRect = this.plateEl.getBoundingClientRect();
    if (pRect.width > 0 && pRect.height > 0) {
      this.pointerPlateNx = clamp((e.clientX - pRect.left) / pRect.width, 0, 1);
      this.pointerPlateNy = clamp((e.clientY - pRect.top) / pRect.height, 0, 1);
    }
  }

  private handleResize(): void {
    const rect = this.canvasHost.getBoundingClientRect();
    this.canvasW = Math.max(1, Math.round(rect.width));
    this.canvasH = Math.max(1, Math.round(rect.height));
    this.renderer.setSize(this.canvasW, this.canvasH, false);
    this.camera.aspect = this.canvasW / this.canvasH;
    this.camera.updateProjectionMatrix();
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

  setShelfMode(mode: PressShelfMode): void {
    if (this.shelfMode === mode) return;
    this.shelfMode = mode;
    this.userRotX = 0;
    this.userRotY = 0;
    this.velX = 0;
    this.velY = 0;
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
      this.hemiLight.groundColor.setHex(0x5c554c);
      this.hemiLight.intensity = 1.05;
      this.keyLight.color.setHex(0xfff6e9);
      this.keyLight.intensity = 1.25;
      this.fillLight.color.setHex(0xdce6f5);
      this.fillLight.intensity = 0.55;
      this.shadowMat.opacity = 0.28;
    } else if (mode === "noon") {
      this.hemiLight.color.setHex(0xffebd0);
      this.hemiLight.groundColor.setHex(0x342c40);
      this.hemiLight.intensity = 0.9;
      this.keyLight.color.setHex(0xffe7be);
      this.keyLight.intensity = 1.3;
      this.fillLight.color.setHex(0xa89bc4);
      this.fillLight.intensity = 0.48;
      this.shadowMat.opacity = 0.34;
    } else {
      this.hemiLight.color.setHex(0xdde6f5);
      this.hemiLight.groundColor.setHex(0x16171f);
      this.hemiLight.intensity = 0.8;
      this.keyLight.color.setHex(0xedf2ff);
      this.keyLight.intensity = 1.2;
      this.fillLight.color.setHex(0x6c7c96);
      this.fillLight.intensity = 0.45;
      this.shadowMat.opacity = 0.36;
    }
  }

  setActiveIndex(nextIndex: number, spreadIndex = 0): void {
    const count = this.slots.length;
    if (count === 0) return;
    const clamped = clamp(nextIndex, 0, count - 1);
    const activeSlot = this.slots[clamped];
    if (!activeSlot) return;

    activeSlot.book.setHighlighter(this.highlighter);
    if (!activeSlot.book.isPageTurnActive()) {
      activeSlot.book.applySpreadTextures(spreadIndex);
    }

    if (clamped === this.activeIndex) return;
    this.activeIndex = clamped;

    this.userRotX = 0;
    this.userRotY = 0;
    this.velX = 0;
    this.velY = 0;

    if (this.shelfMode === "catalogue") {
      for (const slot of this.slots) {
        const nextOff = cyclicOffset(slot.index, this.activeIndex, count);
        if (Math.abs(nextOff - slot.lastOffset) > 2) {
          const sign = Math.sign(nextOff);
          slot.posX = sign * 28;
          slot.posZ = -3.2;
          slot.rotY = Math.PI * 0.5;
        }
        slot.lastOffset = nextOff;
      }
    }

    activeSlot.book.setOpenProgress(this.currentOpen);
  }

  setBookOpen(open: boolean, spreadIndex?: number): void {
    this.targetOpen = open ? 1 : 0;
    const activeSlot = this.slots[this.activeIndex];
    if (open && typeof spreadIndex === "number" && activeSlot && !activeSlot.book.isPageTurnActive()) {
      activeSlot.book.applySpreadTextures(spreadIndex);
    }
    if (open) {
      this.velX = 0;
      this.velY = 0;
      if (this.lastHoverActive) {
        this.lastHoverActive = false;
        this.callbacks.onHoverActiveChange?.(false);
      }
    }
  }

  setDetailOpen(open: boolean): void {
    this.detailOpen = open;
  }

  turnToSpread(index: number, onComplete?: () => void, grabV = 0.78): boolean {
    const activeSlot = this.slots[this.activeIndex];
    if (!activeSlot) return false;
    if (this.currentOpen < 0.75) {
      activeSlot.book.applySpreadTextures(index);
      onComplete?.();
      return true;
    }
    this.callbacks.onPageTurnDragChange?.(true);
    const started = activeSlot.book.startPageTurn(
      index,
      () => {
        this.callbacks.onPageTurnDragChange?.(false);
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

    const pRect = this.plateEl.getBoundingClientRect();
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
    this.renderer.render(this.scene, this.camera);
    ctx.drawImage(this.renderer.domElement, 0, 0, cw, ch);
    this.camera.clearViewOffset();

    const sheen = ctx.createRadialGradient(cw * 0.34, ch * 0.28, 12, cw * 0.5, ch * 0.5, cw * 0.52);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.14)");
    sheen.addColorStop(0.7, "rgba(255, 255, 255, 0)");
    sheen.addColorStop(1, "rgba(0, 0, 0, 0.24)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, cw, ch);
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // 1. Smoothly follow continuous scroll progress & open/catalogue state
    const lambda = this.reducedMotion ? 40 : 9.0;
    this.prevScrollP = this.smoothScrollP;
    this.smoothScrollP = damp(this.smoothScrollP, this.targetScrollP, this.reducedMotion ? 40 : 10.5, dt);
    const scrollVel = (this.smoothScrollP - this.prevScrollP) / dt;

    this.currentOpen = damp(this.currentOpen, this.targetOpen, lambda, dt);
    if (Math.abs(this.currentOpen - this.targetOpen) < 0.0006) {
      this.currentOpen = this.targetOpen;
    }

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

    // 2. Orbital drag inertia
    if (this.targetOpen >= 0.5) {
      this.userRotX = damp(this.userRotX, 0, 9, dt);
      this.userRotY = damp(this.userRotY, 0, 9, dt);
    } else if (!this.dragActive) {
      this.userRotY += this.velY * dt;
      this.userRotX = clamp(this.userRotX + this.velX * dt, -1.05, 1.05);
      const friction = Math.exp(-5.5 * dt);
      this.velX *= friction;
      this.velY *= friction;
      if (Math.abs(this.velX) < 0.004) this.velX = 0;
      if (Math.abs(this.velY) < 0.004) this.velY = 0;
    }

    // 3. Smooth pointer coordinates
    const rawPx = this.pointerInside ? (this.pointerPlateNx - 0.5) * 2 : 0;
    const rawPy = this.pointerInside ? (this.pointerPlateNy - 0.5) * 2 : 0;
    this.smoothPx = damp(this.smoothPx, rawPx, 6, dt);
    this.smoothPy = damp(this.smoothPy, rawPy, 6, dt);

    // 4. Measure plate rect relative to full-viewport canvas so 3D books center
    //    precisely on the painting card(s) while staying completely UNCLIPPED!
    const cRect = this.canvasHost.getBoundingClientRect();
    const pRect = this.plateEl.getBoundingClientRect();
    const plateW = Math.max(1, pRect.width);
    const plateH = Math.max(1, pRect.height);
    const heightRatio = plateH / Math.max(1, cRect.height);
    const plateAspect = plateW / plateH;

    const closedFitH = 23.68 / (2 * TAN_HALF_FOV * heightRatio * (this.detailOpen ? 0.72 : 0.78));
    const closedFitW = 19.8 / (2 * TAN_HALF_FOV * heightRatio * plateAspect * 0.78);
    const featuredZ = Math.max(closedFitH, closedFitW);

    const catFitH = 23.68 / (2 * TAN_HALF_FOV * heightRatio * 0.76);
    const catFitW = 34.0 / (2 * TAN_HALF_FOV * heightRatio * plateAspect * 0.92);
    const catalogueZ = Math.max(catFitH, catFitW);

    // Size the open book by painting card HEIGHT (~84%) and full viewport width (NOT narrow
    // detail card width!) so its physical ratio stays monumental and overflows naturally past
    // the right edge of the painting card in split Detail view — just like stripe.press!
    const viewportAspect = Math.max(0.5, cRect.width / Math.max(1, cRect.height));
    const openFitH = 23.68 / (2 * TAN_HALF_FOV * heightRatio * 0.84);
    const openFitViewportW = 35.0 / (2 * TAN_HALF_FOV * viewportAspect * 0.92);
    const openZ = Math.max(openFitH, openFitViewportW);

    const shelfZ = featuredZ + (catalogueZ - featuredZ) * this.catalogueBlend;
    const targetCamZ = shelfZ + (openZ - shelfZ) * this.currentOpen;
    this.camera.position.z = damp(this.camera.position.z, targetCamZ, 8, dt);

    // Dynamically shift studio lighting contrast when opening the book:
    //  - Closed covers use our calibrated bright editorial rig
    //  - Open pages drop ambient fill so the curved gutter arch & warm cursor lamp bloom dramatically!
    const open = this.currentOpen;
    const baseHemi = this.theme === "morning" ? 1.05 : this.theme === "noon" ? 0.9 : 0.8;
    const openHemi = this.theme === "morning" ? 0.44 : this.theme === "noon" ? 0.36 : 0.28;
    this.hemiLight.intensity = baseHemi + (openHemi - baseHemi) * open;

    const baseKey = this.theme === "morning" ? 1.25 : this.theme === "noon" ? 1.3 : 1.2;
    const openKey = this.theme === "morning" ? 0.72 : this.theme === "noon" ? 0.68 : 0.62;
    this.keyLight.intensity = baseKey + (openKey - baseKey) * open;

    const baseFill = this.theme === "morning" ? 0.55 : this.theme === "noon" ? 0.48 : 0.45;
    this.fillLight.intensity = baseFill * (1 - open * 0.62);

    // Upper-left-front studio key light when open so turning leaves cast velvety shadows rightward
    this.keyLight.position.set(
      -14 - 10 * open,
      18 - 2 * open,
      56 - 12 * open
    );
    this.fillLight.position.set(
      24 + 4 * open,
      -8 + 4 * open,
      36 + 6 * open
    );

    // Align shelfRig center to plateEl center inside the full-viewport canvas
    const worldPerPx = (2 * this.camera.position.z * TAN_HALF_FOV) / Math.max(1, cRect.height);
    const dxPx = pRect.left + plateW * 0.5 - (cRect.left + cRect.width * 0.5);
    const dyPx = pRect.top + plateH * 0.5 - (cRect.top + cRect.height * 0.5);
    this.shelfRig.position.x = dxPx * worldPerPx;
    this.shelfRig.position.y = -dyPx * worldPerPx;

    // Exact 1:1 vertical world stride matching the stacked painting cards (plateH + 18px gap)
    const worldStrideY = (plateH + 18) * worldPerPx;
    this.shadowPlane.position.z =
      (-6.2 - this.catalogueBlend * 3.4) * (1 - open) + -0.35 * open;
    const baseShadowOpacity = this.theme === "morning" ? 0.28 : this.theme === "noon" ? 0.34 : 0.36;
    this.shadowMat.opacity = baseShadowOpacity * (1 - open * 0.82);

    // Candela-scaled warm reading lamp tracking cursor on open pages (and resting at upper-left
    // editorial spot when cursor leaves, so open spreads always have luminous sculptural depth!)
    const restingLampX = this.shelfRig.position.x - 4.2;
    const restingLampY = this.shelfRig.position.y + 4.4;
    const pointerWorldX =
      this.shelfRig.position.x + (this.pointerPlateNx - 0.5) * plateW * worldPerPx;
    const pointerWorldY =
      this.shelfRig.position.y - (this.pointerPlateNy - 0.5) * plateH * worldPerPx;

    const targetMouseX = this.pointerInside ? pointerWorldX : restingLampX;
    const targetMouseY = this.pointerInside ? pointerWorldY : restingLampY;
    this.mouseLightWorldPos.x = damp(this.mouseLightWorldPos.x, targetMouseX, 9.5, dt);
    this.mouseLightWorldPos.y = damp(this.mouseLightWorldPos.y, targetMouseY, 9.5, dt);
    this.mouseLightWorldPos.z = 15.5 - open * 5.0; // z = 10.5 cm when open for creamy falloff
    const targetMouseStrength = this.pointerInside ? 1 : 0;
    this.mouseLightStrength = damp(this.mouseLightStrength, targetMouseStrength, 7.5, dt);

    if (this.theme === "noon") {
      this.cursorPointLight.color.setHex(0xffdf9a);
    } else if (this.theme === "night") {
      this.cursorPointLight.color.setHex(0xffebc2);
    } else {
      this.cursorPointLight.color.setHex(0xfff4d6);
    }
    this.cursorPointLight.position.copy(this.mouseLightWorldPos);
    const openLampCandela =
      (this.theme === "noon" ? 86 : this.theme === "night" ? 72 : 76) *
      (0.76 + 0.24 * this.mouseLightStrength);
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

    for (const slot of this.slots) {
      const offset = cyclicOffset(slot.index, this.activeIndex, count);
      const isActive = slot.index === this.activeIndex;

      if (isFeaturedScroll) {
        if (slot.index < FEATURED_VOLUME_COUNT) {
          // Continuous scroll-linked vertical tumble across Featured books 0 <-> 1 <-> 2
          const d = slot.index - this.smoothScrollP;
          const absD = Math.abs(d);
          const visible = absD < 1.38;

          const pScale = this.reducedMotion ? 0 : Math.max(0, 1 - absD * 2.2);
          const userInfluence = isActive ? Math.max(0, 1 - absD * 3.0) : 0;

          let x = 0;
          let y = 0;
          let z = 0;
          let rx = -0.055;
          let ry = 0.34;
          let rz = 0.05;

          if (d < 0) {
            const t = Math.min(1.4, -d);
            const easeT = Math.pow(t, 1.05);
            y = easeT * worldStrideY * 1.04;
            x = easeT * 7.8;
            z = easeT * 3.2;
            rx = -0.055 - easeT * 0.52;
            ry = 0.34 + easeT * 0.28;
            rz = 0.05 + easeT * 0.62;
          } else if (d > 0) {
            const t = Math.min(1.4, d);
            const easeT = Math.pow(t, 1.05);
            y = -easeT * worldStrideY * 0.94;
            x = -easeT * 2.4;
            z = easeT * 1.8;
            rx = -0.055 + easeT * 0.82;
            ry = 0.34 + easeT * 0.46;
            rz = 0.05 - easeT * 1.08;
          }

          slot.posX = x;
          slot.posY = y + (isActive ? idleFloat : 0);
          slot.posZ = z;
          slot.rotX = rx + this.userRotX * userInfluence + this.smoothPy * 0.065 * pScale;
          slot.rotY =
            ry +
            this.userRotY * userInfluence +
            this.smoothPx * 0.11 * pScale -
            (isActive ? this.hoverPeekBlend * 0.42 : 0);
          slot.rotZ = rz;
          slot.scale = 1;
          slot.book.root.visible = visible;
        } else {
          slot.book.root.visible = false;
        }
      } else if (isCatalogueMorph) {
        // Exact 3-phase Stripe Press morph from last Featured book into [ FULL CATALOGUE ]:
        //  Phase 1 (u: 0.00 -> 0.28): center book straightens & rotates 90 deg spine-out
        //  Phase 2 (u: 0.20 -> 0.72): ALL flanking books rise cleanly from BELOW in a center-first arched V-stagger
        //  Phase 3 (u: 0.68 -> 1.00): flanking spines part horizontally & center book rotates 90 deg face-forward!
        const u = morphU;
        const turnSpine = smoothstep(0.0, 0.28, u);
        const part = smoothstep(0.68, 1.0, u);
        const spinePitch = 4.35;

        if (isActive) {
          const ry =
            0.34 * (1 - turnSpine) +
            Math.PI * 0.5 * turnSpine * (1 - part);
          slot.posX = 0;
          slot.posY = 0;
          slot.posZ = part * 2.4;
          slot.rotX = -0.055 * (1 - turnSpine);
          slot.rotY = ry;
          slot.rotZ = 0.05 * (1 - turnSpine);
          slot.scale = 1;
          slot.book.root.visible = true;
        } else {
          const sign = Math.sign(offset);
          const rank = Math.abs(offset);
          const riseStart = 0.18 + (rank - 1) * 0.10;
          const riseEnd = 0.62 + (rank - 1) * 0.10;
          const rise = smoothstep(riseStart, riseEnd, u);

          const tightX = sign * rank * spinePitch;
          const openX = sign * (11.45 + (rank - 1) * spinePitch);
          slot.posX = tightX + (openX - tightX) * part;
          slot.posY = -(1 - rise) * worldStrideY * 1.15;
          slot.posZ = (-0.6 - (rank - 1) * 0.35) * (1 - part) + (-1.8 - (rank - 1) * 0.7) * part;
          slot.rotX = 0;
          slot.rotY = Math.PI * 0.5;
          slot.rotZ = 0;
          slot.scale = 0.99 - (rank - 1) * 0.01;
          slot.book.root.visible = rise > 0.005;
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
        slot.book.root.visible = tgt.visible || (this.catalogueBlend > 0.04 && Math.abs(slot.posX) < 34);
      }

      slot.book.root.position.set(slot.posX, slot.posY, slot.posZ);
      slot.book.root.rotation.set(slot.rotX, slot.rotY, slot.rotZ);
      slot.book.root.scale.setScalar(slot.scale);

      if (isActive) {
        slot.book.setOpenProgress(this.currentOpen);
        slot.book.setHoverCornerPeek(0, 0, 0.78);
        slot.book.advancePageTurn(dt);
        const liveVelY = this.dragActive ? this.dragInstantVelY : this.velY;
        const accelY = (liveVelY - this.prevVelY) / dt;
        this.prevVelY = liveVelY;
        this.dragInstantVelY *= Math.exp(-14 * dt);
        // Also let brisk vertical scroll gently breathe the hinged covers & paper halves!
        const scrollFlutter = Math.abs(scrollVel) * 0.45;
        // Hovering the settled active closed book gently cracks the front cover ajar!
        slot.book.stepFlexPhysics(
          dt,
          liveVelY + (scrollVel >= 0 ? scrollFlutter : -scrollFlutter),
          accelY,
          this.dragActive && this.dragMoved && this.targetOpen < 0.5,
          hoveringActiveNow
        );
      } else {
        if (slot.book.getOpenProgress() > 0) {
          slot.book.setOpenProgress(0);
        }
        const scrollFlutter = isFeaturedScroll ? Math.abs(scrollVel) * 0.42 : 0;
        slot.book.stepFlexPhysics(dt, scrollFlutter, 0, false, false);
      }

      if (slot.book.root.visible) {
        slot.book.updateLighting({
          viewMatrix,
          theme: this.theme,
          bookClothHex: slot.book.volume.theme.cloth,
          pointerX: this.smoothPx,
          pointerY: this.smoothPy,
          mouseLightWorldPos: this.mouseLightWorldPos,
          mouseLightStrength: this.mouseLightStrength
        });
      }
    }

    this.renderLoupe();
    this.renderer.render(this.scene, this.camera);
  };

  private computeCatalogueSlot(
    index: number,
    offset: number
  ): {
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    scale: number;
    visible: boolean;
  } {
    const isActive = index === this.activeIndex;
    const inCatalogueRow =
      this.shelfMode === "catalogue" && !this.detailOpen && this.targetOpen < 0.5;

    if (isActive) {
      const cat = this.catalogueBlend;
      const open = this.currentOpen;
      const pScale = this.reducedMotion ? 0 : 1 - open * 0.75;

      const closedRotY = 0.34 * (1 - cat);
      const closedRotX = -0.055 * (1 - cat);
      const closedRotZ = 0.05 * (1 - cat);

      const baseRotY = closedRotY * (1 - open);
      const baseRotX = closedRotX * (1 - open) - 0.16 * open;
      const baseRotZ = closedRotZ * (1 - open);

      // Gentle open-book 3D mouse parallax pan & tilt (freezes smoothly while dragging a page)
      const openParallax = this.reducedMotion || this.pageDrag?.started ? 0 : open;
      const detailOpenShiftX = this.detailOpen ? 2.4 * open : 0;
      const openPanX = detailOpenShiftX - this.smoothPx * 1.6 * openParallax;
      const openTiltY = -this.smoothPx * 0.16 * openParallax;
      const openTiltX = this.smoothPy * 0.065 * openParallax;

      return {
        x: openPanX,
        y: open * 1.15,
        z: cat * 2.4 * (1 - open) + Math.abs(this.smoothPx) * 1.2 * openParallax,
        rx: baseRotX + this.userRotX + this.smoothPy * 0.065 * pScale + openTiltX,
        ry:
          baseRotY +
          this.userRotY +
          this.smoothPx * 0.11 * pScale +
          openTiltY -
          this.hoverPeekBlend * (0.44 - cat * 0.18) * (1 - open),
        rz: baseRotZ,
        scale: 1,
        visible: true
      };
    }

    if (inCatalogueRow) {
      const sign = Math.sign(offset);
      const rank = Math.abs(offset);
      const baseGap = 11.45;
      const spinePitch = 4.35;
      const hoverPull = this.hoveredIndex === index ? 0.85 : 0;

      return {
        x: sign * (baseGap + (rank - 1) * spinePitch),
        y: 0,
        z: -1.8 - (rank - 1) * 0.7 + hoverPull,
        rx: 0,
        ry: Math.PI * 0.5,
        rz: 0,
        scale: 0.99 - (rank - 1) * 0.01,
        visible: true
      };
    }

    const sign = offset === 0 ? 1 : Math.sign(offset);
    const rank = Math.max(1, Math.abs(offset));
    return {
      x: sign * (30 + rank * 8),
      y: this.shelfMode === "featured" ? -4 : 0,
      z: -6,
      rx: 0,
      ry: Math.PI * 0.5,
      rz: 0,
      scale: 0.9,
      visible: false
    };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.slots.forEach((s) => s.book.dispose());
    this.slots = [];
    this.shadowPlane.geometry.dispose();
    this.shadowMat.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.loupeEl.remove();
  }
}
