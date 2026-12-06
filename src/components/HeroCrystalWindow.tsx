import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { SectionGlassBorders } from './BrokenGlassFrame';

export type CrystalHeroPhase =
  | 'idle'
  | 'cracked_1'
  | 'cracked_2'
  | 'shattering'
  | 'frozen'
  | 'rewinding'
  | 'restored';

interface Vec2 {
  x: number;
  y: number;
}

interface CrystalShard {
  poly: Vec2[]; // local CSS px relative to centroid
  cx: number;
  cy: number;
  x: number;
  y: number;
  blastTargetX: number;
  blastTargetY: number;
  blastRotZ: number;
  blastRotX: number;
  blastRotY: number;
  hoverDriftX: number;
  hoverDriftY: number;
  rotZ: number;
  rotX: number;
  rotY: number;
  frozenX: number;
  frozenY: number;
  frozenRotZ: number;
  frozenRotX: number;
  frozenRotY: number;
  role: 'border' | 'center';
  borderTargetX: number;
  borderTargetY: number;
  tint: number;
}

interface LetterPuzzleShard {
  poly: Vec2[]; // local CSS px relative to centroid
  cx: number; // local centroid inside restored word rect (CSS px)
  cy: number;
  startX: number; // viewport CSS px
  startY: number;
  startRotZ: number;
  startRotX: number;
  startRotY: number;
  startScale: number;
  targetX: number; // viewport CSS px
  targetY: number;
  delay: number;
  sheen: number;
}

interface WordmarkRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface WordBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CrackPolyline {
  pts: Vec2[];
  width: number;
  alpha: number;
}

interface CrackWedge {
  pts: Vec2[];
  originX: number;
  originY: number;
  radius: number;
  shiftByte: number; // 0..255 centered at 128
}

interface HeroCrystalWindowProps {
  heroSectionRef: React.RefObject<HTMLElement | null>;
  onWindowBrokenChange: (broken: boolean) => void;
  onTrySandbox: () => void;
  onGetStarted: () => void;
}

const BLAST_MS = 460;
const FREEZE_MS = 250; // Brief 250ms suspended hover before magnetic rewind
const REWIND_MS = 780;
const CROSSFADE_MS = 250; // Smooth 250ms opacity crossfade into razor-sharp REWIND
const SWEEP_MS = 860;
const SHARD_COUNT = 58;
const FACETS_PER_LETTER = 14; // 6 * 14 = 84 interlocking translucent glass facets

// ============================================================================
// GLSL SHADERS — PROGRAM 1: FULL-SCREEN PHOTOREALISTIC ICY GLASS + HAIRLINE CRACKS
// ============================================================================
const QUAD_VERT_SRC = `
  attribute vec2 a_pos;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const GLASS_FRAG_SRC = `
  precision highp float;

  varying vec2 v_uv;

  uniform sampler2D u_sceneTex;
  uniform sampler2D u_wordTex;
  uniform sampler2D u_crackTex;
  uniform vec2 u_resolution;
  uniform float u_time;
  uniform vec2 u_mouse;
  uniform float u_crackLevel;
  uniform float u_mode; // 0.0 = frosted glass/cracked, 1.0 = obsidian shatter space, 2.0 = restored REWIND
  uniform float u_sweep;
  uniform float u_wordAlpha; // 0..1 smooth 250ms crossfade opacity for restored REWIND
  uniform float u_shatterFade; // 0..1 smooth dissolution of idle frosted pane on shatter start

  // Deterministic 2D hash
  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  // 16-tap golden-angle optical frosted glass blur sampling u_sceneTex
  vec3 sampleFrostedScene(vec2 uv, float blurPx, vec2 frostJitter) {
    vec2 texel = 1.0 / u_resolution;
    vec3 acc = vec3(0.0);
    float totalW = 0.0;

    const float GOLDEN = 2.39996323;
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float r = sqrt((fi + 0.5) / 16.0) * blurPx;
      float theta = fi * GOLDEN + frostJitter.x * 6.2831;
      vec2 offset = vec2(cos(theta), sin(theta)) * r * texel + frostJitter * texel * 3.2;
      float w = 1.0 - 0.35 * (fi / 16.0);
      acc += texture2D(u_sceneTex, clamp(uv + offset, 0.002, 0.998)).rgb * w;
      totalW += w;
    }
    return acc / totalW;
  }

  // Evaluate the exact idle frosted glass look (untouched brightness, blur, light bands)
  vec3 evalFrostedGlass(vec2 uv, float aspect, vec2 refrOffset) {
    vec2 refrUV = clamp(uv + refrOffset, 0.002, 0.998);
    vec2 frostHash = hash22(floor(uv * u_resolution * 0.55)) - 0.5;
    float blurRadius = 19.5;
    vec3 frostedCol = sampleFrostedScene(refrUV, blurRadius, frostHash);

    vec2 driftA = vec2(0.32 + sin(u_time * 0.24) * 0.09, 0.38 + cos(u_time * 0.2) * 0.07);
    vec2 driftB = vec2(0.70 + cos(u_time * 0.19) * 0.08, 0.56 + sin(u_time * 0.23) * 0.08);
    float glowA = exp(-length((uv - driftA) * vec2(aspect * 0.72, 1.0)) * 2.1);
    float glowB = exp(-length((uv - driftB) * vec2(aspect * 0.72, 1.0)) * 2.2);

    vec3 iceTint = vec3(0.812, 0.961, 0.996); // #CFFAFE / #E0F2FE blend
    float edgeFresnel = pow(length((uv - 0.5) * vec2(1.1, 1.0)), 1.9);
    vec3 col = frostedCol * 1.14;
    col += iceTint * (0.085 + 0.075 * glowA + 0.065 * glowB + 0.055 * edgeFresnel);

    // Crisp diagonal glossy architectural window reflections across top-left and center
    float diag = uv.x * 0.78 + uv.y * 0.46;
    float streak1 = exp(-pow((diag - 0.22) * 14.0, 2.0)) * 0.19;
    float streak2 = exp(-pow((diag - 0.56) * 18.0, 2.0)) * 0.22;
    float streak3 = exp(-pow((diag - 0.63) * 42.0, 2.0)) * 0.14;
    float streak4 = exp(-pow((diag - 0.92) * 15.0, 2.0)) * 0.13;
    col += vec3(0.95, 0.99, 1.0) * (streak1 + streak2 + streak3 + streak4);

    // Smooth cursor-following specular glass sheen (u_mouse)
    float mDist = length((uv - u_mouse) * vec2(aspect, 1.0));
    float mouseHalo = exp(-mDist * 2.9) * 0.22;
    float mouseCore = exp(-mDist * 7.8) * 0.20;
    col += vec3(0.88, 0.97, 1.0) * mouseHalo + vec3(1.0) * mouseCore;

    // Ultra-fine crystal frost micro-sparkle (subtle, ~2.5% amplitude)
    col += (frostHash.x) * 0.025;
    return col;
  }

  void main() {
    vec2 uv = v_uv;
    float aspect = u_resolution.x / max(1.0, u_resolution.y);

    // =========================================================================
    // MODE 1: DEEP OBSIDIAN SPACE BEHIND SHATTERING / REWINDING 3D SHARDS
    // =========================================================================
    if (u_mode > 0.5 && u_mode < 1.5) {
      vec3 bg = vec3(0.0157, 0.0235, 0.0392); // #04060A
      float glow = exp(-length((uv - vec2(0.5, 0.44)) * vec2(aspect * 0.65, 1.0)) * 2.2);
      bg += vec3(0.05, 0.11, 0.16) * glow * 0.45;

      // Brief smooth fade-out of the fractured pane at the very start of shatter (no harsh pop)
      if (u_shatterFade > 0.005) {
        vec4 cData = texture2D(u_crackTex, uv);
        float wedgeVal = (cData.b - 0.5) * 2.0;
        vec2 refrOffset = vec2(wedgeVal * 0.008, -wedgeVal * 0.006);
        vec3 paneCol = evalFrostedGlass(uv, aspect, refrOffset);
        paneCol = mix(paneCol, vec3(0.0157, 0.0392, 0.0706), cData.r * 0.85);
        float tightSpec = cData.g * (1.0 - cData.r * 0.68);
        paneCol = mix(paneCol, vec3(0.9216, 0.9725, 1.0), tightSpec * 0.65);
        bg = mix(bg, paneCol, u_shatterFade);
      }

      gl_FragColor = vec4(bg, 1.0);
      return;
    }

    // =========================================================================
    // MODE 2: RESTORED RAZOR-SHARP CRYSTAL-WHITE REWIND (250ms SMOOTH CROSSFADE)
    // =========================================================================
    if (u_mode >= 1.5) {
      vec3 bg = vec3(0.0157, 0.0235, 0.0392); // #04060A
      float dCenter = length((uv - vec2(0.5, 0.40)) * vec2(aspect * 0.58, 1.25));
      bg += vec3(0.08, 0.18, 0.25) * exp(-dCenter * 2.3) * 0.52;

      vec4 wordSample = texture2D(u_wordTex, uv);
      float mask = wordSample.a * u_wordAlpha;

      // Subtle cool icy-cyan halo hugging the crisp white letters
      vec2 texel = 1.0 / u_resolution;
      float halo = 0.0;
      halo += texture2D(u_wordTex, uv + vec2(2.5, 0.0) * texel).a;
      halo += texture2D(u_wordTex, uv - vec2(2.5, 0.0) * texel).a;
      halo += texture2D(u_wordTex, uv + vec2(0.0, 2.5) * texel).a;
      halo += texture2D(u_wordTex, uv - vec2(0.0, 2.5) * texel).a;
      halo *= 0.25 * u_wordAlpha;

      // Crisp diagonal icy-cyan / pure-white specular light sweep across the locked wordmark
      float diagCoord = uv.x * 0.92 + uv.y * 0.34;
      float sweepBand = exp(-pow((diagCoord - u_sweep) * 11.5, 2.0));
      float sweepCore = exp(-pow((diagCoord - u_sweep) * 26.0, 2.0));

      vec3 letterCol = mix(vec3(0.91, 0.96, 1.0), vec3(1.0, 1.0, 1.0), 0.62 + 0.38 * (1.0 - uv.y));
      float mouseGlint = exp(-length((uv - u_mouse) * vec2(aspect, 1.0)) * 3.4) * 0.18;
      letterCol += vec3(0.62, 0.90, 0.98) * sweepBand * 0.38;
      letterCol += vec3(1.0, 1.0, 1.0) * (sweepCore * 0.52 + mouseGlint);

      vec3 col = bg + vec3(0.68, 0.90, 0.97) * halo * (0.10 + sweepBand * 0.26);
      col = mix(col, min(letterCol, vec3(1.12)), mask);
      gl_FragColor = vec4(col, 1.0);
      return;
    }

    // =========================================================================
    // MODE 0: IDLE FROSTED GLASS (EXACT) + LOCALIZED PHOTOREALISTIC HAIRLINE CRACKS
    // =========================================================================
    vec2 refrOffset = vec2(0.0);
    float crackShadow = 0.0;
    float crackHighlight = 0.0;
    float wedgeVal = 0.0;

    if (u_crackLevel > 0.5) {
      vec4 cData = texture2D(u_crackTex, uv);
      crackShadow = cData.r;
      crackHighlight = cData.g;
      wedgeVal = (cData.b - 0.5) * 2.0; // 0.0 everywhere outside localized fracture starburst
      // Subtle physical UV refraction shift across localized fracture wedges
      refrOffset = vec2(wedgeVal * 0.0085, -wedgeVal * 0.0062);
    }

    vec3 col = evalFrostedGlass(uv, aspect, refrOffset);

    if (u_crackLevel > 0.5) {
      // Very subtle facet tilt luminance shift strictly inside fractured wedges
      col += vec3(0.84, 0.94, 0.99) * wedgeVal * 0.032;

      // Razor-thin (1px-2px, zero blur/bloom) photorealistic hairline crack shading:
      // 1. Crisp dark refractive shadow line: rgba(4, 10, 18, 0.85)
      col = mix(col, vec3(0.0157, 0.0392, 0.0706), clamp(crackShadow, 0.0, 1.0) * 0.85);

      // 2. Tight adjacent silver-white specular highlight: rgba(235, 248, 255, 0.65)
      float tightSpec = clamp(crackHighlight * (1.0 - crackShadow * 0.68), 0.0, 1.0);
      col = mix(col, vec3(0.9216, 0.9725, 1.0), tightSpec * 0.65);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ============================================================================
// GLSL SHADERS — PROGRAM 2: TRANSLUCENT ICY HERO GLASS 3D SHARDS
// ============================================================================
const SHARD_VERT_SRC = `
  attribute vec2 a_pos;
  attribute vec2 a_uv;
  attribute float a_edge;
  attribute float a_spec;
  attribute float a_seam;

  varying vec2 v_uv;
  varying float v_edge;
  varying float v_spec;
  varying float v_seam;

  void main() {
    v_uv = a_uv;
    v_edge = a_edge;
    v_spec = a_spec;
    v_seam = a_seam;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const SHARD_FRAG_SRC = `
  precision highp float;

  varying vec2 v_uv;
  varying float v_edge;
  varying float v_spec;
  varying float v_seam;

  uniform sampler2D u_tex;
  uniform float u_isLetter;
  uniform float u_alpha;

  void main() {
    // Crisp specular outer bevel + tight inner dark bevel (never muddy grey, never flat opaque white)
    float outerRim = 1.0 - smoothstep(0.0, 0.075, v_edge);
    float innerBevel = smoothstep(0.03, 0.068, v_edge) * (1.0 - smoothstep(0.068, 0.135, v_edge));

    // Subtle diagonal icy sheen matching the hero light palette
    float diag = v_uv.x * 0.78 + v_uv.y * 0.46;
    float sheen = exp(-pow((diag - 0.48) * 7.5, 2.0)) * 0.16 + exp(-pow((diag - 0.72) * 14.0, 2.0)) * 0.10;

    // Luminous translucent cyan-silver glass base: rgb(205, 232, 245) = vec3(0.804, 0.910, 0.961)
    vec3 icyBase = vec3(0.804, 0.910, 0.961);
    vec3 specWhite = vec3(0.922, 0.973, 1.0); // rgba(235, 248, 255)
    vec3 darkBevel = vec3(0.016, 0.039, 0.071); // rgba(4, 10, 18)

    if (u_isLetter > 0.5) {
      // TRANSLUCENT ICY GLASS LETTER SHARDS REWINDING INTO EXACT LETTER BOUNDS
      vec4 wSample = texture2D(u_tex, clamp(v_uv, 0.001, 0.999));
      if (wSample.a < 0.02) discard;

      // Start as translucent icy hero glass while flying (v_seam=1), clarifying softly as shards lock (v_seam->0)
      vec3 glassCol = icyBase + vec3(0.09, 0.06, 0.04) * sheen;
      glassCol += specWhite * clamp(v_spec, 0.0, 1.0) * 0.24 * v_seam;
      glassCol = mix(glassCol, darkBevel, innerBevel * 0.42 * v_seam);
      glassCol = mix(glassCol, specWhite, outerRim * 0.68 * v_seam);

      vec3 resolvedCol = mix(glassCol, vec3(0.94, 0.98, 1.0), (1.0 - v_seam) * 0.78);
      // Translucent (~0.38) while tumbling, smoothly solidifying to 0.94 right before 250ms crossfade
      float edgeAlphaBoost = max(outerRim * 0.48, innerBevel * 0.22) * v_seam;
      float baseAlpha = mix(0.94, 0.38 + edgeAlphaBoost, v_seam);

      gl_FragColor = vec4(resolvedCol, wSample.a * baseAlpha * u_alpha);
      return;
    }

    // SHATTERING TRANSLUCENT ICY GLASS SHARDS (rgba(205, 232, 245, 0.35) + specular edges + dark bevels)
    vec3 sceneSample = texture2D(u_tex, clamp(v_uv, 0.002, 0.998)).rgb;
    float lum = dot(sceneSample, vec3(0.299, 0.587, 0.114));

    vec3 col = mix(icyBase, vec3(0.89, 0.96, 1.0), 0.18 + clamp(lum, 0.0, 1.0) * 0.28 + sheen);
    // Controlled 3D facet angle specular reflection (never blows out to opaque #FFFFFF)
    col = mix(col, specWhite, clamp(v_spec, 0.0, 1.0) * 0.26);
    // Subtle dark refractive bevel directly inside the outer edge
    col = mix(col, darkBevel, innerBevel * 0.48);
    // Crisp, thin silver-white specular highlight along outer fracture edge
    col = mix(col, specWhite, outerRim * 0.72);

    // Translucent 0.35 body alpha rising cleanly on crisp specular edges
    float alpha = mix(0.35, 0.80, max(outerRim * 0.88, innerBevel * 0.42));
    gl_FragColor = vec4(col, alpha * u_alpha);
  }
`;

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Exact cubic-bezier(p1x, p1y, p2x, p2y) evaluation for silky requestAnimationFrame easing */
function evalCubicBezier(p1x: number, p1y: number, p2x: number, p2y: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 12; i += 1) {
    t = (lo + hi) * 0.5;
    const mt = 1 - t;
    const cx = 3 * mt * mt * t * p1x + 3 * mt * t * t * p2x + t * t * t;
    if (cx < x) lo = t;
    else hi = t;
  }
  const mt = 1 - t;
  return 3 * mt * mt * t * p1y + 3 * mt * t * t * p2y + t * t * t;
}

/** cubic-bezier(0.22, 1, 0.36, 1) — silky decelerating glass physics & magnetic rewind */
function easeSilkBezier(t: number): number {
  return evalCubicBezier(0.22, 1, 0.36, 1, t);
}

function clipPolygonHalfPlane(poly: Vec2[], mid: Vec2, normal: Vec2): Vec2[] {
  if (poly.length < 3) return [];
  const out: Vec2[] = [];
  const evalDist = (p: Vec2) => (p.x - mid.x) * normal.x + (p.y - mid.y) * normal.y;

  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = evalDist(a);
    const db = evalDist(b);
    const aIn = da <= 0;
    const bIn = db <= 0;

    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = da / (da - db || 1e-6);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    } else if (!aIn && bIn) {
      const t = da / (da - db || 1e-6);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      out.push(b);
    }
  }
  return out;
}

/**
 * Computes the EXACT rendered screen aspect ratio of the blurred idle REWIND text
 * so the restored crisp white REWIND wordmark matches its font, weight, letter-spacing,
 * and aspect ratio with zero horizontal stretching or squishing.
 */
function computeIdleWordAspect(w: number, h: number, bbox: WordBBox): number {
  const texW = Math.min(1600, Math.max(640, Math.round(w)));
  const texH = Math.min(1100, Math.max(420, Math.round(h)));
  const targetW = texW * 0.92;
  const targetH = Math.min(texH * 0.52, texW * 0.34);
  const sX = targetW / Math.max(1, bbox.width);
  const sY = Math.max(sX * 1.12, targetH / Math.max(1, bbox.height));

  const idleScreenW = ((sX * bbox.width) / texW) * w;
  const idleScreenH = ((sY * bbox.height) / texH) * h;
  return idleScreenW / Math.max(1, idleScreenH);
}

/**
 * Restored REWIND wordmark rect matching the EXACT aspect ratio of the blurred idle REWIND
 * while leaving clean breathing room for the navbar above and CTAs below.
 */
function computeRestoredWordRect(w: number, h: number, bbox: WordBBox): WordmarkRect {
  const idleAspect = computeIdleWordAspect(w, h, bbox);
  const maxW = Math.max(260, w * 0.9);
  const maxH = Math.max(110, Math.min(h * 0.44, h - 305));

  let wordW = maxW;
  let wordH = wordW / idleAspect;
  if (wordH > maxH) {
    wordH = maxH;
    wordW = wordH * idleAspect;
  }

  const roundedW = Math.round(wordW);
  const roundedH = Math.round(wordH);
  const wordX = Math.round((w - roundedW) * 0.5);
  const wordY = Math.round(Math.max(82, Math.min(h * 0.23, (h - roundedH - 210) * 0.48)));
  return { x: wordX, y: wordY, w: roundedW, h: roundedH };
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function linkProgram(
  gl: WebGLRenderingContext,
  vertSrc: string,
  fragSrc: string,
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

/**
 * Render u_sceneTex onto an offscreen 2D canvas (EXACT untouched idle hero look):
 * Deep obsidian backdrop + bright silver-white & pale icy-cyan ambient light fields
 * + massive 92vw ultra-bold REWIND in dark obsidian ink (#030508) behind the frosted glass.
 */
function renderSceneTextureCanvas(w: number, h: number, bbox: WordBBox): HTMLCanvasElement {
  const texW = Math.min(1600, Math.max(640, Math.round(w)));
  const texH = Math.min(1100, Math.max(420, Math.round(h)));
  const c = document.createElement('canvas');
  c.width = texW;
  c.height = texH;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  // 1. Deep dark obsidian backdrop (#04060A)
  ctx.fillStyle = '#04060A';
  ctx.fillRect(0, 0, texW, texH);

  // 2. Luminous backlit silver-white & pale icy-cyan light fields shining through frosted glass
  const gCenter = ctx.createRadialGradient(
    texW * 0.5,
    texH * 0.48,
    texW * 0.04,
    texW * 0.5,
    texH * 0.48,
    texW * 0.62,
  );
  gCenter.addColorStop(0, 'rgba(236, 248, 255, 0.78)');
  gCenter.addColorStop(0.42, 'rgba(186, 236, 252, 0.50)');
  gCenter.addColorStop(0.76, 'rgba(103, 232, 249, 0.16)');
  gCenter.addColorStop(1, 'rgba(4, 6, 10, 0)');
  ctx.fillStyle = gCenter;
  ctx.fillRect(0, 0, texW, texH);

  const gTopLeft = ctx.createRadialGradient(
    texW * 0.24,
    texH * 0.26,
    10,
    texW * 0.24,
    texH * 0.26,
    texW * 0.42,
  );
  gTopLeft.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
  gTopLeft.addColorStop(0.5, 'rgba(207, 250, 254, 0.26)');
  gTopLeft.addColorStop(1, 'rgba(4, 6, 10, 0)');
  ctx.fillStyle = gTopLeft;
  ctx.fillRect(0, 0, texW, texH);

  const gBotRight = ctx.createRadialGradient(
    texW * 0.78,
    texH * 0.68,
    10,
    texW * 0.78,
    texH * 0.68,
    texW * 0.44,
  );
  gBotRight.addColorStop(0, 'rgba(224, 242, 254, 0.48)');
  gBotRight.addColorStop(0.52, 'rgba(165, 243, 252, 0.22)');
  gBotRight.addColorStop(1, 'rgba(4, 6, 10, 0)');
  ctx.fillStyle = gBotRight;
  ctx.fillRect(0, 0, texW, texH);

  // 3. Massive 92vw edge-to-edge ultra-bold REWIND in deep dark obsidian ink (#030508)
  const targetW = texW * 0.92;
  const targetH = Math.min(texH * 0.52, texW * 0.34);
  const sX = targetW / Math.max(1, bbox.width);
  const sY = Math.max(sX * 1.12, targetH / Math.max(1, bbox.height));
  const bCx = bbox.x + bbox.width * 0.5;
  const bCy = bbox.y + bbox.height * 0.5;

  ctx.save();
  ctx.translate(texW * 0.5, texH * 0.49);
  ctx.scale(sX, sY);
  ctx.translate(-bCx, -bCy);
  ctx.font = '800 200px "Plus Jakarta Sans", -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '-8px';
  }
  ctx.fillStyle = '#030508';
  ctx.fillText('REWIND', 0, 0);
  ctx.restore();

  return c;
}

/**
 * Render u_wordTex onto an offscreen HiDPI canvas with the EXACT same font,
 * weight, letter-spacing, and aspect ratio as the blurred idle REWIND text.
 */
function renderWordTextureCanvas(
  w: number,
  h: number,
  rect: WordmarkRect,
  bbox: WordBBox,
  dpr: number,
): HTMLCanvasElement {
  const scale = Math.min(dpr, 1.5);
  const c = document.createElement('canvas');
  c.width = Math.max(320, Math.round(w * scale));
  c.height = Math.max(240, Math.round(h * scale));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return c;

  const sX = rect.w / Math.max(1, bbox.width);
  const sY = rect.h / Math.max(1, bbox.height);
  const bCx = bbox.x + bbox.width * 0.5;
  const bCy = bbox.y + bbox.height * 0.5;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(rect.x + rect.w * 0.5, rect.y + rect.h * 0.5);
  ctx.scale(sX, sY);
  ctx.translate(-bCx, -bCy);

  ctx.font = '800 200px "Plus Jakarta Sans", -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '-8px';
  }

  const grad = ctx.createLinearGradient(bbox.x, bbox.y, bbox.x + bbox.width, bbox.y + bbox.height);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.38, '#F2FAFF');
  grad.addColorStop(0.7, '#E0F4FC');
  grad.addColorStop(1, '#FFFFFF');

  ctx.fillStyle = grad;
  ctx.fillText('REWIND', 0, 0);
  ctx.restore();

  return c;
}

/**
 * Generate a jagged organic polyline from (ox, oy) along heading `angle` for `length` CSS px.
 */
function generateJaggedCrackRay(
  ox: number,
  oy: number,
  angle: number,
  length: number,
  rng: () => number,
  stepMin = 14,
  stepMax = 28,
): Vec2[] {
  const pts: Vec2[] = [{ x: ox, y: oy }];
  let cx = ox;
  let cy = oy;
  let curAng = angle;
  let traveled = 0;

  while (traveled < length) {
    const step = Math.min(length - traveled, stepMin + rng() * (stepMax - stepMin));
    // Sharp organic glass cleavage deflection, gently pulled toward initial direction
    const kink = (rng() - 0.5) * 0.36;
    const pull = (angle - curAng) * 0.34;
    curAng += kink + pull;
    cx += Math.cos(curAng) * step;
    cy += Math.sin(curAng) * step;
    pts.push({ x: cx, y: cy });
    traveled += step;
  }
  return pts;
}

/**
 * Generate a jagged organic connecting stress line between two points (x1, y1) -> (x2, y2)
 * with optional perpendicular arch offset so Click 1 and Click 2 link organically.
 */
function generateStressBridge(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  archOffset: number,
  rng: () => number,
): Vec2[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const segs = Math.max(6, Math.min(22, Math.round(dist / 26)));

  const pts: Vec2[] = [{ x: x1, y: y1 }];
  for (let i = 1; i < segs; i += 1) {
    const t = i / segs;
    const arch = Math.sin(t * Math.PI) * archOffset;
    const jag = (rng() - 0.5) * Math.min(26, dist * 0.085) * Math.sin(t * Math.PI);
    pts.push({
      x: x1 + dx * t + nx * (arch + jag),
      y: y1 + dy * t + ny * (arch + jag),
    });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}

/**
 * Build a localized organic radial starburst fracture centered ONLY at (ox, oy).
 * Click 1: ~30% viewport radius, 6-9 irregular jagged branching hairline cracks.
 * Click 2: ~55% viewport radius, 8-9 irregular jagged branching hairline cracks.
 */
function buildLocalizedStarburst(
  ox: number,
  oy: number,
  baseRadius: number,
  rayCount: number,
  seed: number,
): { lines: CrackPolyline[]; wedges: CrackWedge[]; primaryRays: Vec2[][] } {
  const rng = createRng(seed);
  const lines: CrackPolyline[] = [];
  const wedges: CrackWedge[] = [];
  const primaryRays: Vec2[][] = [];

  // Organic non-uniform angular spacing around 2π
  const rawAngles: number[] = [];
  const baseAngleOffset = rng() * Math.PI * 2;
  for (let i = 0; i < rayCount; i += 1) {
    const slot = (i / rayCount) * Math.PI * 2;
    const jitter = (rng() - 0.5) * ((Math.PI * 2) / rayCount) * 0.56;
    rawAngles.push(baseAngleOffset + slot + jitter);
  }
  rawAngles.sort((a, b) => a - b);

  // Primary jagged radial rays + organic branching forks
  for (let i = 0; i < rawAngles.length; i += 1) {
    const ang = rawAngles[i];
    const len = baseRadius * (0.58 + rng() * 0.54);
    const ray = generateJaggedCrackRay(ox, oy, ang, len, rng, 13, 26);
    primaryRays.push(ray);

    // Primary hairline crack (1.35px-1.65px sharp)
    lines.push({
      pts: ray,
      width: 1.35 + rng() * 0.3,
      alpha: 0.94,
    });

    // 1-2 jagged branching offshoots per primary ray
    const branchCount = rng() > 0.35 ? 2 : 1;
    for (let b = 0; b < branchCount; b += 1) {
      if (ray.length < 4) continue;
      const frac = b === 0 ? 0.24 + rng() * 0.28 : 0.48 + rng() * 0.28;
      const idx = Math.max(1, Math.min(ray.length - 2, Math.floor(frac * ray.length)));
      const anchor = ray[idx];
      const side = rng() > 0.5 ? 1 : -1;
      const branchAng = ang + side * (0.34 + rng() * 0.58);
      const branchLen = len * (0.24 + rng() * 0.34) * (1 - frac * 0.45);
      const branchPts = generateJaggedCrackRay(anchor.x, anchor.y, branchAng, branchLen, rng, 10, 20);
      lines.push({
        pts: branchPts,
        width: 0.95 + rng() * 0.25,
        alpha: 0.82,
      });

      // Occasional razor-fine tertiary splinter
      if (rng() > 0.58 && branchPts.length >= 3) {
        const subPt = branchPts[Math.floor(branchPts.length * 0.5)];
        const subAng = branchAng - side * (0.38 + rng() * 0.45);
        const subPts = generateJaggedCrackRay(subPt.x, subPt.y, subAng, branchLen * 0.45, rng, 8, 15);
        lines.push({
          pts: subPts,
          width: 0.72,
          alpha: 0.65,
        });
      }
    }
  }

  // Sparse broken cross-fracture chords strictly inside the inner core (never concentric circles or grids)
  for (let i = 0; i < primaryRays.length; i += 1) {
    const rayA = primaryRays[i];
    const rayB = primaryRays[(i + 1) % primaryRays.length];
    if (rayA.length < 3 || rayB.length < 3) continue;

    // Build refraction wedge polygon bounded by adjacent rays (fades to 0 shift at tips)
    const wedgePts: Vec2[] = [{ x: ox, y: oy }];
    for (let k = 1; k < rayA.length; k += 1) wedgePts.push(rayA[k]);
    for (let k = rayB.length - 1; k >= 1; k -= 1) wedgePts.push(rayB[k]);
    const dir = i % 2 === 0 ? 1 : -1;
    const shiftByte = Math.round(128 + dir * (26 + rng() * 44));
    wedges.push({
      pts: wedgePts,
      originX: ox,
      originY: oy,
      radius: baseRadius * 1.05,
      shiftByte,
    });

    // Inner broken shard chord on ~55% of adjacent pairs
    if (rng() < 0.55) {
      const fA = 0.14 + rng() * 0.26;
      const fB = 0.14 + rng() * 0.26;
      const pA = rayA[Math.max(1, Math.min(rayA.length - 1, Math.floor(fA * rayA.length)))];
      const pB = rayB[Math.max(1, Math.min(rayB.length - 1, Math.floor(fB * rayB.length)))];
      const midX = (pA.x + pB.x) * 0.5 + (rng() - 0.5) * 12;
      const midY = (pA.y + pB.y) * 0.5 + (rng() - 0.5) * 12;
      lines.push({
        pts: [pA, { x: midX, y: midY }, pB],
        width: 1.05,
        alpha: 0.85,
      });
    }
  }

  return { lines, wedges, primaryRays };
}

/**
 * Render localized organic hairline cracks into a 1:1 HiDPI RGBA data texture:
 * - R channel: crisp 1px-1.6px dark refractive shadow core (zero blur/bloom)
 * - G channel: tightly adjacent razor-sharp silver-white specular highlight
 * - B channel: localized wedge UV refraction shift (128 = zero shift outside cracks)
 */
function renderCrackTextureCanvas(
  w: number,
  h: number,
  dpr: number,
  click1: Vec2,
  click2: Vec2,
  crackLevel: number,
): HTMLCanvasElement {
  const cw = Math.max(320, Math.round(w * dpr));
  const ch = Math.max(240, Math.round(h * dpr));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  // Neutral background: R=0 (no shadow), G=0 (no highlight), B=128 (zero UV refraction shift)
  ctx.fillStyle = 'rgb(0, 0, 128)';
  ctx.fillRect(0, 0, cw, ch);

  if (crackLevel < 1 || click1.x < 0) return c;

  ctx.save();
  ctx.scale(dpr, dpr);

  const minDim = Math.min(w, h);
  const allLines: CrackPolyline[] = [];
  const allWedges: CrackWedge[] = [];

  // Click 1: localized organic starburst (~30% viewport radius, 8 irregular branching rays)
  const c1x = click1.x * w;
  const c1y = click1.y * h;
  const r1 = minDim * 0.30;
  const seed1 = Math.floor(click1.x * 1973 + click1.y * 4211) + 17;
  const burst1 = buildLocalizedStarburst(c1x, c1y, r1, 8, seed1);
  allLines.push(...burst1.lines);
  allWedges.push(...burst1.wedges);

  // Click 2: second localized starburst (~55% radius) + organic connecting stress lines
  if (crackLevel >= 2 && click2.x >= 0) {
    const c2x = click2.x * w;
    const c2y = click2.y * h;
    const r2 = minDim * 0.55;
    const seed2 = Math.floor(click2.x * 3187 + click2.y * 5743) + 91;
    const burst2 = buildLocalizedStarburst(c2x, c2y, r2, 9, seed2);
    allLines.push(...burst2.lines);
    allWedges.push(...burst2.wedges);

    const rngBridge = createRng(seed1 ^ seed2);
    const dist12 = Math.hypot(c2x - c1x, c2y - c1y);

    // 3 organic jagged connecting stress lines between Click 1 and Click 2
    const bridgeConfigs = [
      { arch: (rngBridge() - 0.5) * Math.min(44, dist12 * 0.12), width: 1.5, alpha: 0.94 },
      { arch: Math.min(82, Math.max(28, dist12 * 0.19)), width: 1.15, alpha: 0.84 },
      { arch: -Math.min(76, Math.max(26, dist12 * 0.17)), width: 1.05, alpha: 0.80 },
    ];

    for (const cfg of bridgeConfigs) {
      const bridgePts = generateStressBridge(c1x, c1y, c2x, c2y, cfg.arch, rngBridge);
      allLines.push({ pts: bridgePts, width: cfg.width, alpha: cfg.alpha });

      // 1-2 short jagged stress splinters branching off each connecting line
      if (bridgePts.length >= 5) {
        const midIdx = Math.floor(bridgePts.length * (0.35 + rngBridge() * 0.3));
        const anchor = bridgePts[midIdx];
        const nextPt = bridgePts[Math.min(bridgePts.length - 1, midIdx + 1)];
        const segAng = Math.atan2(nextPt.y - anchor.y, nextPt.x - anchor.x);
        const side = rngBridge() > 0.5 ? 1 : -1;
        const splinter = generateJaggedCrackRay(
          anchor.x,
          anchor.y,
          segAng + side * (0.45 + rngBridge() * 0.55),
          28 + rngBridge() * 58,
          rngBridge,
          10,
          18,
        );
        allLines.push({ pts: splinter, width: 0.9, alpha: 0.72 });
      }
    }
  }

  // PASS 1: Paint localized wedge UV refraction field into B channel (strictly inside fracture zones)
  for (const wedge of allWedges) {
    if (wedge.pts.length < 3) continue;
    const grad = ctx.createRadialGradient(
      wedge.originX,
      wedge.originY,
      2,
      wedge.originX,
      wedge.originY,
      wedge.radius,
    );
    grad.addColorStop(0, `rgb(0, 0, ${wedge.shiftByte})`);
    grad.addColorStop(0.68, `rgb(0, 0, ${Math.round(128 + (wedge.shiftByte - 128) * 0.55)})`);
    grad.addColorStop(1, 'rgb(0, 0, 128)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(wedge.pts[0].x, wedge.pts[0].y);
    for (let i = 1; i < wedge.pts.length; i += 1) {
      ctx.lineTo(wedge.pts[i].x, wedge.pts[i].y);
    }
    ctx.closePath();
    ctx.fill();
  }

  // PASS 2: Draw razor-thin hairline cracks into R (dark refractive shadow) & G (adjacent specular highlight)
  // Using 'lighter' keeps R, G, and B channels completely independent with ZERO intersection bloom/halos.
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 3;

  for (const line of allLines) {
    if (line.pts.length < 2) continue;

    // Subtle taper along each ray from impact to tip
    const segCount = line.pts.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const p0 = line.pts[i];
      const p1 = line.pts[i + 1];
      const frac = i / Math.max(1, segCount);
      const wFactor = 1.0 - frac * 0.42;
      const aFactor = line.alpha * (1.0 - frac * 0.34);

      // R channel: crisp dark refractive shadow line (1px-1.65px)
      ctx.strokeStyle = `rgba(255, 0, 0, ${aFactor.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.75, line.width * wFactor);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();

      // G channel: tightly adjacent razor-sharp silver-white specular highlight (+1.2px, +0.95px offset)
      ctx.strokeStyle = `rgba(0, 255, 0, ${(aFactor * 0.96).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.65, line.width * 0.72 * wFactor);
      ctx.beginPath();
      ctx.moveTo(p0.x + 1.2, p0.y + 0.95);
      ctx.lineTo(p1.x + 1.2, p1.y + 0.95);
      ctx.stroke();
    }
  }

  // Tiny crisp micro-chip right at impact point(s) — dark fracture core ONLY, zero glow/halo
  ctx.fillStyle = 'rgba(255, 0, 0, 0.95)';
  ctx.beginPath();
  ctx.arc(c1x, c1y, 2.2, 0, Math.PI * 2);
  ctx.fill();
  if (crackLevel >= 2 && click2.x >= 0) {
    ctx.beginPath();
    ctx.arc(click2.x * w, click2.y * h, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
  return c;
}

/** Partition 100% of the viewport glass into Voronoi shards with smooth cubic-bezier blast targets */
function buildFullPaneCrystalShards(
  w: number,
  h: number,
  impactX: number,
  impactY: number,
  seed: number,
): CrystalShard[] {
  const rng = createRng(seed);
  const sites: Vec2[] = [];

  for (let i = 0; i < 12; i += 1) {
    const ang = (i / 12) * Math.PI * 2 + (rng() - 0.5) * 0.42;
    const rad = 34 + rng() * Math.min(w, h) * 0.21;
    sites.push({
      x: Math.max(16, Math.min(w - 16, impactX + Math.cos(ang) * rad)),
      y: Math.max(16, Math.min(h - 16, impactY + Math.sin(ang) * rad)),
    });
  }

  const cols = 11;
  const rows = 4;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (sites.length >= SHARD_COUNT) break;
      sites.push({
        x: ((c + 0.14 + rng() * 0.72) / cols) * w,
        y: ((r + 0.14 + rng() * 0.72) / rows) * h,
      });
    }
  }

  const fullRect: Vec2[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];

  const rawCells: Array<{ poly: Vec2[]; cx: number; cy: number; edgeDist: number }> = [];
  for (let i = 0; i < sites.length; i += 1) {
    let cell = fullRect;
    const si = sites[i];
    for (let j = 0; j < sites.length; j += 1) {
      if (i === j) continue;
      const sj = sites[j];
      const mid = { x: (si.x + sj.x) * 0.5, y: (si.y + sj.y) * 0.5 };
      const normal = { x: sj.x - si.x, y: sj.y - si.y };
      cell = clipPolygonHalfPlane(cell, mid, normal);
      if (cell.length < 3) break;
    }
    if (cell.length < 3) continue;

    let cx = 0;
    let cy = 0;
    for (const p of cell) {
      cx += p.x;
      cy += p.y;
    }
    cx /= cell.length;
    cy /= cell.length;
    rawCells.push({ poly: cell, cx, cy, edgeDist: Math.min(cx, w - cx) });
  }

  const borderCount = Math.round(rawCells.length * 0.28);
  const sortedByEdge = [...rawCells]
    .map((c, idx) => ({ idx, edgeDist: c.edgeDist }))
    .sort((a, b) => a.edgeDist - b.edgeDist);
  const borderIndices = new Set<number>(sortedByEdge.slice(0, borderCount).map((e) => e.idx));

  return rawCells.map((cell, idx) => {
    const isBorder = borderIndices.has(idx);
    const onLeft = cell.cx < w * 0.5;
    const borderTargetX = onLeft ? Math.min(34, w * 0.025) : w - Math.min(34, w * 0.025);
    const borderTargetY = cell.cy + (rng() - 0.5) * 22;

    const dx = cell.cx - impactX;
    const dy = cell.cy - impactY;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = dx / dist;
    const ny = dy / dist;

    const radialDist = 68 + (1 - Math.min(1, dist / (w * 0.68))) * 110 + rng() * 58;
    const jitter = (rng() - 0.5) * 0.26;
    const cosJ = Math.cos(jitter);
    const sinJ = Math.sin(jitter);
    const dirX = nx * cosJ - ny * sinJ;
    const dirY = nx * sinJ + ny * cosJ;

    return {
      poly: cell.poly.map((p) => ({ x: p.x - cell.cx, y: p.y - cell.cy })),
      cx: cell.cx,
      cy: cell.cy,
      x: cell.cx,
      y: cell.cy,
      blastTargetX: isBorder ? borderTargetX : cell.cx + dirX * radialDist,
      blastTargetY: isBorder ? borderTargetY : cell.cy + dirY * radialDist * 0.78 + (rng() - 0.5) * 28,
      blastRotZ: (rng() - 0.5) * (isBorder ? 0.34 : 0.92),
      blastRotX: (rng() - 0.5) * (isBorder ? 0.26 : 1.05),
      blastRotY: (rng() - 0.5) * (isBorder ? 0.28 : 1.12),
      hoverDriftX: (rng() - 0.5) * 10,
      hoverDriftY: (rng() - 0.5) * 10,
      rotZ: 0,
      rotX: 0,
      rotY: 0,
      frozenX: cell.cx,
      frozenY: cell.cy,
      frozenRotZ: 0,
      frozenRotX: 0,
      frozenRotY: 0,
      role: isBorder ? 'border' : 'center',
      borderTargetX,
      borderTargetY,
      tint: rng(),
    };
  });
}

/**
 * Pre-slice each letter of the exact-proportion REWIND into 14 interlocking facets
 * mapped directly from the hovering shattered shards for smooth magnetic rewind.
 */
function buildMassiveLetterFacets(
  wordCanvas: HTMLCanvasElement,
  rect: WordmarkRect,
  w: number,
  h: number,
  centerShards: CrystalShard[],
): LetterPuzzleShard[] {
  const sampleW = Math.max(120, Math.round(rect.w * 0.5));
  const sampleH = Math.max(40, Math.round(rect.h * 0.5));
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sampleW;
  sampleCanvas.height = sampleH;
  const sCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) return [];

  const scaleToCanvasX = wordCanvas.width / Math.max(1, w);
  const scaleToCanvasY = wordCanvas.height / Math.max(1, h);
  sCtx.drawImage(
    wordCanvas,
    rect.x * scaleToCanvasX,
    rect.y * scaleToCanvasY,
    rect.w * scaleToCanvasX,
    rect.h * scaleToCanvasY,
    0,
    0,
    sampleW,
    sampleH,
  );
  const imgData = sCtx.getImageData(0, 0, sampleW, sampleH).data;

  const colActive: boolean[] = new Array(sampleW).fill(false);
  for (let x = 0; x < sampleW; x += 1) {
    for (let y = 0; y < sampleH; y += 2) {
      if (imgData[(y * sampleW + x) * 4 + 3] > 28) {
        colActive[x] = true;
        break;
      }
    }
  }

  const letterRanges: Array<{ x0: number; x1: number }> = [];
  let inLetter = false;
  let startCol = 0;
  for (let x = 0; x < sampleW; x += 1) {
    if (colActive[x] && !inLetter) {
      inLetter = true;
      startCol = x;
    } else if (!colActive[x] && inLetter) {
      inLetter = false;
      if (x - startCol >= 4) {
        letterRanges.push({
          x0: Math.max(0, ((startCol - 2) / sampleW) * rect.w),
          x1: Math.min(rect.w, ((x + 2) / sampleW) * rect.w),
        });
      }
    }
  }
  if (inLetter) {
    letterRanges.push({
      x0: Math.max(0, ((startCol - 2) / sampleW) * rect.w),
      x1: rect.w,
    });
  }
  if (letterRanges.length === 0) {
    for (let i = 0; i < 6; i += 1) {
      letterRanges.push({ x0: (i / 6) * rect.w, x1: ((i + 1) / 6) * rect.w });
    }
  }

  const rng = createRng(78241);
  const facets: LetterPuzzleShard[] = [];

  for (let lIdx = 0; lIdx < letterRanges.length; lIdx += 1) {
    const { x0, x1 } = letterRanges[lIdx];
    const sx0 = Math.floor((x0 / rect.w) * sampleW);
    const sx1 = Math.ceil((x1 / rect.w) * sampleW);
    const inkPts: Vec2[] = [];
    let yMin = rect.h;
    let yMax = 0;

    for (let sy = 0; sy < sampleH; sy += 2) {
      for (let sx = sx0; sx < sx1; sx += 2) {
        if (imgData[(sy * sampleW + sx) * 4 + 3] > 42) {
          const px = (sx / sampleW) * rect.w;
          const py = (sy / sampleH) * rect.h;
          inkPts.push({ x: px, y: py });
          if (py < yMin) yMin = py;
          if (py > yMax) yMax = py;
        }
      }
    }
    if (inkPts.length === 0) continue;
    yMin = Math.max(0, yMin - 3);
    yMax = Math.min(rect.h, yMax + 3);

    const seeds: Vec2[] = [];
    const stride = Math.max(1, Math.floor(inkPts.length / FACETS_PER_LETTER));
    for (let k = 0; k < FACETS_PER_LETTER; k += 1) {
      const idx = Math.min(inkPts.length - 1, Math.floor(k * stride + rng() * stride * 0.85));
      const pt = inkPts[idx];
      seeds.push({
        x: Math.max(x0 + 1, Math.min(x1 - 1, pt.x + (rng() - 0.5) * 8)),
        y: Math.max(yMin + 1, Math.min(yMax - 1, pt.y + (rng() - 0.5) * 8)),
      });
    }

    const letterBox: Vec2[] = [
      { x: x0, y: yMin },
      { x: x1, y: yMin },
      { x: x1, y: yMax },
      { x: x0, y: yMax },
    ];

    for (let i = 0; i < seeds.length; i += 1) {
      let cell = letterBox;
      const si = seeds[i];
      for (let j = 0; j < seeds.length; j += 1) {
        if (i === j) continue;
        const sj = seeds[j];
        const mid = { x: (si.x + sj.x) * 0.5, y: (si.y + sj.y) * 0.5 };
        const normal = { x: sj.x - si.x, y: sj.y - si.y };
        cell = clipPolygonHalfPlane(cell, mid, normal);
        if (cell.length < 3) break;
      }
      if (cell.length < 3) continue;

      let cx = 0;
      let cy = 0;
      for (const p of cell) {
        cx += p.x;
        cy += p.y;
      }
      cx /= cell.length;
      cy /= cell.length;

      const targetX = rect.x + cx;
      const targetY = rect.y + cy;

      let bestShard = centerShards[0];
      let bestDist = Infinity;
      for (let s = 0; s < centerShards.length; s += 1) {
        const sh = centerShards[s];
        const d = Math.hypot(sh.frozenX - targetX, sh.frozenY - targetY);
        if (d < bestDist) {
          bestDist = d;
          bestShard = sh;
        }
      }

      facets.push({
        poly: cell.map((p) => ({ x: p.x - cx, y: p.y - cy })),
        cx,
        cy,
        startX: bestShard ? bestShard.frozenX + (rng() - 0.5) * 56 : targetX + (rng() - 0.5) * 240,
        startY: bestShard ? bestShard.frozenY + (rng() - 0.5) * 56 : targetY + (rng() - 0.5) * 200,
        startRotZ: bestShard ? bestShard.frozenRotZ + (rng() - 0.5) * 0.45 : (rng() - 0.5) * 1.4,
        startRotX: bestShard ? bestShard.frozenRotX : (rng() - 0.5) * 1.0,
        startRotY: bestShard ? bestShard.frozenRotY : (rng() - 0.5) * 1.0,
        startScale: 1.08 + rng() * 0.24,
        targetX,
        targetY,
        delay: (lIdx / Math.max(1, letterRanges.length)) * 0.08 + rng() * 0.12,
        sheen: rng(),
      });
    }
  }

  return facets;
}

/** Project a 2D shard polygon with pseudo-3D Euler rotation (rotX, rotY, rotZ) into WebGL clip triangles */
function appendShardTriangles(
  out: number[],
  poly: Vec2[],
  posX: number,
  posY: number,
  uvOriginX: number,
  uvOriginY: number,
  rotX: number,
  rotY: number,
  rotZ: number,
  scale: number,
  w: number,
  h: number,
  seamVal: number,
): void {
  if (poly.length < 3) return;
  const cX = Math.cos(rotX);
  const sX = Math.sin(rotX);
  const cY = Math.cos(rotY);
  const sY = Math.sin(rotY);
  const cZ = Math.cos(rotZ);
  const sZ = Math.sin(rotZ);

  // Subtle physical Fresnel specular glint as facet normal rotates past studio key light
  const nx = sY * cX;
  const ny = -sX;
  const nz = cY * cX;
  const ndotl = Math.abs(nx * -0.45 + ny * -0.55 + nz * 0.7);
  const spec = Math.min(1.0, Math.pow(Math.min(1, ndotl), 3.4) * 0.65 + (1.0 - Math.abs(nz)) * 0.45);

  const projectPt = (lx: number, ly: number): [number, number] => {
    const sx = lx * scale;
    const sy = ly * scale;
    const x1 = sx * cZ - sy * sZ;
    const y1 = sx * sZ + sy * cZ;
    const x2 = x1 * cY;
    const z2 = -x1 * sY;
    const y3 = y1 * cX - z2 * sX;
    const z3 = y1 * sX + z2 * cX;
    const persp = 960 / Math.max(280, 960 - z3);
    const wx = posX + x2 * persp;
    const wy = posY + y3 * persp;
    return [(wx / w) * 2 - 1, 1 - (wy / h) * 2];
  };

  const [cNdcX, cNdcY] = projectPt(0, 0);
  const cU = uvOriginX / w;
  const cV = uvOriginY / h;

  for (let i = 0; i < poly.length; i += 1) {
    const pA = poly[i];
    const pB = poly[(i + 1) % poly.length];
    const [aNdcX, aNdcY] = projectPt(pA.x, pA.y);
    const [bNdcX, bNdcY] = projectPt(pB.x, pB.y);

    const aU = (uvOriginX + pA.x) / w;
    const aV = (uvOriginY + pA.y) / h;
    const bU = (uvOriginX + pB.x) / w;
    const bV = (uvOriginY + pB.y) / h;

    out.push(cNdcX, cNdcY, cU, cV, 1.0, spec, seamVal);
    out.push(aNdcX, aNdcY, aU, aV, 0.0, spec, seamVal);
    out.push(bNdcX, bNdcY, bU, bV, 0.0, spec, seamVal);
  }
}

export function HeroCrystalWindow({
  heroSectionRef,
  onWindowBrokenChange,
  onTrySandbox,
  onGetStarted,
}: HeroCrystalWindowProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const measureTextRef = useRef<SVGTextElement | null>(null);

  const [phase, setPhase] = useState<CrystalHeroPhase>('idle');
  const [clicks, setClicks] = useState(0);
  const [shakeOffset, setShakeOffset] = useState({ x: 0, y: 0 });
  const [stageSize, setStageSize] = useState({ w: 1440, h: 900 });
  const [measuredBBox, setMeasuredBBox] = useState<WordBBox>({
    x: 0,
    y: -152,
    width: 775,
    height: 156,
  });
  const [webglFailed, setWebglFailed] = useState(false);

  const phaseRef = useRef<CrystalHeroPhase>('idle');
  const phaseStartRef = useRef(0);
  const clicksRef = useRef(0);
  const click1Ref = useRef<Vec2>({ x: -1, y: -1 });
  const click2Ref = useRef<Vec2>({ x: -1, y: -1 });
  const mouseTargetRef = useRef<Vec2>({ x: 0.36, y: 0.34 });
  const mouseSmoothRef = useRef<Vec2>({ x: 0.36, y: 0.34 });

  const shardsRef = useRef<CrystalShard[]>([]);
  const letterFacetsRef = useRef<LetterPuzzleShard[]>([]);
  const wordCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wordBBoxRef = useRef<WordBBox>({ x: 0, y: -152, width: 775, height: 156 });
  const restoredRectRef = useRef<WordmarkRect>(
    computeRestoredWordRect(1440, 900, wordBBoxRef.current),
  );
  const stageSizeRef = useRef({ w: 1440, h: 900 });
  const texturesDirtyRef = useRef(true);
  const crackTexDirtyRef = useRef(true);
  const autoTriggeredRef = useRef(false);
  const reducedMotionRef = useRef(false);

  const setPhaseSynced = useCallback((next: CrystalHeroPhase, now: number) => {
    phaseRef.current = next;
    phaseStartRef.current = now;
    setPhase(next);
  }, []);

  // Measure real Plus Jakarta Sans 800 glyph bbox for exact idle-to-restored proportion parity
  useLayoutEffect(() => {
    const updateMeasure = () => {
      if (!measureTextRef.current) return;
      try {
        const box = measureTextRef.current.getBBox();
        if (box.width > 10 && box.height > 10) {
          const nextBox = { x: box.x, y: box.y, width: box.width, height: box.height };
          wordBBoxRef.current = nextBox;
          setMeasuredBBox(nextBox);
          texturesDirtyRef.current = true;
        }
      } catch {
        // Ignore hidden bbox measurement
      }
    };
    updateMeasure();
    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(updateMeasure).catch(() => {});
    }
  }, [stageSize.w, stageSize.h]);

  const triggerImpactShake = useCallback((strength: number) => {
    setShakeOffset({ x: strength, y: -strength * 0.7 });
    window.setTimeout(() => setShakeOffset({ x: -strength * 0.7, y: strength * 0.5 }), 46);
    window.setTimeout(() => setShakeOffset({ x: strength * 0.35, y: -strength * 0.25 }), 92);
    window.setTimeout(() => setShakeOffset({ x: 0, y: 0 }), 140);
  }, []);

  const triggerCenterShatter = useCallback(
    (impactX: number, impactY: number) => {
      const now = performance.now();
      const { w, h } = stageSizeRef.current;
      clicksRef.current = 3;
      setClicks(3);
      onWindowBrokenChange(true);

      if (reducedMotionRef.current || webglFailed) {
        setPhaseSynced('restored', now);
        return;
      }

      shardsRef.current = buildFullPaneCrystalShards(
        w,
        h,
        impactX,
        impactY,
        Math.floor(impactX * 11 + impactY * 7),
      );
      triggerImpactShake(3.0);
      setPhaseSynced('shattering', now);
    },
    [onWindowBrokenChange, setPhaseSynced, triggerImpactShake, webglFailed],
  );

  const handleGlassClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const curr = phaseRef.current;
      if (curr === 'shattering' || curr === 'frozen' || curr === 'rewinding' || curr === 'restored') {
        return;
      }
      if ((e.target as HTMLElement).closest('button, a')) return;

      const host = heroSectionRef.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const { w, h } = stageSizeRef.current;
      const now = performance.now();

      if (reducedMotionRef.current || webglFailed) {
        triggerCenterShatter(x, y);
        return;
      }

      if (clicksRef.current === 0) {
        clicksRef.current = 1;
        setClicks(1);
        click1Ref.current = { x: x / Math.max(1, w), y: y / Math.max(1, h) };
        crackTexDirtyRef.current = true;
        triggerImpactShake(2.0);
        setPhaseSynced('cracked_1', now);
      } else if (clicksRef.current === 1) {
        clicksRef.current = 2;
        setClicks(2);
        click2Ref.current = { x: x / Math.max(1, w), y: y / Math.max(1, h) };
        crackTexDirtyRef.current = true;
        triggerImpactShake(2.6);
        setPhaseSynced('cracked_2', now);
      } else {
        triggerCenterShatter(x, y);
      }
    },
    [heroSectionRef, setPhaseSynced, triggerCenterShatter, triggerImpactShake, webglFailed],
  );

  const handleReplay = useCallback(() => {
    const now = performance.now();
    clicksRef.current = 0;
    setClicks(0);
    click1Ref.current = { x: -1, y: -1 };
    click2Ref.current = { x: -1, y: -1 };
    crackTexDirtyRef.current = true;
    shardsRef.current = [];
    letterFacetsRef.current = [];
    autoTriggeredRef.current = true;
    onWindowBrokenChange(false);
    setPhaseSynced('idle', now);
  }, [onWindowBrokenChange, setPhaseSynced]);

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    mouseTargetRef.current = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  // Scroll auto-fallback so jagged borders reveal cleanly if user scrolls past hero
  useEffect(() => {
    const onScroll = () => {
      if (autoTriggeredRef.current) return;
      const curr = phaseRef.current;
      if (curr === 'shattering' || curr === 'frozen' || curr === 'rewinding' || curr === 'restored') {
        autoTriggeredRef.current = true;
        return;
      }
      const heroEl = heroSectionRef.current;
      const heroHeight = heroEl ? heroEl.offsetHeight : window.innerHeight;
      if (window.scrollY > heroHeight * 0.25) {
        autoTriggeredRef.current = true;
        const { w, h } = stageSizeRef.current;
        triggerCenterShatter(w * 0.5, h * 0.48);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [heroSectionRef, triggerCenterShatter]);

  // ============================================================================
  // MAIN 60 FPS WEBGL GLSL ENGINE
  // ============================================================================
  useEffect(() => {
    reducedMotionRef.current =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const canvas = canvasRef.current;
    const host = heroSectionRef.current;
    if (!canvas || !host) return;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: true,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      setWebglFailed(true);
      return;
    }

    const glassProg = linkProgram(gl, QUAD_VERT_SRC, GLASS_FRAG_SRC);
    const shardProg = linkProgram(gl, SHARD_VERT_SRC, SHARD_FRAG_SRC);
    if (!glassProg || !shardProg) {
      setWebglFailed(true);
      return;
    }

    const quadVerts = new Float32Array([
      -1, 1, 0, 0,
      1, 1, 1, 0,
      -1, -1, 0, 1,
      -1, -1, 0, 1,
      1, 1, 1, 0,
      1, -1, 1, 1,
    ]);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

    const shardBuf = gl.createBuffer();

    const createTex = () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    };

    const sceneTex = createTex();
    const wordTex = createTex();
    const crackTex = createTex();

    // Program 1 (Full-Screen Glass & Restored Wordmark)
    const gPosLoc = gl.getAttribLocation(glassProg, 'a_pos');
    const gUvLoc = gl.getAttribLocation(glassProg, 'a_uv');
    const gSceneLoc = gl.getUniformLocation(glassProg, 'u_sceneTex');
    const gWordLoc = gl.getUniformLocation(glassProg, 'u_wordTex');
    const gCrackTexLoc = gl.getUniformLocation(glassProg, 'u_crackTex');
    const gResLoc = gl.getUniformLocation(glassProg, 'u_resolution');
    const gTimeLoc = gl.getUniformLocation(glassProg, 'u_time');
    const gMouseLoc = gl.getUniformLocation(glassProg, 'u_mouse');
    const gCrackLoc = gl.getUniformLocation(glassProg, 'u_crackLevel');
    const gModeLoc = gl.getUniformLocation(glassProg, 'u_mode');
    const gSweepLoc = gl.getUniformLocation(glassProg, 'u_sweep');
    const gWordAlphaLoc = gl.getUniformLocation(glassProg, 'u_wordAlpha');
    const gShatterFadeLoc = gl.getUniformLocation(glassProg, 'u_shatterFade');

    // Program 2 (3D Translucent Icy Glass Shards)
    const sPosLoc = gl.getAttribLocation(shardProg, 'a_pos');
    const sUvLoc = gl.getAttribLocation(shardProg, 'a_uv');
    const sEdgeLoc = gl.getAttribLocation(shardProg, 'a_edge');
    const sSpecLoc = gl.getAttribLocation(shardProg, 'a_spec');
    const sSeamLoc = gl.getAttribLocation(shardProg, 'a_seam');
    const sTexLoc = gl.getUniformLocation(shardProg, 'u_tex');
    const sIsLetterLoc = gl.getUniformLocation(shardProg, 'u_isLetter');
    const sAlphaLoc = gl.getUniformLocation(shardProg, 'u_alpha');

    const uploadTextures = () => {
      const { w, h } = stageSizeRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = computeRestoredWordRect(w, h, wordBBoxRef.current);
      restoredRectRef.current = rect;

      const sceneCanvas = renderSceneTextureCanvas(w, h, wordBBoxRef.current);
      const wordCanvas = renderWordTextureCanvas(w, h, rect, wordBBoxRef.current, dpr);
      wordCanvasRef.current = wordCanvas;

      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sceneCanvas);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, wordTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wordCanvas);

      texturesDirtyRef.current = false;
    };

    const uploadCrackTexture = () => {
      const { w, h } = stageSizeRef.current;
      const dpr = Math.min(1.75, window.devicePixelRatio || 1);
      const level = clicksRef.current >= 2 ? 2 : clicksRef.current >= 1 ? 1 : 0;
      const crackCanvas = renderCrackTextureCanvas(
        w,
        h,
        dpr,
        click1Ref.current,
        click2Ref.current,
        level,
      );

      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, crackTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, crackCanvas);
      crackTexDirtyRef.current = false;
    };

    const syncSize = () => {
      const rect = host.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(480, Math.round(rect.height));
      const dpr = Math.min(1.75, window.devicePixelRatio || 1);
      stageSizeRef.current = { w, h };
      setStageSize({ w, h });
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      texturesDirtyRef.current = true;
      crackTexDirtyRef.current = true;
    };

    syncSize();
    window.addEventListener('resize', syncSize, { passive: true });

    const drawShardBatch = (
      verts: number[],
      texUnit: number,
      isLetter: boolean,
      alpha: number,
    ) => {
      if (verts.length === 0 || alpha <= 0.002) return;
      const floatData = new Float32Array(verts);
      gl.useProgram(shardProg);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      gl.bindBuffer(gl.ARRAY_BUFFER, shardBuf);
      gl.bufferData(gl.ARRAY_BUFFER, floatData, gl.DYNAMIC_DRAW);

      const stride = 7 * 4;
      gl.enableVertexAttribArray(sPosLoc);
      gl.vertexAttribPointer(sPosLoc, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(sUvLoc);
      gl.vertexAttribPointer(sUvLoc, 2, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(sEdgeLoc);
      gl.vertexAttribPointer(sEdgeLoc, 1, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(sSpecLoc);
      gl.vertexAttribPointer(sSpecLoc, 1, gl.FLOAT, false, stride, 20);
      gl.enableVertexAttribArray(sSeamLoc);
      gl.vertexAttribPointer(sSeamLoc, 1, gl.FLOAT, false, stride, 24);

      gl.uniform1i(sTexLoc, texUnit);
      gl.uniform1f(sIsLetterLoc, isLetter ? 1.0 : 0.0);
      gl.uniform1f(sAlphaLoc, alpha);

      gl.drawArrays(gl.TRIANGLES, 0, verts.length / 7);
      gl.disable(gl.BLEND);
    };

    let rafId = 0;
    let lastTs = performance.now();
    const startTs = lastTs;

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      if (texturesDirtyRef.current) {
        uploadTextures();
      }
      if (crackTexDirtyRef.current) {
        uploadCrackTexture();
      }

      mouseSmoothRef.current.x +=
        (mouseTargetRef.current.x - mouseSmoothRef.current.x) * Math.min(1, dt * 8.5);
      mouseSmoothRef.current.y +=
        (mouseTargetRef.current.y - mouseSmoothRef.current.y) * Math.min(1, dt * 8.5);

      const { w, h } = stageSizeRef.current;
      const curr = phaseRef.current;
      const elapsed = now - phaseStartRef.current;

      const modeVal =
        curr === 'idle' || curr === 'cracked_1' || curr === 'cracked_2'
          ? 0.0
          : curr === 'restored'
            ? 2.0
            : 1.0;

      const crackVal = curr === 'cracked_1' ? 1.0 : curr === 'cracked_2' ? 2.0 : 0.0;

      // Smooth 250ms crossfade opacity for razor-sharp white REWIND wordmark
      const crossfadeT =
        curr === 'restored' ? Math.min(1, elapsed / CROSSFADE_MS) : 0;
      const wordAlpha = curr === 'restored' ? easeSilkBezier(crossfadeT) : 0;

      // Smooth 140ms dissolution of the fractured pane on shatter start (zero sudden flash)
      const shatterFade =
        curr === 'shattering' ? Math.max(0, 1 - easeSilkBezier(Math.min(1, elapsed / 140))) : 0;

      // Specular light sweep starts gracefully right after the 250ms crossfade completes
      const sweepElapsed = Math.max(0, elapsed - CROSSFADE_MS * 0.5);
      const sweepPos =
        curr === 'restored'
          ? -0.35 + Math.min(1.0, sweepElapsed / SWEEP_MS) * 1.95
          : -0.5;

      // 1. Draw Full-Screen Quad
      gl.useProgram(glassProg);
      gl.disable(gl.BLEND);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);

      gl.enableVertexAttribArray(gPosLoc);
      gl.vertexAttribPointer(gPosLoc, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(gUvLoc);
      gl.vertexAttribPointer(gUvLoc, 2, gl.FLOAT, false, 16, 8);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, wordTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, crackTex);

      gl.uniform1i(gSceneLoc, 0);
      gl.uniform1i(gWordLoc, 1);
      gl.uniform1i(gCrackTexLoc, 2);
      gl.uniform2f(gResLoc, canvas.width, canvas.height);
      gl.uniform1f(gTimeLoc, (now - startTs) * 0.001);
      gl.uniform2f(gMouseLoc, mouseSmoothRef.current.x, mouseSmoothRef.current.y);
      gl.uniform1f(gCrackLoc, crackVal);
      gl.uniform1f(gModeLoc, modeVal);
      gl.uniform1f(gSweepLoc, sweepPos);
      gl.uniform1f(gWordAlphaLoc, wordAlpha);
      gl.uniform1f(gShatterFadeLoc, shatterFade);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // 2. Silky Smooth Shatter -> 250ms Hover -> Magnetic Rewind -> 250ms Crossfade
      if (curr === 'shattering') {
        const t = Math.min(1, elapsed / BLAST_MS);
        const eased = easeSilkBezier(t);
        const borderVerts: number[] = [];
        const centerVerts: number[] = [];

        for (const s of shardsRef.current) {
          s.x = s.cx + (s.blastTargetX - s.cx) * eased;
          s.y = s.cy + (s.blastTargetY - s.cy) * eased;
          s.rotZ = s.blastRotZ * eased;
          s.rotX = s.blastRotX * eased;
          s.rotY = s.blastRotY * eased;

          const targetArr = s.role === 'border' ? borderVerts : centerVerts;
          appendShardTriangles(
            targetArr,
            s.poly,
            s.x,
            s.y,
            s.cx,
            s.cy,
            s.rotX,
            s.rotY,
            s.rotZ,
            1.0,
            w,
            h,
            1.0,
          );
        }

        drawShardBatch(borderVerts, 0, false, 1.0 - eased * 0.35);
        drawShardBatch(centerVerts, 0, false, 1.0);

        if (t >= 1) {
          for (const s of shardsRef.current) {
            s.frozenX = s.x;
            s.frozenY = s.y;
            s.frozenRotZ = s.rotZ;
            s.frozenRotX = s.rotX;
            s.frozenRotY = s.rotY;
          }
          setPhaseSynced('frozen', now);
        }
      } else if (curr === 'frozen') {
        const hoverT = Math.min(1, elapsed / FREEZE_MS);
        const hoverWave = Math.sin(hoverT * Math.PI);
        const borderFade = Math.max(0, (1 - hoverT) * 0.65);
        const borderVerts: number[] = [];
        const centerVerts: number[] = [];

        for (const s of shardsRef.current) {
          const hx = s.frozenX + s.hoverDriftX * hoverWave;
          const hy = s.frozenY + s.hoverDriftY * hoverWave;
          const hRotZ = s.frozenRotZ + s.hoverDriftX * 0.004 * hoverWave;

          if (s.role === 'border') {
            if (borderFade > 0.01) {
              appendShardTriangles(
                borderVerts,
                s.poly,
                hx,
                hy,
                s.cx,
                s.cy,
                s.frozenRotX,
                s.frozenRotY,
                hRotZ,
                1.0,
                w,
                h,
                1.0,
              );
            }
          } else {
            appendShardTriangles(
              centerVerts,
              s.poly,
              hx,
              hy,
              s.cx,
              s.cy,
              s.frozenRotX,
              s.frozenRotY,
              hRotZ,
              1.0,
              w,
              h,
              1.0,
            );
          }
        }

        drawShardBatch(borderVerts, 0, false, borderFade);
        drawShardBatch(centerVerts, 0, false, 1.0);

        if (elapsed >= FREEZE_MS) {
          const wCanvas = wordCanvasRef.current;
          const centerShards = shardsRef.current.filter((s) => s.role === 'center');
          if (wCanvas) {
            letterFacetsRef.current = buildMassiveLetterFacets(
              wCanvas,
              restoredRectRef.current,
              w,
              h,
              centerShards.length > 0 ? centerShards : shardsRef.current,
            );
          }
          setPhaseSynced('rewinding', now);
        }
      } else if (curr === 'rewinding') {
        const pullT = Math.min(1, elapsed / REWIND_MS);
        if (progressBarRef.current) {
          progressBarRef.current.style.transform = `scaleX(${Math.max(0, 1 - pullT)})`;
        }

        // Smooth cross-morph from hovering glass slabs into magnetic rewinding glass letter shards (zero pop)
        const handoffDur = 240;
        const facetFadeIn = easeSilkBezier(Math.min(1, elapsed / handoffDur));
        if (elapsed < handoffDur) {
          const handoffOut = 1 - facetFadeIn;
          const rect = restoredRectRef.current;
          const cX = rect.x + rect.w * 0.5;
          const cY = rect.y + rect.h * 0.5;
          const handoffVerts: number[] = [];

          for (const s of shardsRef.current) {
            if (s.role !== 'center') continue;
            const sx = s.frozenX + (cX - s.frozenX) * facetFadeIn * 0.24;
            const sy = s.frozenY + (cY - s.frozenY) * facetFadeIn * 0.24;
            appendShardTriangles(
              handoffVerts,
              s.poly,
              sx,
              sy,
              s.cx,
              s.cy,
              s.frozenRotX * handoffOut,
              s.frozenRotY * handoffOut,
              s.frozenRotZ * handoffOut,
              1.0,
              w,
              h,
              1.0,
            );
          }
          drawShardBatch(handoffVerts, 0, false, handoffOut);
        }

        // Translucent icy glass letter facets gliding magnetically with cubic-bezier(0.22, 1, 0.36, 1)
        const facetVerts: number[] = [];
        for (const f of letterFacetsRef.current) {
          const localT = Math.max(0, Math.min(1, (pullT - f.delay) / (1 - f.delay)));
          const eased = easeSilkBezier(localT);
          const curX = f.startX + (f.targetX - f.startX) * eased;
          const curY = f.startY + (f.targetY - f.startY) * eased;
          const curRotZ = f.startRotZ * (1 - eased);
          const curRotX = f.startRotX * (1 - eased);
          const curRotY = f.startRotY * (1 - eased);
          const curScale = f.startScale + (1 - f.startScale) * eased;
          const seamFade = Math.max(0, 1 - eased);

          appendShardTriangles(
            facetVerts,
            f.poly,
            curX,
            curY,
            f.targetX,
            f.targetY,
            curRotX,
            curRotY,
            curRotZ,
            curScale,
            w,
            h,
            seamFade,
          );
        }
        drawShardBatch(facetVerts, 1, true, facetFadeIn);

        if (elapsed >= REWIND_MS) {
          setPhaseSynced('restored', now);
        }
      } else if (curr === 'restored' && crossfadeT < 1 && letterFacetsRef.current.length > 0) {
        // Seamless 250ms opacity crossfade: locked glass letter shards dissolve smoothly out as white REWIND fades in
        const shardFadeOut = Math.max(0, 1 - wordAlpha);
        if (shardFadeOut > 0.005) {
          const lockedVerts: number[] = [];
          for (const f of letterFacetsRef.current) {
            appendShardTriangles(
              lockedVerts,
              f.poly,
              f.targetX,
              f.targetY,
              f.targetX,
              f.targetY,
              0,
              0,
              0,
              1.0,
              w,
              h,
              0.0,
            );
          }
          drawShardBatch(lockedVerts, 1, true, shardFadeOut);
        }
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncSize);
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(shardBuf);
      gl.deleteTexture(sceneTex);
      gl.deleteTexture(wordTex);
      gl.deleteTexture(crackTex);
      gl.deleteProgram(glassProg);
      gl.deleteProgram(shardProg);
    };
  }, [heroSectionRef, setPhaseSynced]);

  const isSheetIntact = phase === 'idle' || phase === 'cracked_1' || phase === 'cracked_2';
  const isRevealed = phase === 'restored';
  const restoredRect = computeRestoredWordRect(stageSize.w, stageSize.h, measuredBBox);
  const ctaTopPx = restoredRect.y + restoredRect.h + 26;

  return (
    <section
      ref={heroSectionRef}
      id="hero"
      onClick={handleGlassClick}
      onMouseMove={handleMouseMove}
      className={`relative w-full min-h-screen flex flex-col items-center overflow-hidden select-none ${
        isSheetIntact ? 'cursor-pointer' : 'cursor-default'
      }`}
      style={{
        transform:
          shakeOffset.x !== 0 || shakeOffset.y !== 0
            ? `translate3d(${shakeOffset.x}px, ${shakeOffset.y}px, 0)`
            : undefined,
      }}
    >
      {/* Hidden glyph measurement SVG for exact idle-to-restored proportion parity */}
      <svg
        aria-hidden="true"
        className="absolute w-0 h-0 overflow-hidden pointer-events-none opacity-0"
      >
        <text
          ref={measureTextRef}
          x="0"
          y="0"
          fontFamily="'Plus Jakarta Sans', -apple-system, sans-serif"
          fontWeight="800"
          fontSize="200"
          letterSpacing="-8"
        >
          REWIND
        </text>
      </svg>

      {/* =====================================================================
          SINGLE FULL-SCREEN 60 FPS WEBGL GLSL CANVAS (100vw x 100vh)
      ===================================================================== */}
      {!webglFailed ? (
        <canvas
          ref={canvasRef}
          aria-label="Interactive icy crystal frosted glass hero with REWIND wordmark"
          className="absolute inset-0 z-0 w-full h-full block pointer-events-none"
        />
      ) : (
        <div className="absolute inset-0 z-0 flex items-center justify-center bg-[#04060A]">
          <span className="font-display font-extrabold text-[18vw] tracking-[-0.04em] text-[#ECFEFF]">
            REWIND
          </span>
        </div>
      )}

      {/* =====================================================================
          PER-SECTION SEAMLESS JAGGED SIDE & TOP GLASS BORDERS (VISIBLE ONCE BROKEN)
      ===================================================================== */}
      {!isSheetIntact && (
        <>
          <SectionGlassBorders visible maskId="hero" />
          <div aria-hidden="true" className="absolute inset-0 z-10 pointer-events-none">
            <div
              className="absolute top-0 left-0 right-0 h-[82px]"
              style={{
                clipPath:
                  'polygon(0% 0%, 100% 0%, 100% 90%, 91% 52%, 82% 76%, 68% 36%, 54% 58%, 38% 34%, 23% 68%, 11% 46%, 0% 92%)',
                WebkitClipPath:
                  'polygon(0% 0%, 100% 0%, 100% 90%, 91% 52%, 82% 76%, 68% 36%, 54% 58%, 38% 34%, 23% 68%, 11% 46%, 0% 92%)',
                background:
                  'linear-gradient(128deg, rgba(225, 242, 250, 0.28) 0%, rgba(195, 228, 242, 0.18) 48%, rgba(235, 248, 255, 0.26) 72%, rgba(195, 228, 242, 0.20) 100%)',
                backdropFilter: 'blur(16px) saturate(140%)',
                WebkitBackdropFilter: 'blur(16px) saturate(140%)',
              }}
            />
            <svg
              viewBox="0 0 1000 100"
              preserveAspectRatio="none"
              className="absolute top-0 left-0 right-0 w-full h-[82px]"
            >
              <polyline
                points="0,92 110,46 230,68 380,34 540,58 680,36 820,76 910,52 1000,90"
                fill="none"
                stroke="rgba(4, 10, 18, 0.48)"
                strokeWidth="1.2"
                strokeLinejoin="round"
                transform="translate(0, -1)"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points="0,92 110,46 230,68 380,34 540,58 680,36 820,76 910,52 1000,90"
                fill="none"
                stroke="rgba(235, 248, 255, 0.85)"
                strokeWidth="1.25"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
        </>
      )}

      {/* =====================================================================
          RESTORED SUBHEADLINE + PRIMARY CTAs (REVEALED BELOW EXACT-PROPORTION REWIND)
      ===================================================================== */}
      {isRevealed && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
          className="relative z-20 w-full flex flex-col items-center text-center px-6 pb-12"
          style={{ paddingTop: `${ctaTopPx}px` }}
        >
          <p className="text-[18px] sm:text-[21px] font-medium leading-[1.45] text-[#CBD5E1] max-w-[600px] [text-wrap:balance]">
            The undo button for AI. Let agents act—never fear a mistake.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3.5">
            <button
              type="button"
              onClick={onTrySandbox}
              className="icy-crystal-cta inline-flex items-center gap-2 px-6 py-3 text-[14px] font-semibold transition-all cursor-pointer whitespace-nowrap"
            >
              <span>Try Live Sandbox</span>
              <ArrowRight className="w-4 h-4 text-[#A5F3FC]" />
            </button>

            <button
              type="button"
              onClick={onGetStarted}
              className="inline-flex items-center gap-2 px-6 py-3 border border-[#67E8F9]/30 hover:border-[#67E8F9]/65 bg-[#67E8F9]/[0.06] hover:bg-[#67E8F9]/[0.14] text-[#F4F8FF] text-[14px] font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>Get Started</span>
            </button>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-mono text-[11.5px] tracking-[0.1em] tabular-nums">
            <span className="text-[#34D399]">CHECKPOINT #00 RESTORED (12ms)</span>
            <span aria-hidden="true" className="text-white/25">
              ·
            </span>
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 text-[#94A3B8] hover:text-[#F4F8FF] transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Replay Shatter</span>
            </button>
          </div>
        </motion.div>
      )}

      {/* =====================================================================
          BOTTOM MONOSPACE INTERACTION PROMPT / REWIND TELEMETRY
      ===================================================================== */}
      {!isRevealed && (
        <div className="absolute bottom-8 left-0 right-0 z-20 flex flex-col items-center justify-center px-6 pointer-events-none">
          {phase === 'idle' && (
            <p className="font-mono text-[12px] tracking-[0.16em] text-[#ECFEFF] tabular-nums drop-shadow-[0_1px_12px_rgba(4,6,10,0.92)]">
              [ CLICK GLASS TO BREAK · 0/3 ]
            </p>
          )}

          {phase === 'cracked_1' && (
            <p className="font-mono text-[12px] tracking-[0.16em] text-white tabular-nums drop-shadow-[0_1px_12px_rgba(4,6,10,0.92)]">
              [ CLICK GLASS TO BREAK · {clicks}/3 ]
            </p>
          )}

          {phase === 'cracked_2' && (
            <p className="font-mono text-[12px] tracking-[0.16em] text-[#FCD34D] tabular-nums drop-shadow-[0_1px_12px_rgba(4,6,10,0.95)]">
              [ FRACTURE CRITICAL · CLICK TO SHATTER · 2/3 ]
            </p>
          )}

          {(phase === 'shattering' || phase === 'frozen') && (
            <p className="font-mono text-[12px] tracking-[0.15em] text-[#E0F2FE] tabular-nums">
              STATE CORRUPTED → REWINDING TO CHECKPOINT #00
            </p>
          )}

          {phase === 'rewinding' && (
            <div className="flex flex-col items-center gap-2 w-[310px] sm:w-[360px]">
              <p className="font-mono text-[12px] tracking-[0.15em] text-[#A5F3FC] tabular-nums">
                STATE CORRUPTED → REWINDING TO CHECKPOINT #00
              </p>
              <div className="w-full h-[2px] bg-[#67E8F9]/20 overflow-hidden">
                <div
                  ref={progressBarRef}
                  className="h-full w-full bg-gradient-to-r from-[#34D399] to-[#67E8F9] origin-left"
                  style={{ transform: 'scaleX(1)' }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
