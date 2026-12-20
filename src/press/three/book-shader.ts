// Direct Three.js ShaderMaterial port of src/press/c/shaders/book.{vs,fs}
// and the 4-light studio rig from src/press/c/press_render.c.
//
// Preserves:
//  - Per-book thickness uniform scaling along x with inverse-scale normal fix
//  - Print x shading overlay (0.5 neutral)
//  - Mikkelsen (2010) screen-space derivative bump mapping (base cloth relief
//    filled in where foil/gloss sits + custom pressed cover deboss/emboss)
//  - View-reflected two-tone metallic foil leaf sampling the atlas's top-left
//    foil palette tile
//  - Lacquer gloss Fresnel sheen & micro-flake glitter sparkle
//  - Blinn-Phong 4-light studio rig (ambient + key dir + rim/back dir + rake spot)
import * as THREE from "three";
import {
  BOARD_X,
  BOOK_MODEL_THICKNESS,
  JOINT_END,
  type SharedBookMaps
} from "./book-geometry";
import type { VolumeDefinition } from "../content/volumes";

export interface BookShaderConfig {
  readonly shininess: number;
  readonly specular: THREE.Color;
  readonly reflectiveness: number;
  readonly diffuseBaseColor: THREE.Color;
  readonly bumpScaleBase: number;
  readonly bumpScaleCustom: number;
  readonly foilDetail: number;
  readonly foilOpacity: number;
  readonly foilSpecular: number;
  readonly foilEmissive: number;
  readonly glossOpacity: number;
  readonly glossSpecular: number;
  readonly glossEmissive: number;
  readonly glitterOpacity: number;
  readonly glitterSpecular: number;
  readonly glitterEmissive: number;
}

export interface BookAtlasTextures {
  readonly diffuse: THREE.CanvasTexture;
  readonly customBump: THREE.CanvasTexture;
  readonly foil: THREE.CanvasTexture;
  readonly gloss: THREE.CanvasTexture;
  readonly endpaper: THREE.CanvasTexture;
  readonly leftPastedown: THREE.CanvasTexture;
  readonly rightPastedown: THREE.CanvasTexture;
  readonly boardCloth: THREE.CanvasTexture;
  readonly pageEdges: THREE.CanvasTexture;
  readonly headband: THREE.CanvasTexture;
  dispose(): void;
}

const BOOK_VERT = /* glsl */ `
attribute float aPart;

uniform float thickness;
uniform float uFrontAngle;
uniform float uBackAngle;

varying vec2 vUv;
varying vec3 vViewPosition;
varying vec3 vNormal;

const float BOOK_MODEL_THICKNESS = ${BOOK_MODEL_THICKNESS.toFixed(3)};
const float HINGE_BOARD_X = ${BOARD_X.toFixed(4)};
const float HINGE_JOINT_Z = ${JOINT_END.toFixed(4)};

void main() {
  vUv = uv;
  float widen = thickness / BOOK_MODEL_THICKNESS;
  vec3 pos = vec3(position.x * widen, position.yz);
  vec3 nrm = normalize(vec3(normal.x / widen, normal.yz));

  // Articulated French-joint cover hinging:
  // Front cover (aPart > 0) swings outward (+X) around (+HINGE_BOARD_X * widen, HINGE_JOINT_Z).
  // Back cover  (aPart < 0) swings outward (-X) around (-HINGE_BOARD_X * widen, HINGE_JOINT_Z).
  if (aPart > 0.0001 && uFrontAngle > 0.0001) {
    float a = uFrontAngle * aPart;
    float c = cos(a);
    float s = sin(a);
    float px = HINGE_BOARD_X * widen;
    float pz = HINGE_JOINT_Z;
    float dx = pos.x - px;
    float dz = pos.z - pz;
    pos.x = px + dx * c - dz * s;
    pos.z = pz + dx * s + dz * c;
    nrm = vec3(nrm.x * c - nrm.z * s, nrm.y, nrm.x * s + nrm.z * c);
  } else if (aPart < -0.0001 && uBackAngle > 0.0001) {
    float b = uBackAngle * (-aPart);
    float c = cos(b);
    float s = sin(b);
    float px = -HINGE_BOARD_X * widen;
    float pz = HINGE_JOINT_Z;
    float dx = pos.x - px;
    float dz = pos.z - pz;
    pos.x = px + dx * c + dz * s;
    pos.z = pz - dx * s + dz * c;
    nrm = vec3(nrm.x * c + nrm.z * s, nrm.y, -nrm.x * s + nrm.z * c);
  }

  vNormal = normalize(normalMatrix * nrm);
  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  vViewPosition = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const OPEN_CASE_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vViewPosition;
varying vec3 vNormal;

void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewPosition = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const BOOK_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying vec3 vViewPosition;
varying vec3 vNormal;

uniform sampler2D diffuseMapBase;
uniform sampler2D diffuseMapCustom;
uniform sampler2D bumpMapBase;
uniform sampler2D bumpMapCustom;
uniform sampler2D foilMap;
uniform sampler2D glossMap;
uniform sampler2D glitterMap;

uniform vec3 specular;
uniform float shininess;
uniform float reflectiveness;
uniform vec3 diffuseBaseColor;
uniform float bumpScaleBase;
uniform float bumpScaleCustom;
uniform float foilDetail;
uniform float foilOpacity;
uniform float foilSpecular;
uniform float foilEmissive;
uniform float glossOpacity;
uniform float glossSpecular;
uniform float glossEmissive;
uniform float glitterOpacity;
uniform float glitterSpecular;
uniform float glitterEmissive;

uniform vec3 ambientLightColor;
uniform vec3 directionalDirection[2];
uniform vec3 directionalColor[2];
uniform vec3 spotPosition;
uniform vec3 spotDirection;
uniform vec3 spotColor;
uniform float spotConeCos;
uniform float spotPenumbraCos;
uniform vec3 uMouseLightPos;
uniform float uMouseLightStrength;

#ifndef saturate
#define saturate(a) clamp(a, 0.0, 1.0)
#endif
#ifndef RECIPROCAL_PI
#define RECIPROCAL_PI 0.3183098861837907
#endif

vec3 F_Schlick(vec3 f0, float f90, float dotVH) {
  float fresnel = exp2((-5.55473 * dotVH - 6.98316) * dotVH);
  return f0 * (1.0 - fresnel) + (f90 * fresnel);
}

vec3 BRDF_BlinnPhong(vec3 lightDir, vec3 viewDir, vec3 normal, vec3 specularColor, float exponent) {
  vec3 halfDir = normalize(lightDir + viewDir);
  float dotNH = saturate(dot(normal, halfDir));
  float dotVH = saturate(dot(viewDir, halfDir));
  vec3 F = F_Schlick(specularColor, 1.0, dotVH);
  float D = RECIPROCAL_PI * (exponent * 0.5 + 1.0) * pow(dotNH, exponent);
  return F * (0.25 * D);
}

float relief(vec2 uv, float baseFade) {
  float filled = saturate(saturate(texture2D(foilMap, uv).r * foilOpacity) + texture2D(glossMap, uv).r * glossOpacity);
  float cloth = (texture2D(bumpMapBase, uv).r - 0.5) * bumpScaleBase * baseFade * (1.0 - filled);
  float pressed = (texture2D(bumpMapCustom, uv).r - 0.5) * bumpScaleCustom;
  return cloth + pressed;
}

// Mikkelsen (2010) screen-space derivative bump mapping with footprint anti-aliasing
vec3 reliefNormal(vec3 normal, float uvFootprint) {
  float baseFade = 1.0 - smoothstep(0.0012, 0.0042, uvFootprint);
  vec3 position = -vViewPosition;
  vec3 dpx = dFdx(position);
  vec3 dpy = dFdy(position);
  vec3 r1 = cross(dpy, normal);
  vec3 r2 = cross(normal, dpx);
  float det = dot(dpx, r1);
  float absDet = max(abs(det), 1e-6);
  float h = relief(vUv, baseFade);
  float dhx = relief(vUv + dFdx(vUv), baseFade) - h;
  float dhy = relief(vUv + dFdy(vUv), baseFade) - h;
  vec3 slope = (det < 0.0 ? -1.0 : 1.0) * (dhx * r1 + dhy * r2);
  return normalize(absDet * normal - slope);
}

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(41.3, 289.1))) * 15731.743);
}

struct Surface {
  vec3 albedo;
  vec3 specularColor;
  float strength;
  float exponent;
};

void addLight(vec3 lightDir, vec3 color, vec3 normal, vec3 viewDir, Surface s, inout vec3 diffuse, inout vec3 shine) {
  float dotNL = saturate(dot(normal, lightDir));
  vec3 irradiance = dotNL * color;
  diffuse += irradiance * RECIPROCAL_PI * s.albedo;
  shine += irradiance * BRDF_BlinnPhong(lightDir, viewDir, normal, s.specularColor, s.exponent) * s.strength;
}

void main() {
  float uvFootprint = max(length(dFdx(vUv)), length(dFdy(vUv)));
  vec3 normal = reliefNormal(normalize(vNormal), uvFootprint);
  vec3 viewDir = normalize(vViewPosition);
  float facing = saturate(dot(normal, viewDir));

  // Print on cloth, modulated by the neutral-0.5 shading overlay
  vec3 printCol = texture2D(diffuseMapCustom, vUv).rgb;
  float shade = texture2D(diffuseMapBase, vUv).r;
  vec3 albedo = printCol * shade * 2.0;

  // Metal-leaf foil reflecting the two-tone foil palette tile in atlas top-left
  float foil = saturate(texture2D(foilMap, vUv).r * foilOpacity);
  vec3 mirrored = reflect(-viewDir, normal);
  vec2 sweep = 0.5 * sin(mirrored.xy * (2.0 + 4.0 * foilDetail));
  vec3 leaf = max(texture2D(diffuseMapCustom, vec2(0.07, 0.905) + sweep * vec2(0.12, 0.17)).rgb, diffuseBaseColor);
  albedo = mix(albedo, leaf * 0.68, foil);

  // Lacquer gloss
  float gloss = texture2D(glossMap, vUv).r * glossOpacity;

  // Micro-flake glitter (seamless RepeatWrapping without fract() mip seam + footprint fade)
  vec2 flakeCell = floor(vUv * 3000.0);
  float flake = texture2D(glitterMap, vUv * 30.0).r;
  float glitterFade = 1.0 - smoothstep(0.00045, 0.0020, uvFootprint);
  float glitter = glitterOpacity * glitterFade * smoothstep(0.7, 0.9, flake);
  vec3 jitter = vec3(hash21(flakeCell), hash21(flakeCell + 17.0), hash21(flakeCell + 43.0)) - 0.5;
  vec3 flakeNormal = normalize(normal + jitter * 0.9);

  Surface s;
  s.albedo = albedo;
  s.specularColor = mix(specular, leaf, foil);
  s.strength = mix(reflectiveness, max(0.32 + foilSpecular, 0.0), foil) + gloss * glossSpecular * 4.0;
  s.exponent = shininess * (1.0 + gloss * 40.0) + foil * 34.0;

  vec3 diffuse = ambientLightColor * RECIPROCAL_PI * albedo;
  vec3 shine = vec3(0.0);
  vec3 sparkle = vec3(0.0);

  for (int i = 0; i < 2; i++) {
    addLight(directionalDirection[i], directionalColor[i], normal, viewDir, s, diffuse, shine);
    sparkle += directionalColor[i] * pow(saturate(dot(reflect(-directionalDirection[i], flakeNormal), viewDir)), 90.0);
  }

  vec3 toSpot = normalize(spotPosition + vViewPosition);
  float cone = smoothstep(spotConeCos, spotPenumbraCos, dot(toSpot, spotDirection));
  if (cone > 0.0) {
    addLight(toSpot, spotColor * cone, normal, viewDir, s, diffuse, shine);
    sparkle += spotColor * cone * pow(saturate(dot(reflect(-toSpot, flakeNormal), viewDir)), 90.0);
  }

  // Cursor-following studio lamp + subtle pearlescent sheen sweeping smoothly under the pointer
  // Attenuate diffuse boost on light cotton covers so pale titles/illustrations never clip to flat white!
  vec3 prismSheen = vec3(0.0);
  if (uMouseLightStrength > 0.001) {
    vec3 toMouse = uMouseLightPos + vViewPosition;
    float mouseDist = length(toMouse);
    vec3 mouseDir = toMouse / max(mouseDist, 0.001);
    float mouseAtten = uMouseLightStrength / (1.0 + 0.0032 * mouseDist * mouseDist);
    float albedoLum = dot(albedo, vec3(0.299, 0.587, 0.114));
    float lightCoverGuard = mix(1.0, 0.24, smoothstep(0.45, 0.88, albedoLum));
    vec3 mouseCol = vec3(0.78, 0.76, 0.74) * mouseAtten * lightCoverGuard;
    addLight(mouseDir, mouseCol, normal, viewDir, s, diffuse, shine);
    sparkle += mouseCol * pow(saturate(dot(reflect(-mouseDir, flakeNormal), viewDir)), 90.0);

    vec3 halfM = normalize(mouseDir + viewDir);
    float dotNHm = saturate(dot(normal, halfM));
    float sweep = pow(dotNHm, 5.0) * mouseAtten;
    // Keep iridescence restrained to metallic foil & coated lacquer; matte buckram stays natural
    vec3 irid = 0.52 + 0.48 * cos(6.28318 * (dotNHm * 1.15 + vUv.x * 0.4 + vec3(0.05, 0.36, 0.68)));
    float coatMask = saturate(foil + gloss * 0.6);
    vec3 sheenTint = mix(vec3(1.0, 0.985, 0.96), irid, coatMask * 0.62);
    prismSheen = sheenTint * sweep * (0.025 * lightCoverGuard + foil * 0.28 + gloss * 0.15);
  }

  vec3 color = diffuse + shine + prismSheen;
  color += leaf * foil * foilEmissive * 0.34;
  color += vec3(gloss * (glossEmissive + 0.06) * pow(1.0 - facing, 3.0));
  color += sparkle * glitter * (0.3 + glitterSpecular) * (1.0 + glitterEmissive);

  // Smooth filmic highlight shoulder above 0.78 so pale linen/paper covers retain weave & print contrast
  vec3 over = max(color - vec3(0.78), vec3(0.0));
  color = min(color, vec3(0.78)) + (over / (vec3(1.0) + over * 4.6)) * 0.21;

  gl_FragColor = vec4(color, 1.0);
}
`;

export const shaderConfigForVolume = (volume: VolumeDefinition): BookShaderConfig => {
  switch (volume.theme.coverMotif) {
    case "alpine":
      return {
        shininess: 3.0,
        specular: new THREE.Color("#f6f2e8"),
        reflectiveness: 0.24,
        diffuseBaseColor: new THREE.Color("#2b2618"),
        bumpScaleBase: 0.045,
        bumpScaleCustom: 0.16,
        foilDetail: 1.8,
        foilOpacity: 0.92,
        foilSpecular: 0.42,
        foilEmissive: 0.32,
        glossOpacity: 0.65,
        glossSpecular: 0.12,
        glossEmissive: 0.02,
        glitterOpacity: 0.08,
        glitterSpecular: 0.2,
        glitterEmissive: 0
      };
    case "marbled":
      return {
        shininess: 3.4,
        specular: new THREE.Color("#fff5dc"),
        reflectiveness: 0.3,
        diffuseBaseColor: new THREE.Color("#3b2c12"),
        bumpScaleBase: 0.036,
        bumpScaleCustom: 0.18,
        foilDetail: 2.2,
        foilOpacity: 0.96,
        foilSpecular: 0.56,
        foilEmissive: 0.42,
        glossOpacity: 0.85,
        glossSpecular: 0.16,
        glossEmissive: 0.03,
        glitterOpacity: 0.12,
        glitterSpecular: 0.24,
        glitterEmissive: 0.08
      };
    case "kinetic":
      return {
        shininess: 2.6,
        specular: new THREE.Color("#f5dfd6"),
        reflectiveness: 0.28,
        diffuseBaseColor: new THREE.Color("#3a221c"),
        bumpScaleBase: 0.04,
        bumpScaleCustom: 0.2,
        foilDetail: 1.7,
        foilOpacity: 0.94,
        foilSpecular: 0.48,
        foilEmissive: 0.38,
        glossOpacity: 0.7,
        glossSpecular: 0.14,
        glossEmissive: 0.02,
        glitterOpacity: 0.04,
        glitterSpecular: 0.15,
        glitterEmissive: 0
      };
    case "strata":
      return {
        shininess: 2.2,
        specular: new THREE.Color("#f0ebe4"),
        reflectiveness: 0.2,
        diffuseBaseColor: new THREE.Color("#2e2a26"),
        bumpScaleBase: 0.038,
        bumpScaleCustom: 0.18,
        foilDetail: 1.5,
        foilOpacity: 0.88,
        foilSpecular: 0.46,
        foilEmissive: 0.34,
        glossOpacity: 0.55,
        glossSpecular: 0.1,
        glossEmissive: 0.02,
        glitterOpacity: 0,
        glitterSpecular: 0,
        glitterEmissive: 0
      };
    default:
      return {
        shininess: 2.5,
        specular: new THREE.Color("#f4ebd6"),
        reflectiveness: 0.26,
        diffuseBaseColor: new THREE.Color("#2c2516"),
        bumpScaleBase: 0.048,
        bumpScaleCustom: 0.2,
        foilDetail: 1.9,
        foilOpacity: 0.92,
        foilSpecular: 0.5,
        foilEmissive: 0.36,
        glossOpacity: 0.72,
        glossSpecular: 0.14,
        glossEmissive: 0.02,
        glitterOpacity: 0.05,
        glitterSpecular: 0.18,
        glitterEmissive: 0
      };
  }
};

export const createBookShaderMaterial = (
  volume: VolumeDefinition,
  atlas: BookAtlasTextures,
  shared: SharedBookMaps
): THREE.ShaderMaterial => {
  const cfg = shaderConfigForVolume(volume);
  const bumpBase =
    volume.theme.baseTexture === "buckram" || volume.theme.baseTexture === "linen"
      ? shared.bumpBuckram
      : volume.theme.baseTexture === "paper"
        ? shared.bumpPaper
        : shared.bumpCardboard;

  return new THREE.ShaderMaterial({
    vertexShader: BOOK_VERT,
    fragmentShader: BOOK_FRAG,
    transparent: false,
    depthWrite: true,
    uniforms: {
      thickness: { value: volume.theme.thickness },
      uFrontAngle: { value: 0 },
      uBackAngle: { value: 0 },
      diffuseMapBase: { value: shared.overlay },
      diffuseMapCustom: { value: atlas.diffuse },
      bumpMapBase: { value: bumpBase },
      bumpMapCustom: { value: atlas.customBump },
      foilMap: { value: atlas.foil },
      glossMap: { value: atlas.gloss },
      glitterMap: { value: shared.glitter },

      specular: { value: cfg.specular.clone() },
      shininess: { value: cfg.shininess },
      reflectiveness: { value: cfg.reflectiveness },
      diffuseBaseColor: { value: cfg.diffuseBaseColor.clone() },
      bumpScaleBase: { value: cfg.bumpScaleBase },
      bumpScaleCustom: { value: cfg.bumpScaleCustom },
      foilDetail: { value: cfg.foilDetail },
      foilOpacity: { value: cfg.foilOpacity },
      foilSpecular: { value: cfg.foilSpecular },
      foilEmissive: { value: cfg.foilEmissive },
      glossOpacity: { value: cfg.glossOpacity },
      glossSpecular: { value: cfg.glossSpecular },
      glossEmissive: { value: cfg.glossEmissive },
      glitterOpacity: { value: cfg.glitterOpacity },
      glitterSpecular: { value: cfg.glitterSpecular },
      glitterEmissive: { value: cfg.glitterEmissive },

      // Updated every frame from the camera view matrix & theme
      ambientLightColor: { value: new THREE.Vector3(1.65, 1.65, 1.65) },
      directionalDirection: {
        value: [new THREE.Vector3(0.35, 0.85, 0.4), new THREE.Vector3(-0.85, 0.32, -0.42)]
      },
      directionalColor: {
        value: [new THREE.Vector3(1.9, 1.88, 1.84), new THREE.Vector3(0.7, 0.72, 0.78)]
      },
      spotPosition: { value: new THREE.Vector3(24, 6, 1) },
      spotDirection: { value: new THREE.Vector3(0.4, 0.1, 0.9) },
      spotColor: { value: new THREE.Vector3(1.1, 1.08, 1.04) },
      spotConeCos: { value: Math.cos(0.42) },
      spotPenumbraCos: { value: Math.cos(0.08) },
      uMouseLightPos: { value: new THREE.Vector3(0, 0, -40) },
      uMouseLightStrength: { value: 0 }
    }
  });
};

export const createOpenCaseOuterMaterial = (
  volume: VolumeDefinition,
  atlas: BookAtlasTextures,
  shared: SharedBookMaps
): THREE.ShaderMaterial => {
  const mat = createBookShaderMaterial(volume, atlas, shared);
  mat.vertexShader = OPEN_CASE_VERT;
  mat.needsUpdate = true;
  return mat;
};

export interface BookLightRigInput {
  readonly viewMatrix: THREE.Matrix4;
  readonly theme: "morning" | "noon" | "night";
  readonly bookClothHex: string;
  readonly pointerX: number; // [-1, 1]
  readonly pointerY: number; // [-1, 1]
  readonly mouseLightWorldPos: THREE.Vector3;
  readonly mouseLightStrength: number;
}

const _rotMat = new THREE.Matrix3();
const _vKey = new THREE.Vector3();
const _vBack = new THREE.Vector3();
const _vSpotPos = new THREE.Vector3();
const _vSpotTgt = new THREE.Vector3();
const _vSpotDir = new THREE.Vector3();
const _cloth = new THREE.Color();

/**
 * Updates the 4-light studio rig uniforms on a Book ShaderMaterial to match
 * src/press/c/press_render.c (ambient + key directional + rim directional +
 * raking spot light), harmonized with Morning / Noon / Night lighting.
 */
export const updateBookShaderLights = (
  material: THREE.ShaderMaterial,
  input: BookLightRigInput
): void => {
  const PI = Math.PI;
  _rotMat.setFromMatrix4(input.viewMatrix);

  // Key directional light from upper-right-front (4, 9.5, 4.5) in world space
  _vKey.set(4.5 + input.pointerX * 3.0, 9.5 - input.pointerY * 2.5, 8.5).normalize().applyMatrix3(_rotMat).normalize();
  // Rim / back-fill directional light from upper-left (-26, 10, 8) so spine is softly sculpted, never crushed black
  _vBack.set(-26, 11, 12).normalize().applyMatrix3(_rotMat).normalize();

  const u = material.uniforms;
  const dirs = u.directionalDirection!.value as THREE.Vector3[];
  dirs[0]!.copy(_vKey);
  dirs[1]!.copy(_vBack);

  _cloth.set(input.bookClothHex);
  const cols = u.directionalColor!.value as THREE.Vector3[];
  const amb = u.ambientLightColor!.value as THREE.Vector3;
  const spotCol = u.spotColor!.value as THREE.Vector3;

  if (input.theme === "morning") {
    amb.set(0.49 * PI, 0.48 * PI, 0.47 * PI);
    cols[0]!.set(0.54 * PI, 0.53 * PI, 0.51 * PI);
    cols[1]!.set(
      (0.16 + _cloth.r * 0.18) * PI,
      (0.17 + _cloth.g * 0.18) * PI,
      (0.19 + _cloth.b * 0.18) * PI
    );
    spotCol.set(0.42, 0.41, 0.39);
  } else if (input.theme === "noon") {
    amb.set(0.44 * PI, 0.41 * PI, 0.40 * PI);
    cols[0]!.set(0.56 * PI, 0.51 * PI, 0.44 * PI);
    cols[1]!.set(
      (0.15 + _cloth.r * 0.20) * PI,
      (0.14 + _cloth.g * 0.18) * PI,
      (0.17 + _cloth.b * 0.20) * PI
    );
    spotCol.set(0.52, 0.46, 0.38);
  } else {
    amb.set(0.40 * PI, 0.42 * PI, 0.45 * PI);
    cols[0]!.set(0.52 * PI, 0.54 * PI, 0.57 * PI);
    cols[1]!.set(
      (0.14 + _cloth.r * 0.18) * PI,
      (0.15 + _cloth.g * 0.18) * PI,
      (0.20 + _cloth.b * 0.20) * PI
    );
    spotCol.set(0.46, 0.44, 0.41);
  }

  // Raking spot light sweeping gently with pointer for realistic foil & buckram gleam
  _vSpotPos.set(22 + input.pointerX * 14, 8 - input.pointerY * 10, 42);
  _vSpotTgt.set(input.pointerX * 3, -input.pointerY * 2, 0);
  _vSpotDir.subVectors(_vSpotPos, _vSpotTgt).normalize().applyMatrix3(_rotMat).normalize();
  _vSpotPos.applyMatrix4(input.viewMatrix);

  (u.spotPosition!.value as THREE.Vector3).copy(_vSpotPos);
  (u.spotDirection!.value as THREE.Vector3).copy(_vSpotDir);

  // Transform cursor lamp world position into view space
  const mousePosView = u.uMouseLightPos!.value as THREE.Vector3;
  mousePosView.copy(input.mouseLightWorldPos).applyMatrix4(input.viewMatrix);
  u.uMouseLightStrength!.value = input.mouseLightStrength;
};
