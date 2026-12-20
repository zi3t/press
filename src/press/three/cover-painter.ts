import * as THREE from "three";
import type { VolumeDefinition, VolumeSpreadPage } from "../content/volumes";
import { ATLAS_H, ATLAS_W } from "./book-geometry";
import type { BookAtlasTextures } from "./book-shader";

export type HighlighterColor = "none" | "pink" | "yellow";

// Exact atlas layout matching src/press/c/press_book.c & src/press/runtime/clean-room/textures.ts
const WRAP_TOP = 320;
const COVER_TOP = 356;
const COVER_BOTTOM = 1568;
const COVER_H = COVER_BOTTOM - COVER_TOP; // 1212 px
const BACK_LEFT = 36;
const BACK_RIGHT = 850;
const SPINE_LEFT = 874;
const SPINE_RIGHT = 1046;
const FRONT_LEFT = 1070;
const FRONT_RIGHT = 1884;
const COVER_W = FRONT_RIGHT - FRONT_LEFT; // 814 px

const FOIL_TILE_W = Math.round(ATLAS_W * 0.145);
const FOIL_TILE_H = Math.round(ATLAS_H * 0.195);

const ENDBAND_LEFT = 421;
const ENDBAND_TOP = 197;
const ENDBAND_W = 195;
const ENDBAND_H = 52;
const ENDBAND_STITCHES = 12;

const SERIF = '"Ivar Text", "New York", "Newsreader", "Baskerville", "Georgia", serif';
const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = '"Departure Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const hashSlug = (slug: string): number => {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const makeCanvas = (width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return [canvas, ctx];
};

const toAtlasTexture = (canvas: HTMLCanvasElement, maxAnisotropy = 8): THREE.CanvasTexture => {
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  // Book ShaderMaterial reads raw RGBA values identically to raylib LoadTextureFromImage
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(16, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
};

const toSrgbTexture = (canvas: HTMLCanvasElement, maxAnisotropy = 8): THREE.CanvasTexture => {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.max(1, Math.min(16, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
};

// Pre-baked 256x256 cotton-rag paper grain overlay (zero fillRect loops per page!)
const cottonTileCache = new Map<string, HTMLCanvasElement>();
const getCottonPaperTile = (baseHex: string): HTMLCanvasElement => {
  const hit = cottonTileCache.get(baseHex);
  if (hit) return hit;
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const col = new THREE.Color(baseHex);
  const br = Math.round(col.r * 255);
  const bg = Math.round(col.g * 255);
  const bb = Math.round(col.b * 255);
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const r = mulberry32(hashSlug(baseHex) + 193);
  for (let i = 0; i < S * S; i += 1) {
    const jitter = (r() - 0.5) * 6.5 + (r() - 0.5) * 3.5;
    const o = i * 4;
    d[o] = Math.max(0, Math.min(255, br + jitter));
    d[o + 1] = Math.max(0, Math.min(255, bg + jitter));
    d[o + 2] = Math.max(0, Math.min(255, bb + jitter * 1.05));
    d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  cottonTileCache.set(baseHex, c);
  return c;
};

const engravedTileCache = new Map<string, HTMLCanvasElement>();
const getEngravedEndpaperTile = (
  tileW: number,
  tileH: number,
  paperHex: string,
  inkHex: string
): HTMLCanvasElement => {
  const key = `${tileW}x${tileH}:${paperHex}:${inkHex}`;
  const hit = engravedTileCache.get(key);
  if (hit) return hit;

  const cw = tileW;
  const ch = tileH * 2;
  const [c, ctx] = makeCanvas(cw, ch);
  const paperPat = ctx.createPattern(getCottonPaperTile(paperHex), "repeat");
  ctx.fillStyle = paperPat ?? paperHex;
  ctx.fillRect(0, 0, cw, ch);

  ctx.strokeStyle = inkHex;
  ctx.globalAlpha = 0.78;
  ctx.lineWidth = Math.max(1.25, tileW * 0.042);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawRoundedRect = (rx: number, ry: number, rw: number, rh: number, rad: number) => {
    const rr = Math.min(rad, rw * 0.5, rh * 0.5);
    ctx.beginPath();
    ctx.moveTo(rx + rr, ry);
    ctx.lineTo(rx + rw - rr, ry);
    ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rr);
    ctx.lineTo(rx + rw, ry + rh - rr);
    ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rr, ry + rh);
    ctx.lineTo(rx + rr, ry + rh);
    ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rr);
    ctx.lineTo(rx, ry + rr);
    ctx.quadraticCurveTo(rx, ry, rx + rr, ry);
    ctx.closePath();
    ctx.stroke();
  };

  const drawMotif = (x: number, y: number) => {
    const padX = tileW * 0.055;
    const padY = tileH * 0.05;
    const iw = tileW - padX * 2;
    const ih = tileH - padY * 2;
    const ox = x + padX;
    const oy = y + padY;
    const r = Math.min(iw, ih) * 0.36;

    drawRoundedRect(ox, oy, iw, ih, r);
    drawRoundedRect(ox + iw * 0.1, oy + ih * 0.085, iw * 0.8, ih * 0.83, r * 0.8);
    drawRoundedRect(ox + iw * 0.2, oy + ih * 0.17, iw * 0.6, ih * 0.66, r * 0.6);

    ctx.beginPath();
    ctx.moveTo(ox + iw * 0.28, oy + ih * 0.31);
    ctx.lineTo(ox + iw * 0.72, oy + ih * 0.31);
    ctx.lineTo(ox + iw * 0.28, oy + ih * 0.56);
    ctx.lineTo(ox + iw * 0.72, oy + ih * 0.56);
    ctx.moveTo(ox + iw * 0.28, oy + ih * 0.44);
    ctx.lineTo(ox + iw * 0.72, oy + ih * 0.44);
    ctx.lineTo(ox + iw * 0.28, oy + ih * 0.69);
    ctx.lineTo(ox + iw * 0.72, oy + ih * 0.69);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x, y + tileH * 0.5);
    ctx.lineTo(ox, y + tileH * 0.5);
    ctx.moveTo(ox + iw, y + tileH * 0.5);
    ctx.lineTo(x + tileW, y + tileH * 0.5);
    ctx.stroke();
  };

  // Row 0 aligned, Row 1 brick-staggered by half tileW (wrapping seamlessly!)
  drawMotif(0, 0);
  drawMotif(-tileW * 0.5, tileH);
  drawMotif(tileW * 0.5, tileH);

  engravedTileCache.set(key, c);
  return c;
};

const drawWrappedLines = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  firstLineIndent = 0
): number => {
  const words = text.split(/\s+/);
  let line = "";
  let cursorY = y;
  let lineIdx = 0;
  for (const word of words) {
    const avail = lineIdx === 0 ? maxWidth - firstLineIndent : maxWidth;
    const candidate = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(candidate).width > avail) {
      ctx.fillText(line, x + (lineIdx === 0 ? firstLineIndent : 0), cursorY);
      line = word;
      cursorY += lineHeight;
      lineIdx += 1;
    } else {
      line = candidate;
    }
  }
  if (line) {
    ctx.fillText(line, x + (lineIdx === 0 ? firstLineIndent : 0), cursorY);
    cursorY += lineHeight;
  }
  return cursorY;
};

const paintPublisherMark = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  bg: string,
  fg: string
): void => {
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, size, size * 1.18);
  ctx.strokeStyle = fg;
  ctx.lineWidth = Math.max(2, size * 0.055);
  const pad = size * 0.23;
  ctx.strokeRect(x + pad, y + pad * 1.1, size - pad * 2, size * 1.18 - pad * 2.2);
  ctx.fillStyle = fg;
  ctx.font = `600 ${Math.round(size * 0.34)}px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("ZP", x + size * 0.5, y + size * 0.61);
  ctx.restore();
};

const paintFoilTile = (ctx: CanvasRenderingContext2D, colors: readonly [string, string]): void => {
  const grad = ctx.createLinearGradient(0, 0, FOIL_TILE_W, FOIL_TILE_H);
  grad.addColorStop(0, colors[0]);
  grad.addColorStop(0.32, colors[1]);
  grad.addColorStop(0.68, colors[0]);
  grad.addColorStop(1, colors[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, FOIL_TILE_W, FOIL_TILE_H);
};

const paintEndbandSwatch = (
  ctx: CanvasRenderingContext2D,
  headband: readonly [string, string]
): void => {
  ctx.save();
  ctx.fillStyle = headband[1];
  ctx.fillRect(ENDBAND_LEFT, ENDBAND_TOP, ENDBAND_W, ENDBAND_H);
  const pitch = ENDBAND_W / ENDBAND_STITCHES;
  ctx.fillStyle = headband[0];
  for (let i = 0; i < ENDBAND_STITCHES; i += 1) {
    const x = ENDBAND_LEFT + i * pitch;
    const top = ENDBAND_TOP + (i % 3 === 1 ? 1 : 0);
    const bot = ENDBAND_TOP + ENDBAND_H - (i % 4 === 2 ? 1 : 0);
    ctx.beginPath();
    ctx.moveTo(x + 2, top);
    ctx.lineTo(x + pitch * 0.72, top + 2);
    ctx.lineTo(x + pitch * 0.58, top + ENDBAND_H * 0.36);
    ctx.lineTo(x + pitch * 0.76, top + ENDBAND_H * 0.58);
    ctx.lineTo(x + pitch * 0.55, bot);
    ctx.lineTo(x, bot - 2);
    ctx.lineTo(x + pitch * 0.12, top + ENDBAND_H * 0.62);
    ctx.lineTo(x - 1, top + ENDBAND_H * 0.34);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
};

// Paints clean, print-grade cover artwork directly into the wrap region (with NO fake grid lines —
// real cloth/paper relief comes from bumpMapBase in book.fs!).
const paintFrontAndSpineArtwork = (
  ctx: CanvasRenderingContext2D,
  foilCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  glossCtx: CanvasRenderingContext2D,
  volume: VolumeDefinition,
  x0: number,
  y0: number,
  w: number,
  h: number,
  includeSpineWrap = true
): void => {
  const rand = mulberry32(hashSlug(volume.slug) + 17);
  const { theme } = volume;

  const stampMask = (
    drawFn: (c: CanvasRenderingContext2D) => void,
    options: { foil?: boolean; deboss?: boolean; gloss?: boolean }
  ) => {
    if (options.foil) {
      foilCtx.save();
      drawFn(foilCtx);
      foilCtx.restore();
    }
    if (options.deboss) {
      bumpCtx.save();
      drawFn(bumpCtx);
      bumpCtx.restore();
    }
    if (options.gloss) {
      glossCtx.save();
      drawFn(glossCtx);
      glossCtx.restore();
    }
  };

  ctx.save();
  if (includeSpineWrap) {
    // Keep front+spine wrap artwork cleanly clear of the back cover (x < SPINE_LEFT - 12)
    ctx.beginPath();
    ctx.rect(SPINE_LEFT - 12, WRAP_TOP, ATLAS_W - (SPINE_LEFT - 12), ATLAS_H - WRAP_TOP);
    ctx.clip();
  }
  if (theme.coverMotif === "alpine") {
    // Upper sky band spans spine + front seamlessly (like Nomad Letters)
    const spanLeft = includeSpineWrap ? SPINE_LEFT - 24 : x0;
    const spanW = includeSpineWrap ? x0 + w - spanLeft + 36 : w;
    const sky = ctx.createLinearGradient(spanLeft, y0, x0 + w, y0 + h * 0.55);
    sky.addColorStop(0, "#eadbd2");
    sky.addColorStop(0.55, "#e7e5e1");
    sky.addColorStop(1, "#d4e4e9");
    ctx.fillStyle = sky;
    ctx.fillRect(spanLeft, y0 - 36, spanW, h * 0.62 + 36);

    // Mountain silhouette polygon wrapping cleanly onto spine
    const ridge: [number, number][] = [
      [spanLeft, y0 + h * 0.52],
      [x0 - 20, y0 + h * 0.48],
      [x0 + w * 0.16, y0 + h * 0.44],
      [x0 + w * 0.34, y0 + h * 0.39],
      [x0 + w * 0.52, y0 + h * 0.27],
      [x0 + w * 0.65, y0 + h * 0.34],
      [x0 + w * 0.78, y0 + h * 0.23],
      [x0 + w * 0.92, y0 + h * 0.38],
      [x0 + w + 36, y0 + h * 0.46],
      [x0 + w + 36, y0 + h + 40],
      [spanLeft, y0 + h + 40]
    ];
    ctx.beginPath();
    ridge.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.closePath();
    ctx.fillStyle = "#1c2016";
    ctx.fill();

    // Olive-gold woodcut engraving hatching across sunlit mountain slopes
    ctx.save();
    ctx.clip();
    for (let i = 0; i < 620; i += 1) {
      const px = spanLeft + rand() * spanW;
      const py = y0 + h * 0.23 + rand() * h * 0.78;
      const len = 14 + rand() * 68;
      const angle = 0.46 + (rand() - 0.5) * 0.45;
      const lit = px > x0 + w * 0.26 && px < x0 + w * 0.9 && py < y0 + h * 0.88;
      ctx.strokeStyle = lit ? "rgba(176, 166, 98, 0.68)" : "rgba(116, 112, 68, 0.32)";
      ctx.lineWidth = 1.4 + rand() * 3.0;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(angle) * len, py + Math.sin(angle) * len);
      ctx.stroke();
      if (lit && rand() > 0.6) {
        foilCtx.strokeStyle = "rgba(255,255,255,0.45)";
        foilCtx.lineWidth = 2;
        foilCtx.beginPath();
        foilCtx.moveTo(px, py);
        foilCtx.lineTo(px + Math.cos(angle) * len, py + Math.sin(angle) * len);
        foilCtx.stroke();
      }
    }

    // Winding golden ridge trail
    const drawTrail = (t: CanvasRenderingContext2D, col: string, lw: number) => {
      t.strokeStyle = col;
      t.lineWidth = lw;
      t.lineCap = "round";
      t.beginPath();
      t.moveTo(x0 + w * 0.24, y0 + h * 0.96);
      t.bezierCurveTo(x0 + w * 0.54, y0 + h * 0.84, x0 + w * 0.82, y0 + h * 0.76, x0 + w * 0.58, y0 + h * 0.66);
      t.bezierCurveTo(x0 + w * 0.36, y0 + h * 0.57, x0 + w * 0.68, y0 + h * 0.49, x0 + w * 0.52, y0 + h * 0.3);
      t.stroke();
    };
    drawTrail(ctx, "#d1c16f", 14);
    drawTrail(ctx, "#23271a", 3.5);
    stampMask((c) => drawTrail(c, "#ffffff", 13), { foil: true, gloss: true });
    stampMask((c) => drawTrail(c, "#202020", 13), { deboss: true });
    ctx.restore();

    // Crisp editorial cover title on sky band
    ctx.fillStyle = "#181916";
    ctx.textAlign = "left";
    ctx.font = `400 28px ${SERIF}`;
    ctx.fillText(volume.author, x0 + 62, y0 + 104);
    ctx.fillRect(x0 + 62, y0 + 124, 34, 2);
    ctx.font = `400 54px ${SERIF}`;
    drawWrappedLines(ctx, volume.title, x0 + 62, y0 + 186, w * 0.58, 58);

    stampMask(
      (c) => {
        c.fillStyle = "#181818";
        c.font = `400 54px ${SERIF}`;
        drawWrappedLines(c, volume.title, x0 + 62, y0 + 186, w * 0.58, 58);
      },
      { deboss: true }
    );
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#1a1c17", "#ede7d8");
  } else if (theme.coverMotif === "marbled") {
    // Rich Turkish peacock marbled fan wrapping seamlessly across spine + front
    const spanLeft = includeSpineWrap ? SPINE_LEFT - 24 : x0;
    const spanW = includeSpineWrap ? x0 + w - spanLeft + 36 : w;
    ctx.fillStyle = "#193a42";
    ctx.fillRect(spanLeft, y0 - 36, spanW, h + 72);

    const colors = ["#2b6a75", "#4a9296", "#1d314f", "#d19338", "#ecc15e", "#20545e"];
    for (let strand = 0; strand < 88; strand += 1) {
      const t = strand / 87;
      const spreadX = (t - 0.52) * w * 1.72;
      const color = colors[strand % colors.length] ?? "#d19338";
      const isGold = color === "#ecc15e" || color === "#d19338";
      const lw = 11 + (strand % 5) * 5.5;

      const drawPlume = (target: CanvasRenderingContext2D, stroke: string, width: number) => {
        target.strokeStyle = stroke;
        target.lineWidth = width;
        target.lineCap = "round";
        target.beginPath();
        target.moveTo(x0 + w * 0.44 + spreadX * 0.12, y0 + h * 1.05);
        const cp1x = x0 + w * 0.44 + spreadX * 0.34 + Math.sin(strand * 0.7) * 55;
        const cp1y = y0 + h * 0.66 - Math.abs(t - 0.5) * 110;
        const cp2x = x0 + w * 0.44 + spreadX * 0.92 + Math.cos(strand * 0.5) * 78;
        const cp2y = y0 + h * 0.28 + Math.sin(strand * 1.1) * 70;
        const ex = x0 + w * 0.44 + spreadX * 1.16;
        const ey = y0 - 40 + Math.abs(t - 0.5) * 240;
        target.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, ex, ey);
        target.stroke();
      };

      drawPlume(ctx, color, lw);
      if (isGold) {
        stampMask((c) => drawPlume(c, "rgba(255,255,255,0.92)", lw * 0.85), { foil: true, gloss: true });
        stampMask((c) => drawPlume(c, "#b8b8b8", lw * 0.7), { deboss: true });
      }
    }

    // Marbled comb scallops
    for (let ring = 0; ring < 34; ring += 1) {
      const cx = x0 + w * (0.04 + rand() * 0.9);
      const cy = y0 + h * (0.1 + rand() * 0.76);
      const r = 18 + rand() * 64;
      ctx.strokeStyle = ring % 2 === 0 ? "rgba(238, 197, 102, 0.5)" : "rgba(20, 46, 58, 0.55)";
      ctx.lineWidth = 4.5 + rand() * 4.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI * 0.08, Math.PI * 0.94);
      ctx.stroke();
      if (ring % 2 === 0) {
        foilCtx.strokeStyle = "rgba(255,255,255,0.72)";
        foilCtx.lineWidth = 4;
        foilCtx.beginPath();
        foilCtx.arc(cx, cy, r, Math.PI * 0.08, Math.PI * 0.94);
        foilCtx.stroke();
      }
    }

    const fade = ctx.createLinearGradient(0, y0 + h * 0.74, 0, y0 + h);
    fade.addColorStop(0, "rgba(15, 28, 36, 0)");
    fade.addColorStop(1, "rgba(15, 28, 36, 0.62)");
    ctx.fillStyle = fade;
    ctx.fillRect(x0, y0 + h * 0.74, w, h * 0.26);

    ctx.fillStyle = "#faf2dc";
    ctx.textAlign = "left";
    ctx.font = `400 46px ${SERIF}`;
    drawWrappedLines(ctx, volume.title, x0 + 58, y0 + h - 134, w * 0.5, 50);
    stampMask(
      (c) => {
        c.fillStyle = "#ffffff";
        c.textAlign = "left";
        c.font = `400 46px ${SERIF}`;
        drawWrappedLines(c, volume.title, x0 + 58, y0 + h - 134, w * 0.5, 50);
      },
      { foil: true, gloss: true }
    );

    ctx.textAlign = "right";
    ctx.font = `400 32px ${SERIF}`;
    drawWrappedLines(ctx, volume.author, x0 + w - 58, y0 + h - 110, w * 0.42, 38);
    paintPublisherMark(ctx, x0 + w - 112, y0 + 38, 66, "#f5efe0", "#18333a");
  } else if (theme.coverMotif === "kinetic") {
    const bg = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
    bg.addColorStop(0, "#2c2e46");
    bg.addColorStop(0.6, "#212236");
    bg.addColorStop(1, "#1a1b2b");
    ctx.fillStyle = bg;
    ctx.fillRect(x0 - 20, y0 - 36, w + 56, h + 72);

    const cx = x0 + w * 0.56;
    const cy = y0 + h * 0.62;
    for (let i = 1; i <= 14; i += 1) {
      const r = 54 + i * 31;
      const major = i % 3 === 0;
      ctx.strokeStyle = major ? "#e4a68e" : "rgba(218, 160, 134, 0.34)";
      ctx.lineWidth = major ? 2.8 : 1.3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r, r * 0.64, -0.38, 0, Math.PI * 1.78);
      ctx.stroke();
      if (major) {
        stampMask(
          (c) => {
            c.strokeStyle = "#ffffff";
            c.lineWidth = 3;
            c.beginPath();
            c.ellipse(cx, cy, r, r * 0.64, -0.38, 0, Math.PI * 1.78);
            c.stroke();
          },
          { foil: true, gloss: true }
        );
      }
    }

    const drawWave = (c: CanvasRenderingContext2D, col: string, lw: number) => {
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.beginPath();
      for (let px = x0 + 58; px <= x0 + w - 58; px += 5) {
        const t = (px - (x0 + 58)) / (w - 116);
        const amp = 112 * Math.exp(-t * 2.1);
        const py = y0 + h * 0.64 + Math.sin(t * Math.PI * 6) * amp;
        if (px === x0 + 58) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.stroke();
    };
    drawWave(ctx, "#f4ccba", 3.5);
    stampMask((c) => drawWave(c, "#ffffff", 3.8), { foil: true, gloss: true });
    stampMask((c) => drawWave(c, "#222222", 3.5), { deboss: true });

    ctx.fillStyle = "#f4e8dc";
    ctx.textAlign = "left";
    ctx.font = `400 20px ${MONO}`;
    ctx.fillText("[ 03 · INPUT CHOREOGRAPHY ]", x0 + 62, y0 + 98);
    ctx.font = `400 58px ${SERIF}`;
    drawWrappedLines(ctx, volume.title, x0 + 62, y0 + 178, w * 0.72, 62);
    stampMask(
      (c) => {
        c.fillStyle = "#ffffff";
        c.font = `400 58px ${SERIF}`;
        drawWrappedLines(c, volume.title, x0 + 62, y0 + 178, w * 0.72, 62);
      },
      { foil: true }
    );

    ctx.fillStyle = "#e4a68e";
    ctx.font = `italic 400 32px ${SERIF}`;
    ctx.fillText(volume.author, x0 + 62, y0 + h - 88);
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#e4a68e", "#1d1e2e");
  } else if (theme.coverMotif === "strata") {
    const spanLeft = includeSpineWrap ? SPINE_LEFT - 24 : x0;
    const spanW = includeSpineWrap ? x0 + w - spanLeft + 36 : w;
    ctx.fillStyle = "#91462f";
    ctx.fillRect(spanLeft, y0 - 36, spanW, h + 72);

    const bands = ["#a65338", "#7f3925", "#bc6d4c", "#662c1c", "#cc8e6b", "#522316"];
    for (let b = 0; b < 9; b += 1) {
      const baseY = y0 + h * (0.36 + b * 0.082);
      const trace = (c: CanvasRenderingContext2D) => {
        c.beginPath();
        c.moveTo(spanLeft, baseY);
        for (let px = spanLeft; px <= x0 + w + 36; px += 24) {
          const wave = Math.sin(px * 0.009 + b * 0.9) * 26 + Math.cos(px * 0.02 - b * 0.6) * 11;
          c.lineTo(px, baseY + wave);
        }
      };
      trace(ctx);
      ctx.lineTo(x0 + w + 36, y0 + h + 40);
      ctx.lineTo(spanLeft, y0 + h + 40);
      ctx.closePath();
      ctx.fillStyle = bands[b % bands.length] ?? "#7f3925";
      ctx.fill();
      ctx.strokeStyle = "rgba(244, 236, 224, 0.72)";
      ctx.lineWidth = b % 2 === 0 ? 2.6 : 1.3;
      ctx.stroke();
      if (b % 2 === 0) {
        stampMask(
          (c) => {
            trace(c);
            c.strokeStyle = "#ffffff";
            c.lineWidth = 3;
            c.stroke();
          },
          { foil: true, gloss: true }
        );
      }
    }

    ctx.fillStyle = "#f2e7d8";
    ctx.fillRect(spanLeft, y0 - 36, spanW, h * 0.34 + 36);
    ctx.fillStyle = "#261813";
    ctx.fillRect(x0 + 62, y0 + h * 0.34 - 2, w - 124, 2);

    ctx.textAlign = "left";
    ctx.font = `400 26px ${SERIF}`;
    ctx.fillText(volume.author, x0 + 62, y0 + 94);
    ctx.font = `400 56px ${SERIF}`;
    drawWrappedLines(ctx, volume.title, x0 + 62, y0 + 164, w * 0.64, 60);
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#261813", "#f2e7d8");
  } else if (theme.coverMotif === "horology") {
    // Collector obsidian-slate woven cloth with precision brass-gold escapement engraving
    const spanLeft = includeSpineWrap ? SPINE_LEFT - 24 : x0;
    const spanW = includeSpineWrap ? x0 + w - spanLeft + 36 : w;
    const bg = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
    bg.addColorStop(0, "#292e36");
    bg.addColorStop(0.55, "#22262e");
    bg.addColorStop(1, "#1a1d24");
    ctx.fillStyle = bg;
    ctx.fillRect(spanLeft, y0 - 36, spanW, h + 72);

    const cx = x0 + w * 0.5;
    const cy = y0 + h * 0.61;
    const drawHorologyPlate = (c: CanvasRenderingContext2D, col: string, fineCol: string) => {
      c.save();
      // Fine calibration reticle
      c.strokeStyle = fineCol;
      c.lineWidth = 1.2;
      c.beginPath();
      c.moveTo(cx, y0 + h * 0.36);
      c.lineTo(cx, y0 + h * 0.89);
      c.moveTo(x0 + 76, cy);
      c.lineTo(x0 + w - 76, cy);
      c.stroke();

      // Concentric balance wheel rings & degree graduation ticks
      c.strokeStyle = col;
      for (const [rad, lw] of [
        [248, 2.2],
        [232, 1.1],
        [182, 1.8],
        [124, 1.4],
        [44, 2.0]
      ] as const) {
        c.lineWidth = lw;
        c.beginPath();
        c.arc(cx, cy, rad, 0, Math.PI * 2);
        c.stroke();
      }
      // 72 radial escapement graduation ticks
      for (let i = 0; i < 72; i += 1) {
        const a = (i / 72) * Math.PI * 2;
        const r0 = i % 6 === 0 ? 214 : 225;
        const r1 = 248;
        c.lineWidth = i % 6 === 0 ? 2.1 : 1.0;
        c.beginPath();
        c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        c.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        c.stroke();
      }
      // 15-tooth Swiss lever escapement ratchet star
      c.lineWidth = 2.2;
      c.beginPath();
      for (let i = 0; i < 15; i += 1) {
        const a0 = (i / 15) * Math.PI * 2;
        const a1 = ((i + 0.38) / 15) * Math.PI * 2;
        const a2 = ((i + 0.72) / 15) * Math.PI * 2;
        const px0 = cx + Math.cos(a0) * 124;
        const py0 = cy + Math.sin(a0) * 124;
        const px1 = cx + Math.cos(a1) * 180;
        const py1 = cy + Math.sin(a1) * 180;
        const px2 = cx + Math.cos(a2) * 136;
        const py2 = cy + Math.sin(a2) * 136;
        if (i === 0) c.moveTo(px0, py0);
        else c.lineTo(px0, py0);
        c.lineTo(px1, py1);
        c.lineTo(px2, py2);
      }
      c.closePath();
      c.stroke();
      // Archimedean hairspring spiral
      c.lineWidth = 1.6;
      c.beginPath();
      for (let step = 0; step <= 260; step += 1) {
        const t = step / 260;
        const ang = t * Math.PI * 10;
        const rad = 12 + t * 98;
        const px = cx + Math.cos(ang) * rad;
        const py = cy + Math.sin(ang) * rad;
        if (step === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.stroke();
      c.restore();
    };
    drawHorologyPlate(ctx, "#d8ba6c", "rgba(216, 186, 108, 0.35)");
    stampMask((c) => drawHorologyPlate(c, "#ffffff", "rgba(255,255,255,0.55)"), {
      foil: true,
      gloss: true
    });
    stampMask((c) => drawHorologyPlate(c, "#242424", "#404040"), { deboss: true });

    const drawHorologyText = (c: CanvasRenderingContext2D, aCol: string, tCol: string) => {
      c.save();
      c.textAlign = "left";
      c.fillStyle = aCol;
      c.font = `400 28px ${SERIF}`;
      c.fillText(volume.author, x0 + 62, y0 + 104);
      c.fillRect(x0 + 62, y0 + 124, 34, 2);
      c.fillStyle = tCol;
      c.font = `400 54px ${SERIF}`;
      drawWrappedLines(c, volume.title, x0 + 62, y0 + 186, w * 0.66, 58);
      c.restore();
    };
    drawHorologyText(ctx, "#e6d298", "#f7ecd2");
    stampMask((c) => drawHorologyText(c, "#ffffff", "#ffffff"), { foil: true, gloss: true });
    stampMask((c) => drawHorologyText(c, "#262626", "#222222"), { deboss: true });
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#e6d298", "#1d2128");
  } else if (theme.coverMotif === "catenary") {
    // Collector moss-olive woven buckram with ultra-fine gold-foil catenary & structural walk plate
    const spanLeft = includeSpineWrap ? SPINE_LEFT - 24 : x0;
    const spanW = includeSpineWrap ? x0 + w - spanLeft + 36 : w;
    const bg = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
    bg.addColorStop(0, "#4c5240");
    bg.addColorStop(0.55, "#434938");
    bg.addColorStop(1, "#393e30");
    ctx.fillStyle = bg;
    ctx.fillRect(spanLeft, y0 - 36, spanW, h + 72);

    const drawCatenaryPlate = (c: CanvasRenderingContext2D, col: string, fineCol: string) => {
      c.save();
      const leftX = x0 + 88;
      const rightX = x0 + w - 88;
      const span = rightX - leftX;
      const baseLineY = y0 + h * 0.84;

      // Subtle architectural baseline & tension grid
      c.strokeStyle = fineCol;
      c.lineWidth = 1.1;
      for (let i = 0; i <= 8; i += 1) {
        const gx = leftX + (span * i) / 8;
        c.beginPath();
        c.moveTo(gx, y0 + h * 0.42);
        c.lineTo(gx, baseLineY);
        c.stroke();
      }
      c.beginPath();
      c.moveTo(leftX - 24, baseLineY);
      c.lineTo(rightX + 24, baseLineY);
      c.stroke();

      // Family of inverted catenary masonry vaults (cosh) + hanging chains
      c.strokeStyle = col;
      for (let k = 0; k < 5; k += 1) {
        const amp = 110 + k * 64;
        c.lineWidth = k === 3 ? 2.6 : 1.5;
        c.beginPath();
        for (let s = 0; s <= 64; s += 1) {
          const u = (s / 64) * 2 - 1;
          const px = leftX + ((u + 1) * 0.5) * span;
          const arch = (Math.cosh(1.45) - Math.cosh(u * 1.45)) / (Math.cosh(1.45) - 1);
          const py = baseLineY - arch * amp;
          if (s === 0) c.moveTo(px, py);
          else c.lineTo(px, py);
        }
        c.stroke();
      }

      // Delicate central graphic-statics random-walk / force-polygon vector path
      const pr = mulberry32(417);
      let wx = x0 + w * 0.5;
      let wy = y0 + h * 0.37;
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(wx, wy);
      for (let step = 0; step < 58; step += 1) {
        if (step % 2 === 0) {
          wx += (pr() > 0.5 ? 1 : -1) * (10 + pr() * 24);
          wx = Math.max(x0 + w * 0.34, Math.min(x0 + w * 0.66, wx));
        } else {
          wy += 6 + pr() * 14;
        }
        c.lineTo(wx, Math.min(baseLineY, wy));
      }
      c.stroke();
      // Small terminal node dot
      c.fillStyle = col;
      c.beginPath();
      c.arc(wx, Math.min(baseLineY, wy), 4.5, 0, Math.PI * 2);
      c.fill();
      c.restore();
    };
    drawCatenaryPlate(ctx, "#dfca7e", "rgba(223, 202, 126, 0.28)");
    stampMask((c) => drawCatenaryPlate(c, "#ffffff", "rgba(255,255,255,0.45)"), {
      foil: true,
      gloss: true
    });
    stampMask((c) => drawCatenaryPlate(c, "#242424", "#444444"), { deboss: true });

    const drawCatenaryText = (c: CanvasRenderingContext2D, aCol: string, tCol: string) => {
      c.save();
      c.textAlign = "left";
      c.fillStyle = aCol;
      c.font = `400 28px ${SERIF}`;
      c.fillText(volume.author, x0 + 62, y0 + 104);
      c.fillRect(x0 + 62, y0 + 124, 34, 2);
      c.fillStyle = tCol;
      c.font = `400 56px ${SERIF}`;
      drawWrappedLines(c, volume.title, x0 + 62, y0 + 188, w * 0.66, 60);
      c.restore();
    };
    drawCatenaryText(ctx, "#e5d396", "#f7f0d8");
    stampMask((c) => drawCatenaryText(c, "#ffffff", "#ffffff"), { foil: true, gloss: true });
    stampMask((c) => drawCatenaryText(c, "#262626", "#222222"), { deboss: true });
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#e5d396", "#393e30");
  } else {
    // Prussian navy architectural grid
    const navy = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
    navy.addColorStop(0, "#21364f");
    navy.addColorStop(1, "#152334");
    ctx.fillStyle = navy;
    ctx.fillRect(x0 - 20, y0 - 36, w + 56, h + 72);

    ctx.strokeStyle = "rgba(218, 198, 146, 0.2)";
    ctx.lineWidth = 1.2;
    for (let px = x0 + 52; px < x0 + w; px += 52) {
      ctx.beginPath();
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y0 + h);
      ctx.stroke();
    }
    for (let py = y0 + 52; py < y0 + h; py += 52) {
      ctx.beginPath();
      ctx.moveTo(x0, py);
      ctx.lineTo(x0 + w, py);
      ctx.stroke();
    }

    const drawIso = (cy: number, fill: string, stroke: string, foil: boolean) => {
      const dx = 200;
      const dy = 84;
      const cx = x0 + w * 0.5;
      const path = (c: CanvasRenderingContext2D) => {
        c.beginPath();
        c.moveTo(cx, cy - dy);
        c.lineTo(cx + dx, cy);
        c.lineTo(cx, cy + dy);
        c.lineTo(cx - dx, cy);
        c.closePath();
      };
      path(ctx);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      if (foil) {
        stampMask(
          (c) => {
            path(c);
            c.strokeStyle = "#ffffff";
            c.lineWidth = 3.5;
            c.stroke();
          },
          { foil: true, gloss: true }
        );
      }
    };
    drawIso(y0 + h * 0.74, "rgba(217, 194, 130, 0.14)", "#d9c282", true);
    drawIso(y0 + h * 0.61, "rgba(130, 168, 196, 0.2)", "#c8d9e6", false);
    drawIso(y0 + h * 0.48, "rgba(240, 224, 174, 0.22)", "#f2df9e", true);

    ctx.fillStyle = "#f2ebd8";
    ctx.textAlign = "left";
    ctx.font = `400 20px ${MONO}`;
    ctx.fillText("SPECIFICATION · 05", x0 + 62, y0 + 96);
    ctx.font = `400 56px ${SERIF}`;
    drawWrappedLines(ctx, volume.title, x0 + 62, y0 + 168, w * 0.68, 60);
    stampMask(
      (c) => {
        c.fillStyle = "#ffffff";
        c.font = `400 56px ${SERIF}`;
        drawWrappedLines(c, volume.title, x0 + 62, y0 + 168, w * 0.68, 60);
      },
      { foil: true }
    );
    ctx.fillStyle = "#d9c282";
    ctx.font = `italic 400 30px ${SERIF}`;
    ctx.fillText(volume.author, x0 + 62, y0 + h - 82);
    paintPublisherMark(ctx, x0 + w - 114, y0 + 38, 66, "#d9c282", "#142130");
  }
  ctx.restore();
};

const FINE_ART_COVER_CONFIG: Record<
  string,
  {
    readonly lightTop: boolean;
    readonly glazeRgb?: string;
    readonly markBg?: string;
    readonly markInk?: string;
  }
> = {
  surfaces: { lightTop: true, markInk: "#1a1c17", markBg: "#ede7d8" },
  geometry: { lightTop: false, glazeRgb: "12, 32, 38", markInk: "#f7e6bf", markBg: "#143138" },
  interaction: { lightTop: false, glazeRgb: "14, 18, 34", markInk: "#f2cbb8", markBg: "#121629" },
  routing: { lightTop: true, markInk: "#261813", markBg: "#f2e7d8" },
  integration: { lightTop: false, glazeRgb: "14, 24, 38", markInk: "#e8d294", markBg: "#122030" },
  typography: { lightTop: true, markInk: "#1c1a16", markBg: "#ece5d5" },
  acoustics: { lightTop: false, glazeRgb: "16, 44, 36", markInk: "#eedba0", markBg: "#14332a" },
  materials: { lightTop: false, glazeRgb: "64, 24, 24", markInk: "#f4da92", markBg: "#481c1a" },
  optics: { lightTop: true, markInk: "#1a2028", markBg: "#f2efe6" },
  cartography: { lightTop: true, markInk: "#172330", markBg: "#f1ece0" },
  ceramics: { lightTop: true, markInk: "#192629", markBg: "#e1ebe5" },
  botany: { lightTop: false, glazeRgb: "22, 46, 36", markInk: "#ead99e", markBg: "#1b3328" },
  archives: { lightTop: false, glazeRgb: "48, 22, 40", markInk: "#f3d8a8", markBg: "#36182c" }
};

const paintSpineTypography = (
  ctx: CanvasRenderingContext2D,
  foilCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  volume: VolumeDefinition
): void => {
  const cx = (SPINE_LEFT + SPINE_RIGHT) * 0.5;
  const cy = (COVER_TOP + COVER_BOTTOM) * 0.5;
  const artCfg = FINE_ART_COVER_CONFIG[volume.slug];
  const isIllustrated = artCfg != null;
  const isLightUpperSpine =
    artCfg != null
      ? artCfg.lightTop
      : volume.theme.coverMotif === "alpine" || volume.theme.coverMotif === "strata";
  const authorCol = isLightUpperSpine ? "#1c1e18" : volume.theme.ink;
  const titleCol = isLightUpperSpine ? "#181916" : volume.theme.foil[1];

  const drawText = (c: CanvasRenderingContext2D, aCol: string, tCol: string) => {
    c.save();
    c.translate(cx, cy);
    c.rotate(Math.PI / 2);
    c.textBaseline = "middle";

    c.fillStyle = aCol;
    c.font = isIllustrated ? `400 22px ${SERIF}` : `400 25px ${SERIF}`;
    c.textAlign = "left";
    c.fillText(volume.author, isIllustrated ? -544 : -520, 0, isIllustrated ? 225 : 290);

    c.fillStyle = tCol;
    c.font = isIllustrated ? `500 37px ${SERIF}` : `500 40px ${SERIF}`;
    if (isIllustrated) {
      // Place cleanly inside the calm upper 46% expanse above every full-bleed cover illustration
      c.textAlign = "left";
      c.fillText(volume.title, -290, 0, 310);
    } else {
      c.textAlign = "center";
      c.fillText(volume.title, 0, 0, 500);
    }
    c.restore();
  };

  drawText(ctx, authorCol, titleCol);
  if (!isLightUpperSpine) {
    drawText(foilCtx, "rgba(255,255,255,0.65)", "#ffffff");
  }
  drawText(bumpCtx, "#303030", "#242424");

  paintPublisherMark(
    ctx,
    cx - 28,
    COVER_BOTTOM - 108,
    56,
    artCfg?.markInk ?? volume.theme.foil[0],
    artCfg?.markBg ?? volume.theme.cloth
  );
};

const paintBackCover = (ctx: CanvasRenderingContext2D, volume: VolumeDefinition): void => {
  const w = BACK_RIGHT - BACK_LEFT;
  const x0 = BACK_LEFT;
  const y0 = COVER_TOP;
  ctx.save();
  ctx.strokeStyle = volume.theme.foil[0];
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 2;
  ctx.strokeRect(x0 + 68, y0 + 82, w - 136, COVER_H - 164);
  ctx.globalAlpha = 1;

  ctx.fillStyle = volume.theme.ink;
  ctx.textAlign = "left";
  ctx.font = `400 18px ${MONO}`;
  ctx.fillText(
    `[ ${volume.spine.eyebrow.toUpperCase()} · EDITION ${volume.editionYear} ]`,
    x0 + 104,
    y0 + 184
  );

  ctx.font = `400 33px ${SERIF}`;
  let y = drawWrappedLines(ctx, volume.description, x0 + 104, y0 + 266, w - 208, 46);
  ctx.font = `400 23px ${SANS}`;
  ctx.globalAlpha = 0.84;
  drawWrappedLines(ctx, volume.aboutAuthor, x0 + 104, y + 36, w - 208, 35);

  ctx.globalAlpha = 0.72;
  ctx.font = `400 17px ${MONO}`;
  ctx.fillText(`ZI3T PRESS · /press/${volume.slug}/`, x0 + 104, y0 + COVER_H - 148);
  ctx.fillText(volume.colophon.details[0] ?? "", x0 + 104, y0 + COVER_H - 118);
  ctx.restore();
};

/**
 * Paints a dense, fine-lined archival engraved repeating architectural knot /
 * guilloché pattern using a pre-baked brick-staggered tile (< 1.5ms per call!).
 */
const paintEngravedEndpaper = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  tileW: number,
  tileH: number,
  paperHex: string,
  inkHex: string
): void => {
  const tile = getEngravedEndpaperTile(tileW, tileH, paperHex, inkHex);
  const pat = ctx.createPattern(tile, "repeat");
  ctx.fillStyle = pat ?? paperHex;
  ctx.fillRect(0, 0, w, h);
};

/**
 * Paints a dedicated 1408x2048 inner board pastedown canvas matching the exact
 * tile scale of the endpaper flyleaf 1:1, with realistic inner hinge-crease AO
 * along the sewn spine and subtle perimeter bezel shadow under the cloth turn-in.
 */
const paintBoardPastedownTexture = (
  side: "left" | "right",
  maxAnisotropy = 8
): THREE.CanvasTexture => {
  const W = 1408;
  const H = 2048;
  const [canvas, ctx] = makeCanvas(W, H);
  paintEngravedEndpaper(ctx, W, H, 68, 90, "#e4e2dc", "#323330");

  // Subtle realistic French-hinge binding-crease shadow right along the inner spine edge
  const creaseSpan = 132;
  const creaseGrad =
    side === "left"
      ? ctx.createLinearGradient(W - creaseSpan, 0, W, 0)
      : ctx.createLinearGradient(0, 0, creaseSpan, 0);
  if (side === "left") {
    creaseGrad.addColorStop(0, "rgba(0, 0, 0, 0)");
    creaseGrad.addColorStop(0.5, "rgba(26, 24, 22, 0.10)");
    creaseGrad.addColorStop(0.84, "rgba(18, 17, 15, 0.24)");
    creaseGrad.addColorStop(1, "rgba(10, 9, 8, 0.42)");
  } else {
    creaseGrad.addColorStop(0, "rgba(10, 9, 8, 0.42)");
    creaseGrad.addColorStop(0.16, "rgba(18, 17, 15, 0.24)");
    creaseGrad.addColorStop(0.5, "rgba(26, 24, 22, 0.10)");
    creaseGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  }
  ctx.fillStyle = creaseGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle top, bottom, and outer perimeter contact shadow next to raised cloth turn-in
  const topAO = ctx.createLinearGradient(0, 0, 0, 34);
  topAO.addColorStop(0, "rgba(16, 14, 10, 0.22)");
  topAO.addColorStop(1, "rgba(16, 14, 10, 0)");
  ctx.fillStyle = topAO;
  ctx.fillRect(0, 0, W, 34);

  const botAO = ctx.createLinearGradient(0, H - 34, 0, H);
  botAO.addColorStop(0, "rgba(16, 14, 10, 0)");
  botAO.addColorStop(1, "rgba(16, 14, 10, 0.24)");
  ctx.fillStyle = botAO;
  ctx.fillRect(0, H - 34, W, 34);

  const outerAO =
    side === "left"
      ? ctx.createLinearGradient(0, 0, 34, 0)
      : ctx.createLinearGradient(W - 34, 0, W, 0);
  outerAO.addColorStop(side === "left" ? 0 : 1, "rgba(16, 14, 10, 0.22)");
  outerAO.addColorStop(side === "left" ? 1 : 0, "rgba(16, 14, 10, 0)");
  ctx.fillStyle = outerAO;
  ctx.fillRect(0, 0, W, H);

  return toSrgbTexture(canvas, maxAnisotropy);
};

/**
 * Paints a 256x256 ImageData woven starch-filled buckram cloth diffuse texture
 * (single pass, zero fillRect loops) with repeat (1, 1) for isotropic metric UVs.
 */
const paintBoardClothTexture = (
  volume: VolumeDefinition,
  maxAnisotropy = 8
): THREE.CanvasTexture => {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const base = new THREE.Color(volume.theme.cloth).offsetHSL(0, 0.06, 0.11);
  const br = base.r * 255;
  const bg = base.g * 255;
  const bb = base.b * 255;

  const img = ctx.createImageData(S, S);
  const d = img.data;
  const r = mulberry32(hashSlug(volume.slug) + 313);
  const p = 4;
  for (let y = 0; y < S; y += 1) {
    const row = Math.floor(y / p);
    const fy = (y % p) / p;
    const weft = Math.sin(fy * Math.PI);
    const slubRow = (r() - 0.5) * 4;
    for (let x = 0; x < S; x += 1) {
      const col = Math.floor(x / p);
      const fx = (x % p) / p;
      const warp = Math.sin(fx * Math.PI);
      const warpOver = (col + row) % 2 === 0;
      const thread = warpOver ? warp * 0.72 + weft * 0.28 : weft * 0.72 + warp * 0.28;
      const delta = (thread - 0.5) * 18 + (r() - 0.5) * 6 + slubRow;
      const o = (y * S + x) * 4;
      d[o] = Math.max(0, Math.min(255, br + delta));
      d[o + 1] = Math.max(0, Math.min(255, bg + delta));
      d[o + 2] = Math.max(0, Math.min(255, bb + delta));
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = toSrgbTexture(c, maxAnisotropy);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 1);
  return tex;
};

const drawCenterPressEmblem = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  strokeCol: string,
  alpha = 1
): void => {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = Math.max(2, size * 0.055);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const w = size * 0.78;
  const h = size;
  const ox = cx - w * 0.5;
  const oy = cy - h * 0.5;

  const drawBox = (x: number, y: number, bw: number, bh: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + bw - r, y);
    ctx.quadraticCurveTo(x + bw, y, x + bw, y + r);
    ctx.lineTo(x + bw, y + bh - r);
    ctx.quadraticCurveTo(x + bw, y + bh, x + bw - r, y + bh);
    ctx.lineTo(x + r, y + bh);
    ctx.quadraticCurveTo(x, y + bh, x, y + bh - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.stroke();
  };

  drawBox(ox, oy, w, h, w * 0.32);
  drawBox(ox + w * 0.16, oy + h * 0.13, w * 0.68, h * 0.74, w * 0.22);
  ctx.beginPath();
  ctx.moveTo(ox + w * 0.24, oy + h * 0.33);
  ctx.lineTo(ox + w * 0.76, oy + h * 0.33);
  ctx.lineTo(ox + w * 0.24, oy + h * 0.67);
  ctx.lineTo(ox + w * 0.76, oy + h * 0.67);
  ctx.stroke();
  ctx.restore();
};

interface SharedPaperTextures {
  readonly endpaper: THREE.CanvasTexture;
  readonly leftPastedown: THREE.CanvasTexture;
  readonly rightPastedown: THREE.CanvasTexture;
  readonly pageEdges: THREE.CanvasTexture;
}

let cachedSharedPaperTextures: SharedPaperTextures | null = null;

const getSharedPaperTextures = (maxAnisotropy: number): SharedPaperTextures => {
  if (cachedSharedPaperTextures) return cachedSharedPaperTextures;

  // Dense archival engraved endpaper (64x64 exact divisor of 1024 -> zero wrap seam!)
  const [endC, endCtx] = makeCanvas(1024, 1024);
  paintEngravedEndpaper(endCtx, 1024, 1024, 64, 64, "#e4e2dc", "#323330");
  const endpaper = toSrgbTexture(endC, maxAnisotropy);
  endpaper.wrapS = THREE.RepeatWrapping;
  endpaper.wrapT = THREE.RepeatWrapping;
  endpaper.repeat.set(1, 1.44);

  const leftPastedown = paintBoardPastedownTexture("left", maxAnisotropy);
  const rightPastedown = paintBoardPastedownTexture("right", maxAnisotropy);

  // Crisp, mip-safe multi-frequency striated archival rag-paper edges (y = 0 maps to uvV = 1 bottom near board
  // because Three.js CanvasTexture uses flipY = true; y = 512 maps to uvV = 0 top reading sheet!).
  // Multi-scale sheet & 16-leaf signature bands stay crisp even under mipmapping on splayed fore-edge cliffs!
  const [edgeC, edgeCtx] = makeCanvas(1024, 512);
  edgeCtx.fillStyle = "#ece9e1";
  edgeCtx.fillRect(0, 0, 1024, 512);
  const er = mulberry32(99);
  for (let y = 0; y < 512; y += 1) {
    // Low-frequency signature bundle modulation (period ~28px) + mid-frequency leaf groups (period ~7px) + crisp individual sheets
    const sigPhase = (y % 28) / 28;
    const sigWave = Math.sin(sigPhase * Math.PI) * 14 - 7;
    const grpPhase = (y % 7) / 7;
    const grpWave = grpPhase < 0.45 ? 9 : -11;
    const sheetTick = y % 3 === 0 ? -12 : y % 3 === 1 ? 6 : 0;
    const jitter = (er() - 0.5) * 10;
    const base = Math.max(176, Math.min(248, Math.round(226 + sigWave + grpWave + sheetTick + jitter)));
    edgeCtx.fillStyle = `rgb(${base}, ${base - 2}, ${base - 6})`;
    edgeCtx.fillRect(0, y, 1024, 1);

    // Distinct Smyth-sewn folded signature shadow grooves (visible clearly on fore-edge & tail!)
    if (y % 28 === 0 || y % 28 === 1) {
      edgeCtx.fillStyle = `rgba(68, 62, 52, ${y % 28 === 0 ? 0.34 : 0.16})`;
      edgeCtx.fillRect(0, y, 1024, 1);
    } else if (y % 7 === 0) {
      edgeCtx.fillStyle = `rgba(82, 76, 65, ${0.14 + er() * 0.08})`;
      edgeCtx.fillRect(0, y, 1024, 1);
    }
  }
  for (let i = 0; i < 420; i += 1) {
    edgeCtx.fillStyle = i % 2 === 0 ? "rgba(255,254,250,0.08)" : "rgba(62,56,48,0.06)";
    edgeCtx.fillRect(er() * 1024, er() * 512, 36 + er() * 120, 2);
  }
  const edgeAo = edgeCtx.createLinearGradient(0, 0, 0, 512);
  edgeAo.addColorStop(0, "rgba(24, 22, 18, 0.28)");
  edgeAo.addColorStop(0.22, "rgba(38, 35, 30, 0.06)");
  edgeAo.addColorStop(1, "rgba(0, 0, 0, 0)");
  edgeCtx.fillStyle = edgeAo;
  edgeCtx.fillRect(0, 0, 1024, 512);
  const pageEdges = toSrgbTexture(edgeC, maxAnisotropy);
  pageEdges.wrapS = THREE.RepeatWrapping;
  pageEdges.wrapT = THREE.ClampToEdgeWrapping;

  cachedSharedPaperTextures = { endpaper, leftPastedown, rightPastedown, pageEdges };
  return cachedSharedPaperTextures;
};

/**
 * Paints the unified 1920x1600 hardcover atlas (diffuse, customBump, foil, gloss)
 * matching src/press/c/press_book.c's exact UV layout, plus endpaper & open-book
 * edge maps.
 */
export const createBookAtlasTextures = (
  volume: VolumeDefinition,
  maxAnisotropy = 8
): BookAtlasTextures => {
  const { theme } = volume;

  const [diffC, diffCtx] = makeCanvas(ATLAS_W, ATLAS_H);
  const [bumpC, bumpCtx] = makeCanvas(ATLAS_W, ATLAS_H);
  const [foilC, foilCtx] = makeCanvas(ATLAS_W, ATLAS_H);
  const [glossC, glossCtx] = makeCanvas(ATLAS_W, ATLAS_H);

  // Neutral initial fills
  diffCtx.fillStyle = theme.paper;
  diffCtx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  diffCtx.fillStyle = theme.cloth;
  diffCtx.fillRect(0, WRAP_TOP, ATLAS_W, ATLAS_H - WRAP_TOP);

  bumpCtx.fillStyle = "#808080";
  bumpCtx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  foilCtx.fillStyle = "#000000";
  foilCtx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  glossCtx.fillStyle = "#000000";
  glossCtx.fillRect(0, 0, ATLAS_W, ATLAS_H);

  // Atlas top band: foil palette tile + stitched endband swatch
  paintFoilTile(diffCtx, theme.foil);
  paintEndbandSwatch(diffCtx, theme.headband);

  // Back cover, continuous front+spine wrap, and spine typography
  paintBackCover(diffCtx, volume);
  paintFrontAndSpineArtwork(
    diffCtx,
    foilCtx,
    bumpCtx,
    glossCtx,
    volume,
    FRONT_LEFT,
    COVER_TOP,
    COVER_W,
    COVER_H,
    true
  );
  paintSpineTypography(diffCtx, foilCtx, bumpCtx, volume);

  const sharedPaper = getSharedPaperTextures(maxAnisotropy);
  const { endpaper, leftPastedown, rightPastedown, pageEdges } = sharedPaper;
  const boardCloth = paintBoardClothTexture(volume, maxAnisotropy);

  // Braided diagonal silk-thread Kapitalband (headband / tailband) for open-book spine hollow
  const [bandC, bandCtx] = makeCanvas(512, 128);
  const sw = 16;
  for (let x = 0; x < 512; x += sw) {
    const colA = Math.floor(x / sw) % 2 === 0 ? theme.headband[0] : theme.headband[1];
    bandCtx.fillStyle = colA;
    bandCtx.fillRect(x, 0, sw, 128);
    bandCtx.strokeStyle = "rgba(0, 0, 0, 0.24)";
    bandCtx.lineWidth = 2;
    for (let y = -16; y < 144; y += 10) {
      bandCtx.beginPath();
      bandCtx.moveTo(x, y);
      bandCtx.lineTo(x + sw, y + 8);
      bandCtx.stroke();
    }
    bandCtx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    bandCtx.lineWidth = 1.4;
    for (let y = -12; y < 144; y += 10) {
      bandCtx.beginPath();
      bandCtx.moveTo(x, y);
      bandCtx.lineTo(x + sw, y + 8);
      bandCtx.stroke();
    }
  }
  const beadGrad = bandCtx.createLinearGradient(0, 0, 0, 128);
  beadGrad.addColorStop(0, "rgba(0,0,0,0.28)");
  beadGrad.addColorStop(0.28, "rgba(255,255,255,0.12)");
  beadGrad.addColorStop(0.72, "rgba(0,0,0,0.06)");
  beadGrad.addColorStop(1, "rgba(0,0,0,0.34)");
  bandCtx.fillStyle = beadGrad;
  bandCtx.fillRect(0, 0, 512, 128);

  const diffuse = toAtlasTexture(diffC, maxAnisotropy);
  const customBump = toAtlasTexture(bumpC, maxAnisotropy);
  const foil = toAtlasTexture(foilC, maxAnisotropy);
  const gloss = toAtlasTexture(glossC, maxAnisotropy);
  const headband = toSrgbTexture(bandC, maxAnisotropy);

  // Asynchronously composite museum-grade full-bleed fine-art covers across all illustrated volumes
  const fineArtCfg = FINE_ART_COVER_CONFIG[volume.slug];
  if (typeof Image !== "undefined" && fineArtCfg) {
    const rawBase =
      (typeof document !== "undefined" ? (document.body?.dataset?.pressAssets ?? document.body?.dataset?.pressCatalogue) : undefined) ??
      "/press/";
    const cleanBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
    const artUrl = `${cleanBase}press-art/cover-${volume.slug}.jpg`;

    const img = new Image();
    img.decoding = "async";
    img.addEventListener(
      "load",
      () => {
        if (img.naturalWidth === 0 || img.naturalHeight === 0) return;

        const frontBleedX = FRONT_LEFT - 24;
        const frontBleedW = ATLAS_W - frontBleedX;
        const wrapY = WRAP_TOP;
        const wrapH = ATLAS_H - WRAP_TOP;
        const spineBleedX = SPINE_LEFT - 24;
        const spineBleedW = frontBleedX - spineBleedX;

        // Compute object-fit: cover source crop for the front cover bleed box
        const boxAspect = frontBleedW / wrapH;
        const imgAspect = img.naturalWidth / img.naturalHeight;
        let sx = 0;
        let sy = 0;
        let sw = img.naturalWidth;
        let sh = img.naturalHeight;
        if (imgAspect > boxAspect) {
          sw = img.naturalHeight * boxAspect;
          sx = (img.naturalWidth - sw) * 0.5;
        } else {
          sh = img.naturalWidth / boxAspect;
          sy = (img.naturalHeight - sh) * 0.5;
        }

        // 1. Draw full-bleed artwork onto front cover + rolled fore-edge/head/tail turn-in
        diffCtx.save();
        diffCtx.beginPath();
        diffCtx.rect(frontBleedX, wrapY, frontBleedW, wrapH);
        diffCtx.clip();
        diffCtx.drawImage(img, sx, sy, sw, sh, frontBleedX, wrapY, frontBleedW, wrapH);
        diffCtx.restore();

        // 2. Seamlessly mirror-wrap the cover artwork onto the spine AND full back cover
        // so both front and back outer rolled turn-ins wrap real printed sky/landscape artwork when opened!
        diffCtx.save();
        diffCtx.beginPath();
        diffCtx.rect(0, wrapY, frontBleedX, wrapH);
        diffCtx.clip();
        diffCtx.translate(frontBleedX, 0);
        diffCtx.scale(-1, 1);
        diffCtx.drawImage(img, sx, sy, sw, sh, 0, wrapY, frontBleedW, wrapH);
        // Extend mirrored tail cleanly to x = 0 across the back fore-edge bleed
        diffCtx.translate(frontBleedW * 2, 0);
        diffCtx.scale(-1, 1);
        diffCtx.drawImage(img, sx, sy, sw, sh, 0, wrapY, frontBleedW, wrapH);
        diffCtx.restore();

        // 2b. Re-stamp legible editorial back-cover blurb in the calm upper zone
        diffCtx.save();
        const backTextCol = fineArtCfg.lightTop ? (fineArtCfg.markInk ?? "#181916") : "#f5eedc";
        if (!fineArtCfg.lightTop && fineArtCfg.glazeRgb) {
          const backGlaze = diffCtx.createLinearGradient(0, COVER_TOP, 0, COVER_TOP + 520);
          backGlaze.addColorStop(0, `rgba(${fineArtCfg.glazeRgb}, 0.44)`);
          backGlaze.addColorStop(0.75, `rgba(${fineArtCfg.glazeRgb}, 0.22)`);
          backGlaze.addColorStop(1, `rgba(${fineArtCfg.glazeRgb}, 0)`);
          diffCtx.fillStyle = backGlaze;
          diffCtx.fillRect(0, wrapY, spineBleedX, 560);
        }
        diffCtx.fillStyle = backTextCol;
        diffCtx.textAlign = "left";
        diffCtx.font = `400 18px ${MONO}`;
        diffCtx.globalAlpha = 0.78;
        diffCtx.fillText(
          `[ ${volume.spine.eyebrow.toUpperCase()} · EDITION ${volume.editionYear} ]`,
          BACK_LEFT + 92,
          COVER_TOP + 132
        );
        diffCtx.globalAlpha = 0.94;
        diffCtx.font = `400 32px ${SERIF}`;
        const afterDescY = drawWrappedLines(
          diffCtx,
          volume.description,
          BACK_LEFT + 92,
          COVER_TOP + 206,
          BACK_RIGHT - BACK_LEFT - 184,
          44
        );
        diffCtx.font = `400 22px ${SANS}`;
        diffCtx.globalAlpha = 0.8;
        drawWrappedLines(
          diffCtx,
          volume.aboutAuthor,
          BACK_LEFT + 92,
          afterDescY + 26,
          BACK_RIGHT - BACK_LEFT - 184,
          33
        );
        diffCtx.restore();

        // 3. Extract physically aligned gold/copper foil mask, spot gloss, and tactile relief bump
        const regionX = 0;
        const regionW = ATLAS_W;
        const srcData = diffCtx.getImageData(regionX, wrapY, regionW, wrapH);
        const sPx = srcData.data;

        const foilImg = foilCtx.createImageData(regionW, wrapH);
        const glossImg = glossCtx.createImageData(regionW, wrapH);
        const bumpImg = bumpCtx.createImageData(regionW, wrapH);
        const fPx = foilImg.data;
        const gPx = glossImg.data;
        const bPx = bumpImg.data;
        const isLightTop = fineArtCfg.lightTop;

        for (let i = 0; i < sPx.length; i += 4) {
          const r = sPx[i]!;
          const g = sPx[i + 1]!;
          const b = sPx[i + 2]!;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const warmth = r - b;

          // Gold/copper/ochre metallic highlights -> foil & specular gloss
          let foilVal = 0;
          if (isLightTop) {
            if (r > 142 && g > 106 && warmth > 36 && lum > 90 && lum < 228) {
              foilVal = Math.min(255, Math.round((warmth - 34) * 3.1));
            }
          } else {
            if (r > 146 && g > 102 && warmth > 34 && lum > 95) {
              foilVal = Math.min(255, Math.round((warmth - 32) * 3.3));
            }
          }

          fPx[i] = foilVal;
          fPx[i + 1] = foilVal;
          fPx[i + 2] = foilVal;
          fPx[i + 3] = 255;

          const glossVal = isLightTop
            ? Math.min(255, Math.round(foilVal * 0.85))
            : Math.min(255, Math.round(foilVal * 0.9 + (lum > 145 ? 24 : 0)));
          gPx[i] = glossVal;
          gPx[i + 1] = glossVal;
          gPx[i + 2] = glossVal;
          gPx[i + 3] = 255;

          const bumpVal = isLightTop
            ? Math.max(82, Math.min(176, Math.round(112 + (lum / 255) * 38)))
            : Math.max(94, Math.min(166, Math.round(120 + (lum / 255) * 24)));
          bPx[i] = bumpVal;
          bPx[i + 1] = bumpVal;
          bPx[i + 2] = bumpVal;
          bPx[i + 3] = 255;
        }

        foilCtx.putImageData(foilImg, regionX, wrapY);
        glossCtx.putImageData(glossImg, regionX, wrapY);
        bumpCtx.putImageData(bumpImg, regionX, wrapY);

        // 4. Stamp crisp editorial front-cover typography in the calm upper 38% zone
        if (isLightTop) {
          const darkInk = fineArtCfg.markInk ?? "#181916";
          diffCtx.save();
          diffCtx.fillStyle = darkInk;
          diffCtx.textAlign = "left";
          diffCtx.textBaseline = "alphabetic";
          diffCtx.font = `400 28px ${SERIF}`;
          diffCtx.fillText(volume.author, FRONT_LEFT + 62, COVER_TOP + 104);
          diffCtx.fillRect(FRONT_LEFT + 62, COVER_TOP + 124, 34, 2);
          diffCtx.font = `400 56px ${SERIF}`;
          drawWrappedLines(diffCtx, volume.title, FRONT_LEFT + 62, COVER_TOP + 188, COVER_W * 0.64, 60);
          diffCtx.restore();

          bumpCtx.save();
          bumpCtx.fillStyle = "#181818";
          bumpCtx.textAlign = "left";
          bumpCtx.textBaseline = "alphabetic";
          bumpCtx.font = `400 56px ${SERIF}`;
          drawWrappedLines(bumpCtx, volume.title, FRONT_LEFT + 62, COVER_TOP + 188, COVER_W * 0.64, 60);
          bumpCtx.restore();

          paintPublisherMark(
            diffCtx,
            FRONT_LEFT + COVER_W - 114,
            COVER_TOP + 38,
            66,
            darkInk,
            fineArtCfg.markBg ?? "#ede7d8"
          );
        } else {
          if (fineArtCfg.glazeRgb) {
            const topGlaze = diffCtx.createLinearGradient(0, COVER_TOP, 0, COVER_TOP + 340);
            topGlaze.addColorStop(0, `rgba(${fineArtCfg.glazeRgb}, 0.38)`);
            topGlaze.addColorStop(0.65, `rgba(${fineArtCfg.glazeRgb}, 0.16)`);
            topGlaze.addColorStop(1, `rgba(${fineArtCfg.glazeRgb}, 0)`);
            diffCtx.fillStyle = topGlaze;
            diffCtx.fillRect(FRONT_LEFT - 12, COVER_TOP - 24, COVER_W + 24, 364);
          }

          diffCtx.save();
          diffCtx.fillStyle = fineArtCfg.markInk ?? "#f7e6bf";
          diffCtx.textAlign = "left";
          diffCtx.textBaseline = "alphabetic";
          diffCtx.font = `400 28px ${SERIF}`;
          diffCtx.fillText(volume.author, FRONT_LEFT + 62, COVER_TOP + 104);
          diffCtx.fillRect(FRONT_LEFT + 62, COVER_TOP + 124, 34, 2);
          diffCtx.fillStyle = "#fcf3db";
          diffCtx.font = `400 56px ${SERIF}`;
          drawWrappedLines(diffCtx, volume.title, FRONT_LEFT + 62, COVER_TOP + 188, COVER_W * 0.66, 60);
          diffCtx.restore();

          const stampGold = (c: CanvasRenderingContext2D, col: string) => {
            c.save();
            c.fillStyle = col;
            c.textAlign = "left";
            c.textBaseline = "alphabetic";
            c.font = `400 28px ${SERIF}`;
            c.fillText(volume.author, FRONT_LEFT + 62, COVER_TOP + 104);
            c.fillRect(FRONT_LEFT + 62, COVER_TOP + 124, 34, 2);
            c.font = `400 56px ${SERIF}`;
            drawWrappedLines(c, volume.title, FRONT_LEFT + 62, COVER_TOP + 188, COVER_W * 0.66, 60);
            c.restore();
          };
          stampGold(foilCtx, "#ffffff");
          stampGold(glossCtx, "#ffffff");
          stampGold(bumpCtx, "#262626");

          paintPublisherMark(
            diffCtx,
            FRONT_LEFT + COVER_W - 112,
            COVER_TOP + 38,
            66,
            fineArtCfg.markInk ?? "#f7e6bf",
            fineArtCfg.markBg ?? volume.theme.cloth
          );
        }

        // 5. Re-stamp spine typography cleanly over the wrapped spine art
        paintSpineTypography(diffCtx, foilCtx, bumpCtx, volume);

        diffuse.needsUpdate = true;
        customBump.needsUpdate = true;
        foil.needsUpdate = true;
        gloss.needsUpdate = true;
      },
      { once: true }
    );
    img.src = artUrl;
  }

  return {
    diffuse,
    customBump,
    foil,
    gloss,
    endpaper,
    leftPastedown,
    rightPastedown,
    boardCloth,
    pageEdges,
    headband,
    dispose() {
      diffuse.dispose();
      customBump.dispose();
      foil.dispose();
      gloss.dispose();
      boardCloth.dispose();
      headband.dispose();
    }
  };
};

// Soft painterly backdrop plate per volume
export const generateBackdropDataUrl = (volume: VolumeDefinition): string => {
  const [canvas, ctx] = makeCanvas(1200, 900);
  const [cSkyTop, cSkyMid, cHorizon, cGround, cAccent] = volume.theme.backdropPalette;
  const rand = mulberry32(hashSlug(volume.slug) + 701);

  const grad = ctx.createLinearGradient(0, 0, 0, 900);
  grad.addColorStop(0, cSkyTop);
  grad.addColorStop(0.36, cSkyMid);
  grad.addColorStop(0.62, cHorizon);
  grad.addColorStop(1, cGround);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 900);

  if (volume.theme.coverMotif === "marbled") {
    const swatches = [cSkyTop, cSkyMid, cHorizon, cGround, cAccent, "#e8e3d5", "#2c332d"];
    ctx.save();
    ctx.filter = "blur(20px)";
    for (let i = 0; i < 240; i += 1) {
      const x = rand() * 1240 - 20;
      const y = rand() * 940 - 20;
      const w = 64 + rand() * 195;
      const h = 36 + rand() * 92;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rand() - 0.5) * 1.4);
      ctx.globalAlpha = 0.26 + rand() * 0.25;
      ctx.fillStyle = swatches[Math.floor(rand() * swatches.length)] ?? cSkyMid;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    ctx.save();
    ctx.filter = "blur(4px)";
    for (let i = 0; i < 360; i += 1) {
      const x = rand() * 1240 - 20;
      const y = rand() * 940 - 20;
      const w = 18 + rand() * 72;
      const h = 8 + rand() * 20;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rand() - 0.5) * 1.5);
      ctx.globalAlpha = 0.12 + rand() * 0.16;
      ctx.fillStyle = swatches[Math.floor(rand() * swatches.length)] ?? cSkyMid;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  } else {
    for (let c = 0; c < 42; c += 1) {
      const cx = rand() * 1200;
      const cy = 40 + rand() * 340;
      const rx = 120 + rand() * 260;
      const ry = 28 + rand() * 82;
      const cloud = ctx.createRadialGradient(cx, cy, 10, cx, cy, rx);
      cloud.addColorStop(0, "rgba(255, 246, 236, 0.28)");
      cloud.addColorStop(1, "rgba(255, 246, 236, 0)");
      ctx.fillStyle = cloud;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const layers = [
      { y: 410, amp: 85, color: cHorizon, alpha: 0.48, blur: 10 },
      { y: 520, amp: 95, color: cAccent, alpha: 0.42, blur: 7 },
      { y: 650, amp: 70, color: cGround, alpha: 0.68, blur: 4 },
      { y: 760, amp: 52, color: cGround, alpha: 0.92, blur: 2 }
    ];
    for (let li = 0; li < layers.length; li += 1) {
      const layer = layers[li]!;
      ctx.save();
      ctx.filter = `blur(${layer.blur}px)`;
      ctx.globalAlpha = layer.alpha;
      ctx.fillStyle = layer.color;
      ctx.beginPath();
      ctx.moveTo(0, 920);
      for (let x = -20; x <= 1220; x += 24) {
        const y =
          layer.y +
          Math.sin(x * 0.0045 + li * 2.1 + rand() * 0.03) * layer.amp +
          Math.cos(x * 0.011 - li * 1.3) * (layer.amp * 0.42);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(1220, 920);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.filter = "blur(9px)";
    for (let b = 0; b < 220; b += 1) {
      const x = rand() * 1200;
      const y = 460 + rand() * 440;
      ctx.save();
      ctx.globalAlpha = 0.14 + rand() * 0.16;
      ctx.fillStyle = b % 3 === 0 ? cAccent : b % 2 === 0 ? cSkyMid : cGround;
      ctx.translate(x, y);
      ctx.rotate((rand() - 0.5) * 0.6);
      ctx.beginPath();
      ctx.ellipse(0, 0, 32 + rand() * 58, 10 + rand() * 20, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  const vig = ctx.createRadialGradient(600, 450, 260, 600, 450, 760);
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, "rgba(18,16,14,0.22)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, 1200, 900);

  return canvas.toDataURL("image/jpeg", 0.88);
};

// 5 editorial Colophon studio photography plates (01-05) matching real hardcover specimen framing:
//  01: Overhead cover flat-lay on travertine stone
//  02: 3/4 oblique angled corner & thick striated page-block studio shot
//  03: Macro crop of upper cover typography, cloth grain & spine crease
//  04: Close-up macro of open interior spread (left page, spine valley, wrapped board edge)
//  05: Full overhead open-spread flat-lay on travertine stone
export const generateColophonPlates = (
  volume: VolumeDefinition,
  onPlateReady?: (plateIndex: number, dataUrl: string) => void
): readonly string[] => {
  const { theme } = volume;
  const fineArtCfg = FINE_ART_COVER_CONFIG[volume.slug];
  const S = 860;

  const paintTravertineBackdrop = (ctx: CanvasRenderingContext2D, w: number, h: number, seed: number) => {
    const r = mulberry32(seed);
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#b8b6b0");
    bg.addColorStop(0.5, "#a6a49e");
    bg.addColorStop(1, "#97958f");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    // Fine architectural concrete / travertine mineral grain
    for (let i = 0; i < 1600; i += 1) {
      const x = r() * w;
      const y = r() * h;
      const rad = 0.5 + r() * 2.1;
      ctx.fillStyle =
        i % 3 === 0
          ? "rgba(248, 246, 240, 0.2)"
          : i % 2 === 0
            ? "rgba(44, 42, 38, 0.14)"
            : "rgba(72, 70, 65, 0.1)";
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 42; i += 1) {
      const x = r() * w;
      const y = r() * h;
      ctx.fillStyle = i % 4 === 0 ? "rgba(240,238,232,0.18)" : "rgba(38, 36, 33, 0.24)";
      ctx.beginPath();
      ctx.ellipse(x, y, 1.5 + r() * 5.5, 1 + r() * 3.8, r() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    // Gentle softbox overhead vignette
    const vig = ctx.createRadialGradient(w * 0.48, h * 0.44, w * 0.16, w * 0.5, h * 0.5, w * 0.72);
    vig.addColorStop(0, "rgba(255,253,248,0.08)");
    vig.addColorStop(1, "rgba(20,18,16,0.16)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  };

  // Renders a crisp standalone front-cover canvas (reused by Plates 01, 02, and 03)
  const buildFrontCoverCanvas = (coverImg: HTMLImageElement | null): HTMLCanvasElement => {
    const cw = 640;
    const ch = 948;
    const [cc, ctx] = makeCanvas(cw, ch);
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(0, 0, cw, ch);

    if (coverImg && coverImg.naturalWidth > 0 && fineArtCfg) {
      const boxAspect = cw / ch;
      const imgAspect = coverImg.naturalWidth / coverImg.naturalHeight;
      let sx = 0;
      let sy = 0;
      let sw = coverImg.naturalWidth;
      let sh = coverImg.naturalHeight;
      if (imgAspect > boxAspect) {
        sw = coverImg.naturalHeight * boxAspect;
        sx = (coverImg.naturalWidth - sw) * 0.5;
      } else {
        sh = coverImg.naturalWidth / boxAspect;
        sy = (coverImg.naturalHeight - sh) * 0.5;
      }
      ctx.drawImage(coverImg, sx, sy, sw, sh, 0, 0, cw, ch);

      const scale = cw / COVER_W;
      if (fineArtCfg.lightTop) {
        const darkInk = fineArtCfg.markInk ?? "#181916";
        ctx.fillStyle = darkInk;
        ctx.font = `400 ${Math.round(28 * scale)}px ${SERIF}`;
        ctx.fillText(volume.author, 62 * scale, 104 * scale);
        ctx.fillRect(62 * scale, 124 * scale, 34 * scale, 2);
        ctx.font = `400 ${Math.round(56 * scale)}px ${SERIF}`;
        drawWrappedLines(ctx, volume.title, 62 * scale, 188 * scale, cw * 0.64, 60 * scale);
        paintPublisherMark(
          ctx,
          cw - 114 * scale,
          38 * scale,
          66 * scale,
          darkInk,
          fineArtCfg.markBg ?? "#ede7d8"
        );
      } else {
        if (fineArtCfg.glazeRgb) {
          const topGlaze = ctx.createLinearGradient(0, 0, 0, 260);
          topGlaze.addColorStop(0, `rgba(${fineArtCfg.glazeRgb}, 0.36)`);
          topGlaze.addColorStop(1, `rgba(${fineArtCfg.glazeRgb}, 0)`);
          ctx.fillStyle = topGlaze;
          ctx.fillRect(0, 0, cw, 260);
        }
        ctx.fillStyle = fineArtCfg.markInk ?? "#f7e6bf";
        ctx.font = `400 ${Math.round(28 * scale)}px ${SERIF}`;
        ctx.fillText(volume.author, 62 * scale, 104 * scale);
        ctx.fillRect(62 * scale, 124 * scale, 34 * scale, 2);
        ctx.fillStyle = "#fcf3db";
        ctx.font = `400 ${Math.round(56 * scale)}px ${SERIF}`;
        drawWrappedLines(ctx, volume.title, 62 * scale, 188 * scale, cw * 0.66, 60 * scale);
        paintPublisherMark(
          ctx,
          cw - 112 * scale,
          38 * scale,
          66 * scale,
          fineArtCfg.markInk ?? "#f7e6bf",
          fineArtCfg.markBg ?? theme.cloth
        );
      }
    } else {
      const [rawC, rawCtx] = makeCanvas(COVER_W, COVER_H);
      const [, d1] = makeCanvas(COVER_W, COVER_H);
      const [, d2] = makeCanvas(COVER_W, COVER_H);
      const [, d3] = makeCanvas(COVER_W, COVER_H);
      rawCtx.fillStyle = theme.cloth;
      rawCtx.fillRect(0, 0, COVER_W, COVER_H);
      paintFrontAndSpineArtwork(rawCtx, d1, d2, d3, volume, 0, 0, COVER_W, COVER_H, false);
      ctx.drawImage(rawC, 0, 0, cw, ch);
    }

    // Subtle woven cloth texture overlay
    ctx.save();
    ctx.globalAlpha = 0.055;
    for (let y = 0; y < ch; y += 3) {
      ctx.fillStyle = y % 6 === 0 ? "#ffffff" : "#000000";
      ctx.fillRect(0, y, cw, 1);
    }
    for (let x = 0; x < cw; x += 3) {
      ctx.fillStyle = x % 6 === 0 ? "#ffffff" : "#000000";
      ctx.fillRect(x, 0, 1, ch);
    }
    ctx.restore();

    // Pressed French-joint spine groove along left edge
    const jointGrad = ctx.createLinearGradient(0, 0, 38, 0);
    jointGrad.addColorStop(0, "rgba(0,0,0,0.28)");
    jointGrad.addColorStop(0.32, "rgba(255,255,255,0.09)");
    jointGrad.addColorStop(0.55, "rgba(0,0,0,0.34)");
    jointGrad.addColorStop(0.75, "rgba(255,255,255,0.14)");
    jointGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = jointGrad;
    ctx.fillRect(0, 0, 38, ch);

    return cc;
  };

  // Plate 01: Full overhead cover flat-lay on travertine stone
  const renderPlate01 = (coverCanvas: HTMLCanvasElement): string => {
    const [c, ctx] = makeCanvas(S, S);
    paintTravertineBackdrop(ctx, S, S, hashSlug(volume.slug) + 41);
    const bh = 708;
    const bw = Math.round(bh * (15.88 / 23.5));
    const bx = Math.round((S - bw) * 0.5);
    const by = Math.round((S - bh) * 0.5);

    ctx.save();
    ctx.shadowColor = "rgba(18, 16, 14, 0.36)";
    ctx.shadowBlur = 46;
    ctx.shadowOffsetX = -18;
    ctx.shadowOffsetY = 26;
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(bx, by, bw, bh);
    ctx.restore();

    ctx.drawImage(coverCanvas, bx, by, bw, bh);

    // Subtle raking studio sheen across board
    const sheen = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
    sheen.addColorStop(0, "rgba(255,255,255,0.09)");
    sheen.addColorStop(0.46, "rgba(255,255,255,0)");
    sheen.addColorStop(1, "rgba(0,0,0,0.14)");
    ctx.fillStyle = sheen;
    ctx.fillRect(bx, by, bw, bh);
    return c.toDataURL("image/jpeg", 0.88);
  };

  // Plate 02: 3/4 oblique angled hardcover corner + thick striated page-block macro on stone
  const renderPlate02 = (coverCanvas: HTMLCanvasElement): string => {
    const [c, ctx] = makeCanvas(S, S);
    paintTravertineBackdrop(ctx, S, S, hashSlug(volume.slug) + 89);

    // Oblique tabletop coordinate frame: book resting diagonally, lower-right corner & bottom page block in focus!
    const ox = 290;
    const oy = 635;
    // Right-edge vector u (up-right along bottom edge), up-left vector v (along fore-edge)
    const ux = 450;
    const uy = -148;
    const vx = -335;
    const vy = -540;
    const thickY = 128; // visual book thickness downward

    // Grounded soft shadow under tilted hardcover
    ctx.save();
    ctx.filter = "blur(26px)";
    ctx.fillStyle = "rgba(16, 14, 12, 0.36)";
    ctx.beginPath();
    ctx.moveTo(ox - 28, oy + thickY + 18);
    ctx.lineTo(ox + ux + 10, oy + uy + thickY + 26);
    ctx.lineTo(ox + ux + vx + 22, oy + uy + vy + thickY + 22);
    ctx.lineTo(ox + vx - 28, oy + vy + thickY + 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Bottom back board overhang (base lip sitting on stone)
    ctx.fillStyle = theme.cloth;
    ctx.beginPath();
    ctx.moveTo(ox, oy + thickY - 12);
    ctx.lineTo(ox + ux, oy + uy + thickY - 12);
    ctx.lineTo(ox + ux, oy + uy + thickY);
    ctx.lineTo(ox, oy + thickY);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(ox, oy + thickY - 12);
    ctx.lineTo(ox + vx, oy + vy + thickY - 12);
    ctx.lineTo(ox + vx, oy + vy + thickY);
    ctx.lineTo(ox, oy + thickY);
    ctx.closePath();
    ctx.fill();

    // Recessed thick striated white rag page block (bottom edge facing lower-right)
    const inset = 0.025;
    const bx0 = ox + ux * inset + vx * inset;
    const by0 = oy + uy * inset + vy * inset;
    const bx1 = ox + ux * (1 - inset) + vx * inset;
    const by1 = oy + uy * (1 - inset) + vy * inset;
    const pr = mulberry32(hashSlug(volume.slug) + 147);

    // Draw 38 striated leaf layers on bottom edge
    const blockTop = 14;
    const blockBot = thickY - 14;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx0, by0 + blockTop);
    ctx.lineTo(bx1, by1 + blockTop);
    ctx.lineTo(bx1, by1 + blockBot);
    ctx.lineTo(bx0, by0 + blockBot);
    ctx.closePath();
    ctx.fillStyle = "#e6e2d8";
    ctx.fill();
    ctx.clip();
    for (let t = 0; t <= 1; t += 1 / 46) {
      const dy = blockTop + (blockBot - blockTop) * t;
      const shade = Math.round(212 + Math.sin(t * 24) * 14 + (pr() - 0.5) * 14);
      ctx.strokeStyle = `rgb(${shade}, ${shade - 2}, ${shade - 5})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(bx0, by0 + dy);
      ctx.lineTo(bx1, by1 + dy);
      ctx.stroke();
    }
    const edgeShade = ctx.createLinearGradient(bx0, by0, bx1, by1);
    edgeShade.addColorStop(0, "rgba(25,22,18,0.18)");
    edgeShade.addColorStop(0.5, "rgba(255,255,255,0.06)");
    edgeShade.addColorStop(1, "rgba(20,18,16,0.22)");
    ctx.fillStyle = edgeShade;
    ctx.fillRect(0, 0, S, S);
    ctx.restore();

    // Left-facing fore-edge (recessed striated white page block)
    const lx1 = ox + vx * (1 - inset) + ux * inset;
    const ly1 = oy + vy * (1 - inset) + uy * inset;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx0, by0 + blockTop);
    ctx.lineTo(lx1, ly1 + blockTop);
    ctx.lineTo(lx1, ly1 + blockBot);
    ctx.lineTo(bx0, by0 + blockBot);
    ctx.closePath();
    ctx.fillStyle = "#cdc9bf";
    ctx.fill();
    ctx.clip();
    for (let t = 0; t <= 1; t += 1 / 46) {
      const dy = blockTop + (blockBot - blockTop) * t;
      const shade = Math.round(186 + Math.sin(t * 24) * 12 + (pr() - 0.5) * 12);
      ctx.strokeStyle = `rgb(${shade}, ${shade - 2}, ${shade - 5})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(bx0, by0 + dy);
      ctx.lineTo(lx1, ly1 + dy);
      ctx.stroke();
    }
    ctx.restore();

    // Upper front board thickness rim
    ctx.fillStyle = theme.cloth;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + ux, oy + uy);
    ctx.lineTo(ox + ux, oy + uy + 15);
    ctx.lineTo(ox, oy + 15);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + vx, oy + vy);
    ctx.lineTo(ox + vx, oy + vy + 15);
    ctx.lineTo(ox, oy + 15);
    ctx.closePath();
    ctx.fill();

    // Affine-projected real front cover artwork onto the angled top face!
    // Map cover (0, ch) -> (ox, oy), (cw, ch) -> (ox + ux, oy + uy), (0, 0) -> (ox + vx, oy + vy)
    const cw = coverCanvas.width;
    const ch = coverCanvas.height;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + ux, oy + uy);
    ctx.lineTo(ox + ux + vx, oy + uy + vy);
    ctx.lineTo(ox + vx, oy + vy);
    ctx.closePath();
    ctx.clip();
    // x' = a*x + c*y + e, y' = b*x + d*y + f
    // (0,0) -> ox+vx, oy+vy; (cw,0) -> +ux,+uy; (0,ch) -> -vx,-vy
    ctx.transform(ux / cw, uy / cw, -vx / ch, -vy / ch, ox + vx, oy + vy);
    ctx.drawImage(coverCanvas, 0, 0, cw, ch);
    // Subtle grazing light across oblique cover surface
    const topLight = ctx.createLinearGradient(0, 0, cw, ch);
    topLight.addColorStop(0, "rgba(255,253,248,0.14)");
    topLight.addColorStop(0.5, "rgba(255,255,255,0)");
    topLight.addColorStop(1, "rgba(16,14,12,0.14)");
    ctx.fillStyle = topLight;
    ctx.fillRect(0, 0, cw, ch);
    ctx.restore();

    return c.toDataURL("image/jpeg", 0.88);
  };

  // Plate 03: Tight macro close-up of upper-left cover typography, French joint & artwork on stone
  const renderPlate03 = (coverCanvas: HTMLCanvasElement): string => {
    const [c, ctx] = makeCanvas(S, S);
    paintTravertineBackdrop(ctx, S, S, hashSlug(volume.slug) + 173);

    const bx = 92;
    const by = 68;
    const bw = 920;
    const bh = 1360;

    ctx.save();
    ctx.shadowColor = "rgba(18, 16, 14, 0.34)";
    ctx.shadowBlur = 42;
    ctx.shadowOffsetX = -22;
    ctx.shadowOffsetY = 22;
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(bx, by, bw, bh);
    ctx.restore();

    ctx.drawImage(coverCanvas, bx, by, bw, bh);

    // Extra crisp raking cloth sheen on macro crop
    const raking = ctx.createLinearGradient(bx, by, bx + 420, by + 620);
    raking.addColorStop(0, "rgba(255,255,255,0.12)");
    raking.addColorStop(0.32, "rgba(255,255,255,0)");
    raking.addColorStop(1, "rgba(0,0,0,0.1)");
    ctx.fillStyle = raking;
    ctx.fillRect(bx, by, bw, bh);

    return c.toDataURL("image/jpeg", 0.88);
  };

  // Pick a rich interior spread (preferring diagram or chapter prose!) for Plates 04 & 05
  const pickSpecimenSpread = () => {
    const diag = volume.spreads.find(
      (s, i) => i >= 3 && (s.left.kind === "diagram" || s.right.kind === "diagram")
    );
    if (diag) return diag;
    const rich = volume.spreads.find(
      (s, i) => i >= 4 && s.left.kind === "chapter" && s.right.kind === "chapter"
    );
    return rich ?? volume.spreads[Math.min(5, volume.spreads.length - 1)]!;
  };

  const renderOpenSpreadBase = (
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    totalW: number,
    totalH: number,
    leftCanvas: HTMLCanvasElement,
    rightCanvas: HTMLCanvasElement
  ) => {
    const boardPadX = Math.round(totalW * 0.028);
    const boardPadY = Math.round(totalH * 0.024);
    const halfW = (totalW - boardPadX * 2) * 0.5;
    const pageH = totalH - boardPadY * 2;
    const spineX = ox + totalW * 0.5;

    // Grounded soft shadow under open book on stone
    ctx.save();
    ctx.shadowColor = "rgba(16, 14, 12, 0.34)";
    ctx.shadowBlur = 36;
    ctx.shadowOffsetX = -10;
    ctx.shadowOffsetY = 20;
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(ox, oy, totalW, totalH);
    ctx.restore();

    // Engraved ZP endpaper margin framed cleanly inside the dark cloth turn-in bezel
    const rim = Math.max(4, Math.round(boardPadX * 0.36));
    ctx.save();
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(ox, oy, totalW, totalH);
    ctx.beginPath();
    ctx.rect(ox + rim, oy + rim, totalW - rim * 2, totalH - rim * 2);
    ctx.clip();
    const endTile = getEngravedEndpaperTile(30, 38, "#e2e0da", "#363734");
    const pat = ctx.createPattern(endTile, "repeat");
    ctx.fillStyle = pat ?? "#e2e0da";
    ctx.fillRect(ox + rim, oy + rim, totalW - rim * 2, totalH - rim * 2);
    ctx.restore();

    // Subtle striated fore-edge paper lips along left & right outer page block
    const lipW = Math.max(8, Math.round(boardPadX * 0.56));
    ctx.fillStyle = "#d9d6ce";
    ctx.fillRect(ox + boardPadX - lipW, oy + boardPadY, lipW, pageH);
    ctx.fillRect(ox + totalW - boardPadX, oy + boardPadY, lipW, pageH);
    for (let x = 0; x < lipW; x += 2) {
      ctx.fillStyle = x % 4 === 0 ? "rgba(60,55,48,0.16)" : "rgba(255,255,255,0.22)";
      ctx.fillRect(ox + boardPadX - lipW + x, oy + boardPadY, 1, pageH);
      ctx.fillRect(ox + totalW - boardPadX + x, oy + boardPadY, 1, pageH);
    }

    // Left & right real rendered serif pages
    ctx.drawImage(leftCanvas, ox + boardPadX, oy + boardPadY, halfW, pageH);
    ctx.drawImage(rightCanvas, spineX, oy + boardPadY, halfW, pageH);

    // Authentic 3D Smyth-sewn gull-wing spine valley & directional daylight roll-off across both pages!
    const gutterSpan = halfW * 0.34;
    const leftGrad = ctx.createLinearGradient(spineX - gutterSpan, 0, spineX, 0);
    leftGrad.addColorStop(0, "rgba(0,0,0,0)");
    leftGrad.addColorStop(0.55, "rgba(32,28,24,0.08)");
    leftGrad.addColorStop(0.86, "rgba(20,18,15,0.24)");
    leftGrad.addColorStop(1, "rgba(12,10,8,0.46)");
    ctx.fillStyle = leftGrad;
    ctx.fillRect(spineX - gutterSpan, oy + boardPadY, gutterSpan, pageH);

    const rightGrad = ctx.createLinearGradient(spineX, 0, spineX + gutterSpan, 0);
    rightGrad.addColorStop(0, "rgba(12,10,8,0.44)");
    rightGrad.addColorStop(0.16, "rgba(20,18,15,0.20)");
    rightGrad.addColorStop(0.5, "rgba(32,28,24,0.05)");
    rightGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rightGrad;
    ctx.fillRect(spineX, oy + boardPadY, gutterSpan, pageH);

    // Subtle sunlit arch highlight on left & right page crests
    const rightCrest = ctx.createLinearGradient(spineX, 0, spineX + halfW, 0);
    rightCrest.addColorStop(0, "rgba(255,255,255,0)");
    rightCrest.addColorStop(0.32, "rgba(255,253,248,0.08)");
    rightCrest.addColorStop(1, "rgba(30,26,22,0.05)");
    ctx.fillStyle = rightCrest;
    ctx.fillRect(spineX, oy + boardPadY, halfW, pageH);

    // Braided headband & tailband peek right at the spine notch
    const bandW = Math.max(12, Math.round(boardPadX * 0.8));
    for (let bx = -bandW * 0.5; bx < bandW * 0.5; bx += 4) {
      ctx.fillStyle = Math.floor((bx + bandW) / 4) % 2 === 0 ? theme.headband[0] : theme.headband[1];
      ctx.fillRect(spineX + bx, oy + boardPadY - 6, 4, 6);
      ctx.fillRect(spineX + bx, oy + boardPadY + pageH, 4, 6);
    }
  };

  const specSpread = pickSpecimenSpread();
  const leftSpreadTex = paintSpreadPageTexture(volume, specSpread.left, "left", "none", undefined, 1);
  const rightSpreadTex = paintSpreadPageTexture(volume, specSpread.right, "right", "none", undefined, 1);
  const leftSpreadCanvas = leftSpreadTex.image as HTMLCanvasElement;
  const rightSpreadCanvas = rightSpreadTex.image as HTMLCanvasElement;

  // Plate 04: Close-up open-spread photograph (left page, spine valley & edge of right page on travertine stone!)
  const renderPlate04 = (): string => {
    const [c, ctx] = makeCanvas(S, S);
    paintTravertineBackdrop(ctx, S, S, hashSlug(volume.slug) + 211);
    renderOpenSpreadBase(ctx, 56, 52, 1340, 756, leftSpreadCanvas, rightSpreadCanvas);
    return c.toDataURL("image/jpeg", 0.88);
  };

  // Plate 05: Full overhead open-spread flat-lay on travertine stone
  const renderPlate05 = (): string => {
    const [c, ctx] = makeCanvas(S, S);
    paintTravertineBackdrop(ctx, S, S, hashSlug(volume.slug) + 257);
    renderOpenSpreadBase(ctx, 48, 166, 764, 528, leftSpreadCanvas, rightSpreadCanvas);
    return c.toDataURL("image/jpeg", 0.88);
  };

  leftSpreadTex.dispose();
  rightSpreadTex.dispose();

  const initialCoverCanvas = buildFrontCoverCanvas(null);
  const plates: string[] = [
    renderPlate01(initialCoverCanvas),
    renderPlate02(initialCoverCanvas),
    renderPlate03(initialCoverCanvas),
    renderPlate04(),
    renderPlate05()
  ];

  // Upgrade Plates 01, 02, 03 seamlessly as soon as the real fine-art cover image loads
  if (typeof Image !== "undefined" && fineArtCfg && onPlateReady) {
    const rawBase =
      (typeof document !== "undefined" ? (document.body?.dataset?.pressAssets ?? document.body?.dataset?.pressCatalogue) : undefined) ??
      "/press/";
    const cleanBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
    const artUrl = `${cleanBase}press-art/cover-${volume.slug}.jpg`;
    const img = new Image();
    img.decoding = "async";
    img.addEventListener(
      "load",
      () => {
        if (img.naturalWidth > 0) {
          const fineCover = buildFrontCoverCanvas(img);
          onPlateReady(0, renderPlate01(fineCover));
          onPlateReady(1, renderPlate02(fineCover));
          onPlateReady(2, renderPlate03(fineCover));
        }
      },
      { once: true }
    );
    img.src = artUrl;
  }

  return plates;
};

const drawSpreadDiagram = (
  ctx: CanvasRenderingContext2D,
  kind: NonNullable<VolumeSpreadPage["diagramKind"]>,
  x: number,
  y: number,
  w: number,
  h: number,
  accent: string
): void => {
  ctx.save();
  ctx.strokeStyle = "#2b2723";
  ctx.fillStyle = "#2b2723";
  ctx.lineWidth = 2.2;
  ctx.strokeRect(x, y, w, h);

  const cx = x + w * 0.5;
  const cy = y + h * 0.55;

  if (kind === "surfaces") {
    ctx.beginPath();
    ctx.moveTo(x + 48, cy + 90);
    ctx.lineTo(x + w - 48, cy + 90);
    ctx.stroke();
    ctx.strokeStyle = "rgba(43,39,35,0.45)";
    ctx.beginPath();
    ctx.arc(cx, cy + 90, 145, Math.PI, 0);
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.ellipse(cx + 68, cy - 12, 34, 128, 0.45, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = `400 18px ${MONO}`;
    ctx.fillText("DIFFUSE BUCKRAM", x + 64, cy + 125);
    ctx.fillText("FOIL LOBE", cx + 78, cy - 125);
  } else if (kind === "geometry") {
    ctx.beginPath();
    ctx.moveTo(x + 48, cy + 70);
    ctx.quadraticCurveTo(x + w * 0.28, cy - 60, cx, cy + 88);
    ctx.quadraticCurveTo(x + w * 0.72, cy - 60, x + w - 48, cy + 70);
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(cx, cy - 95);
    ctx.lineTo(cx, cy + 120);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `400 18px ${MONO}`;
    ctx.fillText("SPINE GUTTER ARCH z(u) = A·sin(πu)^0.65", x + 56, cy + 145);
  } else if (kind === "interaction") {
    ctx.beginPath();
    ctx.arc(cx, cy, 120, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 74, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 150, cy);
    ctx.lineTo(cx + 150, cy);
    ctx.moveTo(cx, cy - 150);
    ctx.lineTo(cx, cy + 150);
    ctx.stroke();
    ctx.font = `400 18px ${MONO}`;
    ctx.fillText("2.4× SUB-CAMERA LOUPE PROJECTION", x + 56, y + h - 26);
  } else if (kind === "routing") {
    const nodes = [
      { label: "SHELF", nx: x + 115, ny: cy },
      { label: "DETAIL", nx: cx, ny: cy - 78 },
      { label: "SPREAD", nx: x + w - 115, ny: cy }
    ];
    ctx.beginPath();
    ctx.moveTo(nodes[0]!.nx, nodes[0]!.ny);
    ctx.lineTo(nodes[1]!.nx, nodes[1]!.ny);
    ctx.lineTo(nodes[2]!.nx, nodes[2]!.ny);
    ctx.lineTo(nodes[0]!.nx, nodes[0]!.ny);
    ctx.stroke();
    for (const node of nodes) {
      ctx.fillStyle = "#efe9db";
      ctx.beginPath();
      ctx.arc(node.nx, node.ny, 48, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.fillStyle = "#221e1a";
      ctx.font = `400 16px ${MONO}`;
      ctx.textAlign = "center";
      ctx.fillText(node.label, node.nx, node.ny + 6);
    }
    ctx.textAlign = "left";
  } else {
    const labels = [
      "THREE.JS BOOK STAGE",
      "SURFACE TOKENS (MORNING / NOON / NIGHT)",
      "SEMANTIC ASTRO HTML SHELL"
    ];
    labels.forEach((lbl, idx) => {
      const ly = y + 72 + idx * 96;
      ctx.fillStyle = idx === 1 ? "rgba(180, 152, 84, 0.16)" : "transparent";
      ctx.fillRect(x + 56, ly, w - 112, 62);
      ctx.strokeRect(x + 56, ly, w - 112, 62);
      ctx.fillStyle = "#221e1a";
      ctx.font = `400 17px ${MONO}`;
      ctx.fillText(lbl, x + 78, ly + 37);
    });
  }
  ctx.restore();
};

export const paintSpreadPageTexture = (
  volume: VolumeDefinition,
  page: VolumeSpreadPage,
  side: "left" | "right",
  highlighter: HighlighterColor,
  versoBleedKind?: VolumeSpreadPage["kind"],
  maxAnisotropy = 8
): THREE.CanvasTexture => {
  const W = 1408;
  const H = 2048;
  const [canvas, ctx] = makeCanvas(W, H);
  const { theme } = volume;

  // Whisper-thin binding-seam AO only; dynamic 3D vertex cavity AO handles live crease depth!
  const paintGutterShadow = (strength = 0.08) => {
    const span = 96;
    const gutterGrad =
      side === "left"
        ? ctx.createLinearGradient(W - span, 0, W, 0)
        : ctx.createLinearGradient(0, 0, span, 0);
    if (side === "left") {
      gutterGrad.addColorStop(0, "rgba(0,0,0,0)");
      gutterGrad.addColorStop(0.62, `rgba(38, 33, 27, ${strength * 0.24})`);
      gutterGrad.addColorStop(0.88, `rgba(28, 24, 19, ${strength * 0.65})`);
      gutterGrad.addColorStop(1, `rgba(18, 15, 12, ${strength})`);
    } else {
      gutterGrad.addColorStop(0, `rgba(18, 15, 12, ${strength})`);
      gutterGrad.addColorStop(0.12, `rgba(28, 24, 19, ${strength * 0.65})`);
      gutterGrad.addColorStop(0.38, `rgba(38, 33, 27, ${strength * 0.24})`);
      gutterGrad.addColorStop(1, "rgba(0,0,0,0)");
    }
    ctx.fillStyle = gutterGrad;
    ctx.fillRect(0, 0, W, H);
  };

  if (page.kind === "endpaper") {
    paintEngravedEndpaper(ctx, W, H, 68, 90, "#e4e2dc", "#323330");
    paintGutterShadow(0.24);
    return toSrgbTexture(canvas, maxAnisotropy);
  }

  // Bright crisp archival cotton-rag book stock (matches gallery-white studio print luminosity!)
  const paperPat = ctx.createPattern(getCottonPaperTile("#f3f1eb"), "repeat");
  ctx.fillStyle = paperPat ?? "#f3f1eb";
  ctx.fillRect(0, 0, W, H);

  // Whisper-thin outer edge tone
  const edgeGrad =
    side === "left"
      ? ctx.createLinearGradient(0, 0, 44, 0)
      : ctx.createLinearGradient(W - 44, 0, W, 0);
  edgeGrad.addColorStop(side === "left" ? 0 : 1, "rgba(56, 52, 44, 0.03)");
  edgeGrad.addColorStop(side === "left" ? 1 : 0, "rgba(0,0,0,0)");
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, W, H);

  paintGutterShadow(0.075);

  // Subtle authentic verso show-through from the reverse side of the physical sheet
  if (versoBleedKind === "imprint") {
    drawCenterPressEmblem(ctx, W * 0.5, H * 0.48, 112, "#24211d", 0.055);
  } else if (page.kind !== "blank" && page.kind !== "imprint") {
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.018;
    ctx.fillStyle = "#221e1a";
    ctx.font = `400 68px ${SERIF}`;
    ctx.fillText(volume.title, 186, 595);
    ctx.font = `400 28px ${SERIF}`;
    ctx.fillText(volume.byline, 186, 665);
    ctx.restore();
  }

  if (page.kind === "blank") {
    return toSrgbTexture(canvas, maxAnisotropy);
  }

  if (page.kind === "imprint") {
    drawCenterPressEmblem(ctx, W * 0.5, H * 0.48, 112, "#1c1a17", 0.92);
    ctx.fillStyle = "#1c1a17";
    ctx.textAlign = "center";
    ctx.font = `600 29px ${SANS}`;
    ctx.fillText("ZI3T Press", W * 0.5, H - 286);
    ctx.font = `italic 400 29px ${SERIF}`;
    ctx.fillText("Craft & Computation", W * 0.5, H - 240);
    ctx.font = `400 25px ${SERIF}`;
    ctx.globalAlpha = 0.82;
    ctx.fillText("Independent Study Catalogue", W * 0.5, H - 196);
    ctx.fillText("zi3t.press", W * 0.5, H - 154);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    return toSrgbTexture(canvas, maxAnisotropy);
  }

  // Asymmetric traditional book margins: deeper outer thumb margin, generous inner gutter clearance
  const marginLeft = side === "left" ? 184 : 186;
  const marginRight = side === "left" ? 186 : 184;
  const contentW = W - marginLeft - marginRight;

  // Classic editorial folio & centered top running head (high-legibility book serif!)
  ctx.fillStyle = "#1a1815";
  if (page.runningHead) {
    ctx.font = `italic 400 24px ${SERIF}`;
    ctx.globalAlpha = 0.72;
    ctx.textAlign = "center";
    const headCenterX = marginLeft + contentW * 0.5;
    const formattedHead =
      page.runningHead === page.runningHead.toUpperCase()
        ? page.runningHead
            .toLowerCase()
            .replace(/\b\w/g, (ch) => ch.toUpperCase())
        : page.runningHead;
    ctx.fillText(formattedHead, headCenterX, 146);
    ctx.globalAlpha = 1;
  }
  if (page.pageNumber) {
    ctx.font = `600 24px ${SERIF}`;
    ctx.globalAlpha = 0.78;
    ctx.textAlign = side === "left" ? "right" : "left";
    const outerFolioX = side === "left" ? marginLeft - 46 : W - marginRight + 46;
    ctx.fillText(page.pageNumber, outerFolioX, H * 0.49);
    ctx.globalAlpha = 1;
  }

  ctx.textAlign = "left";
  void highlighter;

  if (page.kind === "halftitle") {
    const cx = W * 0.5 + (side === "right" ? 18 : -18);
    ctx.fillStyle = "#161512";
    ctx.textAlign = "center";
    ctx.font = `500 82px ${SERIF}`;
    ctx.fillText(page.heading ?? volume.title, cx, 585, contentW);
    if (page.subheading) {
      ctx.font = `italic 400 40px ${SERIF}`;
      ctx.globalAlpha = 0.84;
      const words = page.subheading.split(" ");
      const mid = Math.ceil(words.length / 2);
      ctx.fillText(words.slice(0, mid).join(" "), cx, 696, contentW);
      if (words.length > mid) {
        ctx.fillText(words.slice(mid).join(" "), cx, 750, contentW);
      }
      ctx.globalAlpha = 1;
    }
    ctx.font = `400 32px ${SERIF}`;
    ctx.globalAlpha = 0.8;
    ctx.fillText(volume.author, cx, 920);
    ctx.globalAlpha = 0.64;
    ctx.font = `400 24px ${MONO}`;
    ctx.fillText(page.caption ?? "ZI3T PRESS", cx, H - 180);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
  } else if (page.kind === "copyright") {
    ctx.fillStyle = "#1d1a16";
    ctx.font = `400 28px ${SERIF}`;
    ctx.globalAlpha = 0.86;
    let y = 1040;
    for (const para of page.paragraphs ?? []) {
      for (const line of para.split("\n")) {
        ctx.fillText(line, marginLeft, y);
        y += 42;
      }
      y += 28;
    }
    ctx.globalAlpha = 1;
  } else if (page.kind === "contents") {
    ctx.fillStyle = "#161412";
    ctx.font = `500 60px ${SERIF}`;
    ctx.fillText(page.heading ?? "Contents", marginLeft, 290);

    let y = 448;
    for (const entry of page.entries ?? []) {
      if (entry.group) {
        y += 32;
        ctx.font = `600 22px ${MONO}`;
        ctx.globalAlpha = 0.62;
        ctx.fillText(entry.group.toUpperCase(), marginLeft, y);
        ctx.globalAlpha = 1;
        y += 50;
      }
      ctx.font = `400 33px ${SERIF}`;
      ctx.textAlign = "left";
      ctx.fillText(entry.label, marginLeft, y, contentW - 100);
      ctx.textAlign = "right";
      ctx.font = `400 29px ${SERIF}`;
      ctx.fillText(entry.page, W - marginRight, y);
      ctx.textAlign = "left";
      y += 58;
    }
  } else if (page.kind === "diagram") {
    ctx.fillStyle = "#161412";
    ctx.font = `500 46px ${SERIF}`;
    ctx.fillText(page.heading ?? "Figure", marginLeft, 272);
    if (page.diagramKind) {
      drawSpreadDiagram(ctx, page.diagramKind, marginLeft, 344, contentW, 690, theme.accent);
    }
    if (page.caption) {
      ctx.fillStyle = "#1a1815";
      ctx.font = `italic 400 32px ${SERIF}`;
      ctx.globalAlpha = 0.88;
      const afterCap = drawWrappedLines(ctx, page.caption, marginLeft, 1110, contentW, 46);
      ctx.globalAlpha = 1;
      ctx.font = `400 31px ${SERIF}`;
      drawWrappedLines(
        ctx,
        "Measured across direct studio daylight and oblique raking angles, the curve illustrates how matte rag fibers and stamped metallic leaf separate cleanly without artificial contrast enhancement.",
        marginLeft,
        afterCap + 30,
        contentW,
        44,
        44
      );
    }
  } else {
    const maxBodyY = H - 156;
    let y = 248;
    if (page.heading) {
      ctx.fillStyle = "#151412";
      ctx.font = `500 62px ${SERIF}`;
      y = drawWrappedLines(ctx, page.heading, marginLeft, y, contentW, 70) + 10;
    }
    if (page.subheading) {
      ctx.fillStyle = "#26231e";
      ctx.font = `italic 400 33px ${SERIF}`;
      ctx.globalAlpha = 0.82;
      y = drawWrappedLines(ctx, page.subheading, marginLeft, y, contentW, 44) + 38;
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = "#171614";
    ctx.font = `400 32px ${SERIF}`;
    const paras = page.paragraphs ?? [];
    paras.forEach((para, pIdx) => {
      if (y > maxBodyY - 56) return;
      const indent = pIdx === 0 && page.heading ? 0 : 44;
      y = drawWrappedLines(ctx, para, marginLeft, y, contentW, 44, indent) + 16;
    });

    if (page.bullets && page.bullets.length > 0 && y < maxBodyY - 120) {
      y += 12;
      ctx.fillStyle = "#1c1a17";
      ctx.font = `400 30px ${SERIF}`;
      page.bullets.forEach((bullet, bIdx) => {
        if (y > maxBodyY - 48) return;
        ctx.font = `600 29px ${SERIF}`;
        ctx.fillText(`${bIdx + 1}.`, marginLeft + 18, y);
        ctx.font = `400 30px ${SERIF}`;
        y = drawWrappedLines(ctx, bullet, marginLeft + 62, y, contentW - 66, 41, 0) + 10;
      });
      y += 16;
    }

    if (page.callout && y < maxBodyY - 110) {
      ctx.fillStyle = "#2a251f";
      ctx.font = `italic 400 31px ${SERIF}`;
      y = drawWrappedLines(ctx, page.callout, marginLeft + 44, y + 6, contentW - 76, 43, 0) + 24;
    }

    if (page.sectionHeading && y < maxBodyY - 88) {
      y += 12;
      ctx.fillStyle = "#191714";
      ctx.font = `600 22px ${MONO}`;
      ctx.globalAlpha = 0.78;
      ctx.fillText(page.sectionHeading, marginLeft, y);
      ctx.globalAlpha = 1;
      y += 42;
    }

    if (page.caption && y < maxBodyY - 64) {
      ctx.fillStyle = "#171614";
      ctx.font = `400 32px ${SERIF}`;
      drawWrappedLines(ctx, page.caption, marginLeft, y, contentW, 44, 0);
    }
  }

  return toSrgbTexture(canvas, maxAnisotropy);
};
