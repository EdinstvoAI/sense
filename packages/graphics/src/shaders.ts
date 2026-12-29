import { GRAPHICS_LIMITS } from './types.js';
import type { EngineError, Result, WebGL2LikeContext } from './types.js';

export interface TrustedShaderSource {
  readonly id: string;
  readonly vertex: string;
  readonly fragment: string;
  readonly uniforms: readonly string[];
}

export interface CompiledShaderProgram {
  readonly id: string;
  readonly program: unknown;
  readonly uniforms: Readonly<Record<string, unknown>>;
}

export interface ShaderManager {
  hasTrustedProgram(programId: string): boolean;
  precompile(programId: string): Result<CompiledShaderProgram, EngineError>;
  get(programId: string): CompiledShaderProgram | null;
  activeCount(): number;
  invalidateOnContextLost(): void;
  disposeAll(): void;
}

const FOUNDATION_VERTEX_GLSL = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Доверенный процедурный GLSL ES 3.00 шейдер фундамента графической подсистемы (v0.3.0).
 * 3-слойный конструктор:
 * - u_layers.x (background): 0=silk-veil, 1=mist-field, 2=frosted-glass, 3=deep-bloom
 * - u_layers.y (motif): 0=none, 1=botanical-bloom, 2=optical-mist, 3=infinite-glass, 4=pastel-smoke
 * - u_layers.z (optics): 0=paper-grain, 1=chromatic-veil, 2=frosted-bloom, 3=clean-light
 */
const FOUNDATION_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform float u_seed;
uniform float u_complexity;
uniform vec2 u_resolution;
uniform vec4 u_sem0; // energy, valence, tension, warmth
uniform vec4 u_sem1; // depth, density, organic, motion
uniform vec4 u_sem2; // complexity, rhythm, variation, reserved
uniform vec4 u_layers; // backgroundId, motifId, opticsId, motifCount (1..5)

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33 + u_seed * 0.0017);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p, int octaves) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(0.0001, k), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(0.0001, dot(ba, ba)), 0.0, 1.0);
  return length(pa - ba * h);
}

float silkLayer(vec2 p, float t, float organic, float density, int octaves, float layerOffset) {
  vec2 q = vec2(
    fbm(p + vec2(0.0, layerOffset) + vec2(t * 0.18, -t * 0.12), octaves),
    fbm(p + vec2(5.2, 1.3 + layerOffset) + vec2(-t * 0.14, t * 0.16), octaves)
  );
  vec2 r = p + (q - 0.5) * (0.95 + organic * 0.85);
  float ridge = fbm(r * (1.25 + density * 0.75) + vec2(t * 0.09, -t * 0.07), octaves);
  float fold = sin((r.y * 3.2 + ridge * 4.6 + layerOffset) * 1.45) * 0.5 + 0.5;
  return smoothstep(0.18, 0.88, mix(ridge, fold, 0.52));
}

void main() {
  float aspect = u_resolution.x / max(1.0, u_resolution.y);
  // Адаптивная нормализация координат: композиция подстраивается под любую область (квадрат, портрет, широкий экран)
  float fitScale = min(aspect, 1.0);
  vec2 uv = (v_uv - 0.5) * vec2(aspect, 1.0) / max(0.45, fitScale);

  float energy = u_sem0.x;
  float valence = u_sem0.y;
  float tension = u_sem0.z;
  float warmth = u_sem0.w;
  float depth = u_sem1.x;
  float density = u_sem1.y;
  float organic = u_sem1.z;
  float motion = u_sem1.w;
  float rhythm = u_sem2.y;
  float variation = u_sem2.z;

  int bgId = int(floor(u_layers.x + 0.5));
  int motifId = int(floor(u_layers.y + 0.5));
  int opticsId = int(floor(u_layers.z + 0.5));
  int motifCount = clamp(int(floor(u_layers.w + 0.5)), 1, 5);

  int octaves = u_complexity > 1.5 ? 5 : (u_complexity > 0.5 ? 4 : 3);
  float t = u_time * (0.18 + motion * 0.45);
  float breathe = 0.5 + 0.5 * sin(u_time * (0.50 + rhythm * 1.2));

  // Чистые художественные палитры.
  vec3 cobaltDeep = vec3(0.06, 0.17, 0.46);
  vec3 cobaltSoft = vec3(0.30, 0.56, 0.88);
  vec3 tealDeep = vec3(0.05, 0.36, 0.46);
  vec3 tealSoft = vec3(0.42, 0.80, 0.74);
  vec3 roseDeep = vec3(0.95, 0.44, 0.68);
  vec3 roseSoft = vec3(0.99, 0.78, 0.88);

  float w1 = smoothstep(0.0, 0.55, warmth);
  float w2 = smoothstep(0.45, 1.0, warmth);
  vec3 deepCol = mix(mix(cobaltDeep, tealDeep, w1), roseDeep, w2);
  vec3 softCol = mix(mix(cobaltSoft, tealSoft, w1), roseSoft, w2);
  vec3 paperBg = mix(vec3(0.95, 0.96, 0.98), vec3(0.99, 0.96, 0.97), valence);

  // --- СЛОЙ 1: ФОН / ПОЛЕ ---
  float zoom = 1.15 + depth * 0.40 - breathe * 0.05;
  vec2 p0 = uv * zoom;
  float disp = (0.006 + tension * 0.012) * (0.5 + 0.5 * length(uv));
  float sG = silkLayer(p0, t, organic, density, octaves, 0.0);
  float midLayer = silkLayer(p0 * 1.38 + vec2(0.4, -0.3), t * 1.1, organic, density, max(2, octaves - 1), 2.4);
  float deepLayer = silkLayer(p0 * 0.72 + vec2(-0.25, 0.35), t * 0.7, organic, density, max(2, octaves - 1), 5.1);

  vec3 col = paperBg;
  if (bgId == 0) {
    // silk-veil: чистые воздушные пастельные вуали на молочном фоне
    float radial = length(uv * vec2(0.85, 1.05));
    float focusMask = smoothstep(1.30, 0.08, radial * (0.95 - depth * 0.2));
    float opticalVeil = clamp((sG * 0.50 + midLayer * 0.30 + deepLayer * 0.25) * (0.65 + 0.35 * focusMask), 0.0, 1.0);
    vec3 pigment = mix(softCol, deepCol, smoothstep(0.35, 0.92, opticalVeil));
    float alpha = clamp(opticalVeil * (0.45 + 0.28 * energy) + deepLayer * 0.10, 0.0, 0.82);
    col = mix(paperBg, pigment, alpha);
  } else if (bgId == 1) {
    // mist-field: благородный изумрудно-кобальтовый туман (референс №1)
    float mist = fbm(uv * vec2(1.0, 1.3) + vec2(t * 0.10, -t * 0.06), octaves);
    vec3 leftJade = vec3(0.56, 0.86, 0.78);
    vec3 topMist = vec3(0.92, 0.97, 0.96);
    vec3 rightIndigo = vec3(0.05, 0.14, 0.32);
    vec3 botGlow = vec3(0.80, 0.91, 0.89);
    float horiz = smoothstep(-0.85, 0.75, uv.x + (mist - 0.5) * 0.35);
    float vert = smoothstep(-0.55, 0.50, uv.y + (mist - 0.5) * 0.22);
    vec3 bgTop = mix(leftJade, rightIndigo, horiz * 0.85);
    bgTop = mix(bgTop, topMist, smoothstep(0.25, 0.95, vert) * (1.0 - horiz * 0.55));
    col = mix(botGlow, bgTop, smoothstep(-0.52, 0.08, uv.y + (mist - 0.5) * 0.14));
  } else if (bgId == 2) {
    // frosted-glass: чистый галерейный светло-серый матовый фон (референс №2)
    vec3 galleryTop = vec3(0.91, 0.92, 0.92);
    vec3 galleryBot = vec3(0.95, 0.95, 0.95);
    col = mix(galleryBot, galleryTop, smoothstep(-0.45, 0.55, uv.y));
  } else {
    // deep-bloom: нежная корейская акварельная бумага (розовый верх -> жемчужно-серый низ)
    float wash = fbm(uv * 1.4 + vec2(t * 0.07, -t * 0.05), max(2, octaves - 1));
    vec3 blushTop = vec3(0.99, 0.90, 0.93);
    vec3 pearlBot = vec3(0.90, 0.92, 0.95);
    col = mix(pearlBot, blushTop, smoothstep(-0.50, 0.45, uv.y + (wash - 0.5) * 0.25));
    col = mix(col, vec3(0.99, 0.97, 0.98), 0.25);
  }

  // --- СЛОЙ 2: ПРОЦЕДУРНЫЙ ОБРАЗ (чистая пастель, мягкая оптика, аккуратность) ---
  if (motifId == 1) {
    // botanical-bloom: 1..5 пастельных пионов/магнолий с индивидуальными оттенками и тонами, чтобы не сливались
    col = mix(vec3(0.97, 0.96, 0.97), vec3(0.99, 0.96, 0.95), smoothstep(-0.5, 0.5, uv.y));
    float rotBase = u_time * (0.04 + motion * 0.08);

    for (int fi = 0; fi < 5; fi++) {
      if (fi >= motifCount) break;
      float fIdx = float(fi);

      // Органичная раскладка для 1..5 цветков, адаптивно подстраивается под горизонтальную и вертикальную область!
      float spreadX = clamp(aspect * 0.42, 0.24, 0.46);
      float spreadY = aspect < 0.9 ? 0.30 : 0.16;
      vec2 basePos = vec2(0.0, 0.0);
      float sizeMul = 1.0;
      if (motifCount == 2) {
        basePos = fi == 0 ? vec2(-spreadX * 0.58, spreadY * 0.35) : vec2(spreadX * 0.62, -spreadY * 0.38);
        sizeMul = fi == 0 ? 0.86 : 0.74;
      } else if (motifCount == 3) {
        basePos = fi == 0 ? vec2(0.0, spreadY * 0.25)
                : (fi == 1 ? vec2(-spreadX * 0.88, -spreadY * 0.55) : vec2(spreadX * 0.86, spreadY * 0.58));
        sizeMul = fi == 0 ? 0.86 : (fi == 1 ? 0.68 : 0.64);
      } else if (motifCount == 4) {
        basePos = fi == 0 ? vec2(-spreadX * 0.72, spreadY * 0.72)
                : (fi == 1 ? vec2(spreadX * 0.68, spreadY * 0.62)
                : (fi == 2 ? vec2(-spreadX * 0.48, -spreadY * 0.92) : vec2(spreadX * 0.78, -spreadY * 0.85)));
        sizeMul = fi == 0 ? 0.76 : (fi == 1 ? 0.70 : (fi == 2 ? 0.62 : 0.58));
      } else if (motifCount >= 5) {
        basePos = fi == 0 ? vec2(0.0, 0.02)
                : (fi == 1 ? vec2(-spreadX * 0.95, spreadY * 0.82)
                : (fi == 2 ? vec2(spreadX * 0.95, spreadY * 0.72)
                : (fi == 3 ? vec2(-spreadX * 0.72, -spreadY * 1.02) : vec2(spreadX * 0.76, -spreadY * 0.96))));
        sizeMul = fi == 0 ? 0.78 : (fi == 1 ? 0.62 : (fi == 2 ? 0.60 : (fi == 3 ? 0.56 : 0.54)));
      }

      vec2 driftPos = vec2(sin(u_time * 0.22 + fIdx * 1.9) * 0.018, cos(u_time * 0.19 + fIdx * 2.3) * 0.014);
      float bloomScale = (0.82 + 0.22 * energy + 0.05 * sin(u_time * (0.5 + rhythm) + fIdx * 1.4)) * sizeMul;
      vec2 p = (uv - (basePos + driftPos)) / bloomScale;

      float r = length(p);
      if (r > 0.75) continue;
      float ang = atan(p.y, p.x);

      // У каждого цветка свой деликатный пастельный оттенок и тон (не сливаются!)
      vec3 cOuter = vec3(0.98, 0.86, 0.89); // 0: пудрово-розовый пион
      vec3 cMid   = vec3(0.96, 0.74, 0.81);
      vec3 cInner = vec3(0.92, 0.60, 0.71);
      vec3 cHeart = vec3(0.99, 0.93, 0.88);
      if (fi == 1) {
        // 1: нежный персиково-коралловый (теплее)
        cOuter = vec3(0.99, 0.88, 0.84);
        cMid   = vec3(0.97, 0.76, 0.70);
        cInner = vec3(0.93, 0.62, 0.56);
        cHeart = vec3(1.00, 0.95, 0.86);
      } else if (fi == 2) {
        // 2: дымчато-лавандовый (прохладнее)
        cOuter = vec3(0.92, 0.88, 0.97);
        cMid   = vec3(0.82, 0.77, 0.92);
        cInner = vec3(0.71, 0.65, 0.85);
        cHeart = vec3(0.97, 0.94, 0.98);
      } else if (fi == 3) {
        // 3: пыльно-ягодный / глубокий румянец (темнее по тону)
        cOuter = vec3(0.95, 0.82, 0.86);
        cMid   = vec3(0.88, 0.66, 0.74);
        cInner = vec3(0.79, 0.50, 0.61);
        cHeart = vec3(0.98, 0.90, 0.89);
      } else if (fi == 4) {
        // 4: светлый абрикосово-шалфейный крем (светлее по тону)
        cOuter = vec3(0.96, 0.91, 0.85);
        cMid   = vec3(0.94, 0.82, 0.74);
        cInner = vec3(0.88, 0.71, 0.63);
        cHeart = vec3(1.00, 0.97, 0.91);
      }

      float aura = smoothstep(0.62, 0.04, r);
      col = mix(col, mix(col, cOuter, 0.55), aura * 0.42);

      float softWarp = (fbm(p * 2.2 + vec2(t * 0.12 + fIdx * 2.7, -t * 0.09), max(2, octaves - 1)) - 0.5) * (0.07 + organic * 0.06);
      float dirRot = mod(fIdx, 2.0) < 0.5 ? 1.0 : -1.0;

      for (int tier = 0; tier < 3; tier++) {
        float ft = float(tier);
        float a = ang + rotBase * dirRot * (1.0 - ft * 0.28) + ft * 0.628 + fIdx * 0.85;
        float lobe = 0.5 + 0.5 * cos(a * 5.0 + sin(a * 2.0 + ft * 1.7 + fIdx) * 0.25);
        float baseR = mix(0.30, 0.13, ft * 0.48);
        float petalR = baseR + mix(0.14, 0.07, ft * 0.48) * pow(lobe, 0.85) + softWarp * (1.0 - ft * 0.25);
        float edgeSoft = mix(0.105, 0.06, ft * 0.45);
        float mask = smoothstep(petalR + edgeSoft, petalR - edgeSoft * 0.7, r);
        float radialGrad = smoothstep(petalR, 0.02, r);
        vec3 tierCol = tier == 0 ? mix(cOuter, cMid, radialGrad * 0.65)
                     : (tier == 1 ? mix(cMid, cInner, radialGrad * 0.62)
                                  : mix(cInner, cHeart, radialGrad * 0.75));
        tierCol += vec3(0.025, 0.02, 0.02) * (1.0 - radialGrad) * mask;
        col = mix(col, tierCol, mask * (0.48 + ft * 0.14));
      }

      float heartGlow = smoothstep(0.13, 0.0, r);
      col = mix(col, cHeart, heartGlow * 0.60);
    }
  } else if (motifId == 2) {
    // optical-mist: благородная пастельная акварельная глубина (шалфей, туманно-синий, жемчуг — без резкости)
    vec3 mistPearl = vec3(0.95, 0.96, 0.96);
    vec3 mistSage  = vec3(0.76, 0.87, 0.85);
    vec3 mistSlate = vec3(0.56, 0.69, 0.76);
    vec3 mistDeep  = vec3(0.36, 0.50, 0.60);

    float rotA = u_time * (0.06 + motion * 0.10);
    float ca = cos(rotA); float sa = sin(rotA);
    vec2 rp = mat2(ca, -sa, sa, ca) * uv;

    // Очень плавный, текучий шёлковый поток в расфокусе
    vec2 q = vec2(
      fbm(rp * 1.15 + vec2(t * 0.14, -t * 0.10), octaves),
      fbm(rp * 1.15 + vec2(-t * 0.11, t * 0.13) + 3.7, octaves)
    );
    vec2 wp = rp + (q - 0.5) * (0.70 + organic * 0.45);
    float d = length(wp * vec2(0.88, 1.0));

    // Мягкие, бархатные волны света без резких контрастов
    float waveA = 0.5 + 0.5 * sin(d * 4.2 - u_time * (0.45 + rhythm * 0.6) + q.x * 2.2);
    float waveB = fbm(wp * 1.55 + vec2(0.0, -t * 0.12), max(2, octaves - 1));
    float blend = smoothstep(0.15, 0.88, waveA * 0.55 + waveB * 0.45);
    float centerFocus = smoothstep(1.10, 0.05, d);

    vec3 optCol = mix(mistPearl, mistSage, smoothstep(0.05, 0.60, blend));
    optCol = mix(optCol, mistSlate, smoothstep(0.38, 0.82, blend) * centerFocus);
    optCol = mix(optCol, mistDeep, smoothstep(0.68, 0.98, blend) * centerFocus * 0.55);
    // Мягкий перламутровый свет в центре
    optCol = mix(optCol, vec3(0.97, 0.98, 0.98), smoothstep(0.45, 0.0, d) * (0.28 + 0.15 * energy));
    col = mix(mistPearl, optCol, 0.88);
  } else if (motifId == 3) {
    // infinite-glass: мягкое бесконечное погружение сквозь полупрозрачные перламутровые световые вуали
    // Никаких прямоугольных рамок — только плавные воздушные световые горизонты/волны глубины!
    col = mix(vec3(0.96, 0.97, 0.98), vec3(0.92, 0.94, 0.96), smoothstep(-0.5, 0.5, uv.y));
    float fall = fract(u_time * (0.075 + motion * 0.12));

    vec3 veilLight = vec3(0.98, 0.99, 0.99);
    vec3 veilMist  = vec3(0.82, 0.89, 0.91);
    vec3 veilTeal  = vec3(0.64, 0.78, 0.81);
    vec3 veilWarm  = vec3(0.91, 0.88, 0.92);

    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float z = fract(fall + fi / 6.0); // 0 = далеко в центре, 1 = плавно раскрывается и растворяется
      float radius = mix(0.06, 1.25, z * z);
      float fade = smoothstep(0.0, 0.25, z) * smoothstep(1.0, 0.65, z);

      float ang = atan(uv.y, uv.x);
      float wave = (fbm(uv * (1.8 / max(0.25, radius)) + vec2(t * 0.10, fi * 2.1), 2) - 0.5) * 0.18 * radius;
      float ringDist = abs(length(uv * vec2(0.82, 1.0)) - radius + wave);

      // Очень мягкая, широкая матовая световая волна (никаких тонких резких линий!)
      float softBand = smoothstep(0.22 * radius + 0.06, 0.0, ringDist) * fade;
      float innerGlow = smoothstep(radius + 0.12, radius - 0.20, length(uv * vec2(0.82, 1.0))) * fade * 0.14;

      vec3 layerCol = mod(fi, 2.0) < 0.5
        ? mix(veilMist, veilTeal, smoothstep(0.15, 0.85, z))
        : mix(veilLight, veilWarm, smoothstep(0.20, 0.85, z));

      col = mix(col, layerCol, softBand * (0.42 + 0.16 * density) + innerGlow);
    }
    // Спокойное светлое ядро в глубине портала
    col = mix(col, vec3(0.99, 0.99, 1.0), smoothstep(0.32, 0.0, length(uv)) * 0.55);
  } else if (motifId == 4) {
    // pastel-smoke: изящные шёлковые струи пастельного дыма на чистом светлом фоне
    vec3 bgPaper = mix(vec3(0.97, 0.96, 0.97), vec3(0.98, 0.97, 0.96), smoothstep(-0.5, 0.5, uv.y));
    col = bgPaper;

    vec3 smokeRose = vec3(0.92, 0.76, 0.82);
    vec3 smokeLav  = vec3(0.80, 0.81, 0.90);
    vec3 smokeSage = vec3(0.80, 0.88, 0.84);
    vec3 smokeDeep = vec3(0.68, 0.58, 0.68);

    // 3 плавно поднимающихся и извивающихся шёлковых потока дыма (domain-warped ribbons)
    for (int s = 0; s < 3; s++) {
      float fs = float(s);
      vec2 sp = uv + vec2((fs - 1.0) * 0.28, -u_time * (0.06 + motion * 0.08 + fs * 0.015));
      float q1 = fbm(sp * 1.45 + vec2(fs * 3.1, t * 0.12), max(2, octaves - 1));
      float q2 = fbm(sp * 2.35 + vec2(q1 * 1.8, -q1 * 1.4) + fs * 1.9, max(2, octaves - 1));

      // Мягкая извилистая струя дыма с плавным рассеиванием по краям
      float streamX = uv.x + (fs - 1.0) * 0.30 + (q1 - 0.5) * (0.58 + organic * 0.35) + (q2 - 0.5) * 0.22;
      float wisp = exp(-pow(streamX / (0.20 + 0.14 * density + 0.08 * q2), 2.0));
      // Внутренняя шёлковая слоистость дыма
      float filament = smoothstep(0.28, 0.82, q2) * 0.75 + 0.25;
      float smokeAlpha = wisp * filament * (0.48 + 0.18 * energy);

      vec3 sCol = s == 0 ? mix(smokeRose, smokeDeep, q2 * 0.35)
                : (s == 1 ? mix(smokeLav, smokeRose, q1 * 0.55)
                          : mix(smokeSage, smokeLav, q2 * 0.45));
      col = mix(col, sCol, clamp(smokeAlpha, 0.0, 0.72));
    }
    // Деликатное светлое дыхание сверху
    col = mix(col, bgPaper, smoothstep(0.25, 0.65, uv.y) * 0.30);
  }

  // --- СЛОЙ 3: ОПТИЧЕСКАЯ ОТДЕЛКА ---
  if (opticsId == 1) {
    float sR = silkLayer(p0 + vec2(disp, 0.0), t, organic, density, max(2, octaves - 1), 0.0);
    float sB = silkLayer(p0 - vec2(disp, 0.0), t, organic, density, max(2, octaves - 1), 0.0);
    col += (vec3(sR, sG, sB) - vec3(sG)) * (0.10 + tension * 0.12);
  } else if (opticsId == 2) {
    float vig = smoothstep(1.25, 0.25, length(uv * vec2(0.82, 1.0)));
    col = mix(col * 0.93, col, vig);
  }

  if (opticsId == 0 || opticsId == 2) {
    float grainAmt = opticsId == 0 ? (0.016 + organic * 0.010) : 0.010;
    float grain = (hash21(gl_FragCoord.xy + fract(u_time) * 17.0) - 0.5) * grainAmt;
    col += grain;
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const FOUNDATION_UNIFORMS = Object.freeze([
  'u_time',
  'u_seed',
  'u_complexity',
  'u_resolution',
  'u_sem0',
  'u_sem1',
  'u_sem2',
  'u_layers',
] as const);

export const FOUNDATION_SHADER_ID = 'sense.graphics.foundation.v1';

/**
 * Замкнутый реестр доверенных шейдеров. Произвольные/недоверенные GLSL-исходники запрещены.
 */
export const TRUSTED_SHADER_CATALOG: Readonly<Record<string, TrustedShaderSource>> = Object.freeze({
  [FOUNDATION_SHADER_ID]: Object.freeze({
    id: FOUNDATION_SHADER_ID,
    vertex: FOUNDATION_VERTEX_GLSL,
    fragment: FOUNDATION_FRAGMENT_GLSL,
    uniforms: FOUNDATION_UNIFORMS,
  }),
});

export function isTrustedShaderProgram(programId: string): boolean {
  return Object.hasOwn(TRUSTED_SHADER_CATALOG, programId);
}

/**
 * Менеджер шейдеров с белым списком доверенных программ, предварительной компиляцией,
 * кэшированием uniform-локаций и гарантированным освобождением ресурсов при ошибках.
 */
export function createShaderManager(
  gl: WebGL2LikeContext,
  catalog: Readonly<Record<string, TrustedShaderSource>> = TRUSTED_SHADER_CATALOG,
): ShaderManager {
  const compiled = new Map<string, CompiledShaderProgram>();

  function compileStage(type: number, source: string): Result<unknown, EngineError> {
    if (source.length > GRAPHICS_LIMITS.maxShaderSourceBytes) {
      return { ok: false, error: { code: 'capacity-exceeded' } };
    }
    const shader = gl.createShader(type);
    if (!shader) {
      return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: false } };
    }
    return { ok: true, value: shader };
  }

  return {
    hasTrustedProgram(programId: string): boolean {
      return Object.hasOwn(catalog, programId);
    },

    precompile(programId: string): Result<CompiledShaderProgram, EngineError> {
      if (!Object.hasOwn(catalog, programId)) {
        return {
          ok: false,
          error: { code: 'profile-program-unavailable', output: 'graphics', programId },
        };
      }
      const existing = compiled.get(programId);
      if (existing) {
        return { ok: true, value: existing };
      }
      if (compiled.size >= GRAPHICS_LIMITS.maxShaders) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }

      const spec = catalog[programId];
      const vert = compileStage(gl.VERTEX_SHADER, spec.vertex);
      if (!vert.ok) return vert;

      const frag = compileStage(gl.FRAGMENT_SHADER, spec.fragment);
      if (!frag.ok) {
        gl.deleteShader(vert.value);
        return frag;
      }

      const program = gl.createProgram();
      if (!program) {
        gl.deleteShader(vert.value);
        gl.deleteShader(frag.value);
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }

      gl.attachShader(program, vert.value);
      gl.attachShader(program, frag.value);
      gl.linkProgram(program);
      // Промежуточные объекты шейдеров освобождаются сразу после линковки.
      gl.deleteShader(vert.value);
      gl.deleteShader(frag.value);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: false } };
      }

      const uniforms: Record<string, unknown> = {};
      for (const name of spec.uniforms) {
        uniforms[name] = gl.getUniformLocation(program, name);
      }

      const entry: CompiledShaderProgram = Object.freeze({
        id: programId,
        program,
        uniforms: Object.freeze(uniforms),
      });
      compiled.set(programId, entry);
      return { ok: true, value: entry };
    },

    get(programId: string): CompiledShaderProgram | null {
      return compiled.get(programId) ?? null;
    },

    activeCount(): number {
      return compiled.size;
    },

    invalidateOnContextLost(): void {
      compiled.clear();
    },

    disposeAll(): void {
      const lost = gl.isContextLost();
      for (const entry of compiled.values()) {
        if (!lost) {
          gl.deleteProgram(entry.program);
        }
      }
      compiled.clear();
    },
  };
}
