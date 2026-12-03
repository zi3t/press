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

const toAtlasTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  // Book ShaderMaterial reads raw RGBA values identically to raylib LoadTextureFromImage
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
};

const toSrgbTexture = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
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

const paintSpineTypography = (
  ctx: CanvasRenderingContext2D,
  foilCtx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  volume: VolumeDefinition
): void => {
  const cx = (SPINE_LEFT + SPINE_RIGHT) * 0.5;
  const cy = (COVER_TOP + COVER_BOTTOM) * 0.5;
  const isLightUpperSpine =
    volume.theme.coverMotif === "alpine" || volume.theme.coverMotif === "strata";
  const authorCol = isLightUpperSpine ? "#1c1e18" : volume.theme.ink;
  const titleCol =
    volume.theme.coverMotif === "alpine" ? "#1e2217" : volume.theme.foil[1];

  const drawText = (c: CanvasRenderingContext2D, aCol: string, tCol: string) => {
    c.save();
    c.translate(cx, cy);
    c.rotate(Math.PI / 2);
    c.textBaseline = "middle";

    c.fillStyle = aCol;
    c.font = `400 25px ${SERIF}`;
    c.textAlign = "left";
    c.fillText(volume.author, -520, 0, 290);

    c.fillStyle = tCol;
    c.font = `500 40px ${SERIF}`;
    c.textAlign = "center";
    c.fillText(volume.title, 0, 0, 500);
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
    isLightUpperSpine ? "#1c2016" : volume.theme.foil[0],
    isLightUpperSpine ? "#ede7d8" : volume.theme.cloth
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
 * Paints a dense archival engraved repeating monogram pattern onto an endpaper
 * canvas (used for inner board pastedowns, closed-cover hover peek, and open
 * spread endpaper/flyleaf sheets).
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
  // Warm stone-ivory endpaper ground with crisp monochrome engraved linework
  ctx.fillStyle = paperHex;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.strokeStyle = inkHex;
  ctx.globalAlpha = 0.78;
  ctx.lineWidth = Math.max(1.25, tileW * 0.055);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawRibbonEmblem = (x: number, y: number, cw: number, ch: number) => {
    const padX = cw * 0.14;
    const padY = ch * 0.12;
    const iw = cw - padX * 2;
    const ih = ch - padY * 2;
    const ox = x + padX;
    const oy = y + padY;

    // Outer nested concentric geometric ZP architectural knot (original clean-room motif)
    const r = Math.min(iw, ih) * 0.28;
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

    // Double-lined archival border + interlocking diagonal weave
    drawRoundedRect(ox, oy, iw, ih, r);
    drawRoundedRect(ox + iw * 0.17, oy + ih * 0.15, iw * 0.66, ih * 0.7, r * 0.68);
    ctx.beginPath();
    ctx.moveTo(ox + iw * 0.22, oy + ih * 0.34);
    ctx.lineTo(ox + iw * 0.78, oy + ih * 0.34);
    ctx.lineTo(ox + iw * 0.22, oy + ih * 0.66);
    ctx.lineTo(ox + iw * 0.78, oy + ih * 0.66);
    ctx.stroke();
  };

  for (let row = 0, y = 0; y < h + tileH; row += 1, y += tileH) {
    const xShift = row % 2 === 1 ? -tileW * 0.5 : 0;
    for (let x = xShift; x < w + tileW; x += tileW) {
      drawRibbonEmblem(x, y, tileW, tileH);
    }
  }
  ctx.restore();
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

/**
 * Paints the unified 1920x1600 hardcover atlas (diffuse, customBump, foil, gloss)
 * matching src/press/c/press_book.c's exact UV layout, plus endpaper & open-book
 * edge maps.
 */
export const createBookAtlasTextures = (volume: VolumeDefinition): BookAtlasTextures => {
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

  // Dense archival engraved endpaper for inner board pastedowns & hover peek
  const [endC, endCtx] = makeCanvas(1024, 1024);
  paintEngravedEndpaper(endCtx, 1024, 1024, 32, 42, "#dcd8cf", "#2f312c");

  // Fine striated warm-ivory page edges for open-book page blocks
  const [edgeC, edgeCtx] = makeCanvas(512, 512);
  edgeCtx.fillStyle = "#e0d8c7";
  edgeCtx.fillRect(0, 0, 512, 512);
  const er = mulberry32(99);
  for (let y = 0; y < 512; y += 2) {
    const shade = Math.floor(204 + er() * 30);
    edgeCtx.fillStyle = `rgb(${shade}, ${shade - 5}, ${shade - 14})`;
    edgeCtx.fillRect(0, y, 512, 1);
    if (y % 14 === 0) {
      edgeCtx.fillStyle = `rgba(92, 82, 68, ${0.14 + er() * 0.08})`;
      edgeCtx.fillRect(0, y + 1, 512, 1);
    }
  }
  // Subtle ambient occlusion toward bottom board edge (y = 512)
  const edgeAo = edgeCtx.createLinearGradient(0, 0, 0, 512);
  edgeAo.addColorStop(0, "rgba(0, 0, 0, 0)");
  edgeAo.addColorStop(0.75, "rgba(42, 36, 28, 0.08)");
  edgeAo.addColorStop(1, "rgba(32, 26, 20, 0.24)");
  edgeCtx.fillStyle = edgeAo;
  edgeCtx.fillRect(0, 0, 512, 512);

  // Woven headband strip for open-book spine hollow
  const [bandC, bandCtx] = makeCanvas(256, 64);
  const sw = 12;
  for (let x = 0; x < 256; x += sw) {
    bandCtx.fillStyle = (x / sw) % 2 === 0 ? theme.headband[0] : theme.headband[1];
    bandCtx.fillRect(x, 0, sw, 64);
  }

  const diffuse = toAtlasTexture(diffC);
  const customBump = toAtlasTexture(bumpC);
  const foil = toAtlasTexture(foilC);
  const gloss = toAtlasTexture(glossC);
  const endpaper = toSrgbTexture(endC);
  endpaper.wrapS = THREE.RepeatWrapping;
  endpaper.wrapT = THREE.RepeatWrapping;
  endpaper.repeat.set(1, 1.44);
  const pageEdges = toSrgbTexture(edgeC);
  pageEdges.wrapS = THREE.RepeatWrapping;
  pageEdges.wrapT = THREE.ClampToEdgeWrapping;
  const headband = toSrgbTexture(bandC);

  return {
    diffuse,
    customBump,
    foil,
    gloss,
    endpaper,
    pageEdges,
    headband,
    dispose() {
      diffuse.dispose();
      customBump.dispose();
      foil.dispose();
      gloss.dispose();
      endpaper.dispose();
      pageEdges.dispose();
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

// 4 editorial Colophon studio plates (01-04)
export const generateColophonPlates = (volume: VolumeDefinition): readonly string[] => {
  const plates: string[] = [];
  const { theme } = volume;

  // Plate 01: Flat-lay cover on travertine stone
  {
    const [c, ctx] = makeCanvas(720, 860);
    ctx.fillStyle = "#b5b4af";
    ctx.fillRect(0, 0, 720, 860);
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.34)";
    ctx.shadowBlur = 38;
    ctx.shadowOffsetX = 16;
    ctx.shadowOffsetY = 24;
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(140, 110, 440, 650);
    ctx.restore();

    const [coverC, coverCtx] = makeCanvas(COVER_W, COVER_H);
    const [, d1] = makeCanvas(COVER_W, COVER_H);
    const [, d2] = makeCanvas(COVER_W, COVER_H);
    const [, d3] = makeCanvas(COVER_W, COVER_H);
    coverCtx.fillStyle = theme.cloth;
    coverCtx.fillRect(0, 0, COVER_W, COVER_H);
    paintFrontAndSpineArtwork(coverCtx, d1, d2, d3, volume, 0, 0, COVER_W, COVER_H, false);
    ctx.drawImage(coverC, 140, 110, 440, 650);
    plates.push(c.toDataURL("image/jpeg", 0.86));
  }

  // Plate 02: Cloth & foil relief specimen
  {
    const [c, ctx] = makeCanvas(720, 860);
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(0, 0, 720, 860);
    const g = ctx.createLinearGradient(230, 0, 490, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.44, "rgba(0,0,0,0.34)");
    g.addColorStop(0.56, "rgba(255,255,255,0.16)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(230, 0, 260, 860);
    ctx.fillStyle = theme.foil[1];
    ctx.font = `400 20px ${MONO}`;
    ctx.fillText(`SPECIMEN 02 · ${theme.baseTexture.toUpperCase()} CLOTH + FOIL`, 56, 794);
    plates.push(c.toDataURL("image/jpeg", 0.86));
  }

  // Plate 03: Headband & page-block detail
  {
    const [c, ctx] = makeCanvas(720, 860);
    ctx.fillStyle = "#c9c6be";
    ctx.fillRect(0, 0, 720, 860);
    ctx.fillStyle = theme.cloth;
    ctx.fillRect(110, 180, 500, 500);
    ctx.fillStyle = theme.paper;
    ctx.fillRect(142, 206, 436, 448);
    for (let y = 212; y < 650; y += 5) {
      ctx.fillStyle = y % 10 === 0 ? "rgba(0,0,0,0.09)" : "rgba(0,0,0,0.03)";
      ctx.fillRect(142, y, 436, 1);
    }
    for (let x = 142; x < 578; x += 18) {
      ctx.fillStyle = ((x - 142) / 18) % 2 === 0 ? theme.headband[0] : theme.headband[1];
      ctx.fillRect(x, 198, 18, 22);
    }
    ctx.fillStyle = "#2b2824";
    ctx.font = `400 20px ${MONO}`;
    ctx.fillText(`SPECIMEN 03 · HEADBAND & ${volume.colophon.details[1] ?? "SPINE"}`, 56, 794);
    plates.push(c.toDataURL("image/jpeg", 0.86));
  }

  // Plate 04: Endpaper geometric specimen
  {
    const [c, ctx] = makeCanvas(720, 860);
    ctx.fillStyle = theme.endpaper[0];
    ctx.fillRect(0, 0, 720, 860);
    ctx.strokeStyle = theme.endpaper[1];
    ctx.lineWidth = 2;
    for (let y = 20; y < 740; y += 48) {
      for (let x = 20; x < 700; x += 48) {
        ctx.strokeRect(x + 4, y + 4, 40, 40);
        ctx.beginPath();
        ctx.arc(x + 24, y + 24, 13, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.fillStyle = theme.endpaper[1];
    ctx.font = `400 20px ${MONO}`;
    ctx.fillText("SPECIMEN 04 · PATTERNED ENDPAPER", 56, 804);
    plates.push(c.toDataURL("image/jpeg", 0.86));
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
  versoBleedKind?: VolumeSpreadPage["kind"]
): THREE.CanvasTexture => {
  const W = 900;
  const H = 1280;
  const [canvas, ctx] = makeCanvas(W, H);
  const { theme } = volume;

  const paintGutterShadow = (strength = 0.28) => {
    const gutterGrad =
      side === "left"
        ? ctx.createLinearGradient(W - 185, 0, W, 0)
        : ctx.createLinearGradient(0, 0, 185, 0);
    if (side === "left") {
      gutterGrad.addColorStop(0, "rgba(0,0,0,0)");
      gutterGrad.addColorStop(0.55, `rgba(42, 36, 28, ${strength * 0.25})`);
      gutterGrad.addColorStop(0.84, `rgba(34, 29, 22, ${strength * 0.62})`);
      gutterGrad.addColorStop(1, `rgba(22, 19, 15, ${strength})`);
    } else {
      gutterGrad.addColorStop(0, `rgba(22, 19, 15, ${strength})`);
      gutterGrad.addColorStop(0.16, `rgba(34, 29, 22, ${strength * 0.62})`);
      gutterGrad.addColorStop(0.45, `rgba(42, 36, 28, ${strength * 0.25})`);
      gutterGrad.addColorStop(1, "rgba(0,0,0,0)");
    }
    ctx.fillStyle = gutterGrad;
    ctx.fillRect(0, 0, W, H);
  };

  if (page.kind === "endpaper") {
    paintEngravedEndpaper(ctx, W, H, 28, 36, "#dcd8cf", "#2f312c");
    paintGutterShadow(0.32);
    return toSrgbTexture(canvas);
  }

  // Warm velvety uncoated book paper (slightly toned cream so highlights stay natural)
  ctx.fillStyle = "#e7e1d3";
  ctx.fillRect(0, 0, W, H);
  const pr = mulberry32(hashSlug(volume.slug) + (side === "left" ? 13 : 29) + page.kind.length * 7);
  ctx.save();
  for (let i = 0; i < 1600; i += 1) {
    ctx.globalAlpha = 0.022 + pr() * 0.022;
    ctx.fillStyle = i % 2 === 0 ? "#857a65" : "#faf6ec";
    ctx.fillRect(pr() * W, pr() * H, 2 + pr() * 6, 1 + pr() * 2.5);
  }
  ctx.restore();

  // Subtle paper vignette / outer margin tone
  const edgeGrad =
    side === "left"
      ? ctx.createLinearGradient(0, 0, 56, 0)
      : ctx.createLinearGradient(W - 56, 0, W, 0);
  edgeGrad.addColorStop(side === "left" ? 0 : 1, "rgba(68, 58, 44, 0.06)");
  edgeGrad.addColorStop(side === "left" ? 1 : 0, "rgba(0,0,0,0)");
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, W, H);

  paintGutterShadow(0.3);

  // Authentic faint verso show-through from the opposite side of the physical leaf
  if (versoBleedKind === "imprint") {
    drawCenterPressEmblem(ctx, W * 0.5, H * 0.48, 72, "#2a2520", 0.065);
  } else if (page.kind !== "blank" && page.kind !== "imprint") {
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.032;
    ctx.fillStyle = "#2b2620";
    ctx.font = `400 48px ${SERIF}`;
    ctx.fillText(volume.title, 118, 420);
    ctx.font = `400 20px ${SANS}`;
    ctx.fillText(volume.byline, 118, 470);
    ctx.restore();
  }

  if (page.kind === "blank") {
    return toSrgbTexture(canvas);
  }

  if (page.kind === "imprint") {
    drawCenterPressEmblem(ctx, W * 0.5, H * 0.48, 72, "#24201c", 0.9);
    ctx.fillStyle = "#24201c";
    ctx.textAlign = "center";
    ctx.font = `600 20px ${SANS}`;
    ctx.fillText("ZI3T Press", W * 0.5, H - 180);
    ctx.font = `italic 400 19px ${SERIF}`;
    ctx.fillText("Craft & Computation", W * 0.5, H - 150);
    ctx.font = `400 17px ${SANS}`;
    ctx.globalAlpha = 0.82;
    ctx.fillText("Independent Study Catalogue", W * 0.5, H - 122);
    ctx.fillText("zi3t.press", W * 0.5, H - 94);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    return toSrgbTexture(canvas);
  }

  const marginLeft = side === "left" ? 96 : 112;
  const marginRight = side === "left" ? 112 : 96;
  const contentW = W - marginLeft - marginRight;

  ctx.fillStyle = "#25211d";
  if (page.runningHead) {
    ctx.font = `400 17px ${MONO}`;
    ctx.globalAlpha = 0.62;
    ctx.textAlign = side === "left" ? "left" : "right";
    ctx.fillText(page.runningHead, side === "left" ? marginLeft : W - marginRight, 94);
    ctx.globalAlpha = 1;
  }
  if (page.pageNumber) {
    ctx.font = `400 19px ${SANS}`;
    ctx.globalAlpha = 0.72;
    ctx.textAlign = side === "left" ? "left" : "right";
    ctx.fillText(page.pageNumber, side === "left" ? marginLeft : W - marginRight, H - 72);
    ctx.globalAlpha = 1;
  }

  ctx.textAlign = "left";

  const drawHighlightBar = (hx: number, hy: number, hw: number, hh: number) => {
    if (highlighter === "none") return;
    ctx.save();
    ctx.fillStyle =
      highlighter === "pink" ? "rgba(248, 165, 194, 0.48)" : "rgba(253, 224, 71, 0.48)";
    ctx.fillRect(hx - 6, hy - hh + 6, hw + 12, hh);
    ctx.restore();
  };

  if (page.kind === "halftitle") {
    const cx = W * 0.5 + (side === "right" ? 12 : -12);
    ctx.fillStyle = "#1d1a17";
    ctx.textAlign = "center";
    ctx.font = `600 54px ${SERIF}`;
    ctx.fillText(page.heading ?? volume.title, cx, 390, contentW);
    if (page.subheading) {
      ctx.font = `400 26px ${SERIF}`;
      ctx.globalAlpha = 0.85;
      const words = page.subheading.split(" ");
      const mid = Math.ceil(words.length / 2);
      ctx.fillText(words.slice(0, mid).join(" "), cx, 466, contentW);
      if (words.length > mid) {
        ctx.fillText(words.slice(mid).join(" "), cx, 502, contentW);
      }
      ctx.globalAlpha = 1;
    }
    ctx.font = `400 21px ${SERIF}`;
    ctx.globalAlpha = 0.78;
    ctx.fillText(volume.author, cx, 614);
    ctx.globalAlpha = 0.62;
    ctx.font = `400 17px ${MONO}`;
    ctx.fillText(page.caption ?? "ZI3T PRESS", cx, H - 120);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
  } else if (page.kind === "copyright") {
    ctx.fillStyle = "#26221d";
    ctx.font = `400 22px ${SANS}`;
    ctx.globalAlpha = 0.86;
    let y = 690;
    for (const para of page.paragraphs ?? []) {
      for (const line of para.split("\n")) {
        ctx.fillText(line, marginLeft, y);
        y += 32;
      }
      y += 20;
    }
    ctx.globalAlpha = 1;
  } else if (page.kind === "contents") {
    ctx.fillStyle = "#1b1815";
    ctx.font = `600 40px ${SERIF}`;
    ctx.fillText(page.heading ?? "Contents", marginLeft, 196);

    let y = 304;
    for (const entry of page.entries ?? []) {
      if (entry.group) {
        y += 22;
        ctx.font = `600 18px ${MONO}`;
        ctx.globalAlpha = 0.65;
        ctx.fillText(entry.group.toUpperCase(), marginLeft, y);
        ctx.globalAlpha = 1;
        y += 36;
      }
      if (highlighter !== "none" && entry.group) {
        drawHighlightBar(marginLeft, y, contentW * 0.78, 28);
      }
      ctx.font = `400 24px ${SANS}`;
      ctx.textAlign = "left";
      ctx.fillText(entry.label, marginLeft, y, contentW - 70);
      ctx.textAlign = "right";
      ctx.font = `400 21px ${MONO}`;
      ctx.fillText(entry.page, W - marginRight, y);
      ctx.textAlign = "left";
      y += 42;
    }
  } else if (page.kind === "diagram") {
    ctx.fillStyle = "#1b1815";
    ctx.font = `500 30px ${SERIF}`;
    ctx.fillText(page.heading ?? "Figure", marginLeft, 188);
    if (page.diagramKind) {
      drawSpreadDiagram(ctx, page.diagramKind, marginLeft, 244, contentW, 470, theme.accent);
    }
    if (page.caption) {
      ctx.font = `italic 400 25px ${SERIF}`;
      ctx.globalAlpha = 0.85;
      if (highlighter !== "none") {
        drawHighlightBar(marginLeft, 780, contentW * 0.92, 34);
      }
      drawWrappedLines(ctx, page.caption, marginLeft, 780, contentW, 38);
      ctx.globalAlpha = 1;
    }
  } else {
    let y = 196;
    if (page.heading) {
      ctx.fillStyle = "#1a1714";
      ctx.font = `400 54px ${SERIF}`;
      y = drawWrappedLines(ctx, page.heading, marginLeft, y, contentW, 60) + 12;
    }
    if (page.subheading) {
      ctx.fillStyle = "#2b2621";
      ctx.font = `italic 400 28px ${SERIF}`;
      ctx.globalAlpha = 0.78;
      y = drawWrappedLines(ctx, page.subheading, marginLeft, y, contentW, 38) + 36;
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = "#211d19";
    ctx.font = `400 27px ${SANS}`;
    const paras = page.paragraphs ?? [];
    paras.forEach((para, pIdx) => {
      if (highlighter !== "none" && pIdx === 0) {
        drawHighlightBar(marginLeft + (pIdx > 0 ? 44 : 0), y, contentW * 0.86, 36);
        drawHighlightBar(marginLeft, y + 42, contentW * 0.72, 36);
      }
      y = drawWrappedLines(ctx, para, marginLeft, y, contentW, 42, pIdx === 0 ? 0 : 44) + 16;
    });
  }

  return toSrgbTexture(canvas);
};
