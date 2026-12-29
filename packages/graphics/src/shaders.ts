import { GRAPHICS_LIMITS } from './types.js';
import type { EngineError, Result, WebGL2LikeContext } from './types.js';

export interface VisualStyleInput {
  /** Уникальный идентификатор стилистики (3..64 символа: строчные латинские буквы, цифры, точка, дефис, подчёркивание). */
  readonly id: string;
  /** Фрагментный GLSL ES 3.00 шейдер (#version 300 es, до 32 КБ). */
  readonly fragment: string;
  /** Опциональный вершинный GLSL ES 3.00 шейдер (по умолчанию полноэкранный квад FOUNDATION_VERTEX_GLSL). */
  readonly vertex?: string;
  /** Опциональные дополнительные uniform-имена поверх стандартного контракта Sense (до 16). */
  readonly extraUniforms?: readonly string[];
}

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

export const FOUNDATION_VERTEX_GLSL = `#version 300 es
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
uniform vec4 u_themeSurface;   // rgb = surface,   w = themeActive (0 or 1)
uniform vec4 u_themePrimary;   // rgb = primary,   w = themeGrain (0..1)
uniform vec4 u_themeSecondary; // rgb = secondary, w = themeContrast (0..1)
uniform vec4 u_themeHighlight; // rgb = highlight, w = reserved
uniform vec4 u_themeShadow;    // rgb = shadow,    w = reserved
uniform vec4 u_effects0;       // grain, bloom, soften, glass
uniform vec4 u_effects1;       // starlight, vignette, hasEffects, layerCount
uniform vec4 u_layerPos[8];    // x, y, scaleX, scaleY
uniform vec4 u_layerOpt[8];    // kind*16 + shape, angle, blur, glow
uniform vec4 u_layerColA[8];   // rgb = colorA, w = opacity
uniform vec4 u_layerColB[8];   // rgb = colorB, w = symmetry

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
  vec2 rawUv = (v_uv - 0.5) * vec2(aspect, 1.0) / max(0.45, fitScale);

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

  float hasEffects = step(0.5, u_effects1.z);
  float efGrain    = mix(0.38, u_effects0.x, hasEffects);
  float efBloom    = mix(0.32, u_effects0.y, hasEffects);
  float efSoften   = mix(0.35, u_effects0.z, hasEffects);
  float efGlass    = mix(0.00, u_effects0.w, hasEffects);
  float efStar     = mix(0.00, u_effects1.x, hasEffects);
  float efVignette = mix(0.12, u_effects1.y, hasEffects);
  float efColorBlend = clamp(u_themeHighlight.w, 0.0, 1.0);
  int layerCount   = clamp(int(floor(u_effects1.w + 0.5)), 0, 8);

  // Преломление рифлёного/матового стекла (glass-refraction) + воздушная диффузия краёв (airbrush)
  vec2 uv = rawUv;
  if (efGlass > 0.005) {
    float flute = sin(uv.x * (22.0 + density * 14.0) + u_time * 0.35);
    float lensWave = cos(uv.y * 9.0 - u_time * 0.25) * 0.35;
    uv.x += (flute * 0.022 + lensWave * 0.012) * efGlass;
    uv.y += sin(uv.x * 11.0 + uv.y * 7.0 + u_time * 0.20) * 0.010 * efGlass;
  }
  vec2 airJitter = vec2(
    hash21(gl_FragCoord.xy + vec2(11.3, 4.7)) - 0.5,
    hash21(gl_FragCoord.xy + vec2(29.1, 17.9)) - 0.5
  ) * (0.004 + efGrain * 0.016) * (0.5 + efSoften * 0.9);
  vec2 suv = uv + airJitter;

  int octaves = u_complexity > 1.5 ? 5 : (u_complexity > 0.5 ? 4 : 3);
  float t = u_time * (0.18 + motion * 0.45);
  float breathe = 0.5 + 0.5 * sin(u_time * (0.50 + rhythm * 1.2));

  float hasTheme = step(0.5, u_themeSurface.w);
  vec3 thSurface   = u_themeSurface.rgb;
  vec3 thPrimary   = u_themePrimary.rgb;
  vec3 thSecondary = u_themeSecondary.rgb;
  vec3 thHighlight = u_themeHighlight.rgb;
  vec3 thShadow    = u_themeShadow.rgb;
  float thGrain    = mix(0.35, u_themePrimary.w, hasTheme);
  float thContrast = mix(0.55, u_themeSecondary.w, hasTheme);
  float edgeBoost  = mix(0.65, 1.35, thContrast);

  // Чистые художественные палитры (с бесшовной подменой кастомной темой VisualThemeV1).
  vec3 cobaltDeep = vec3(0.06, 0.22, 0.62);
  vec3 cobaltSoft = vec3(0.34, 0.58, 0.94);
  vec3 tealDeep   = vec3(0.06, 0.42, 0.48);
  vec3 tealSoft   = vec3(0.46, 0.84, 0.76);
  vec3 roseDeep   = vec3(0.94, 0.26, 0.58);
  vec3 roseSoft   = vec3(0.99, 0.74, 0.88);

  float w1 = smoothstep(0.0, 0.55, warmth);
  float w2 = smoothstep(0.45, 1.0, warmth);
  vec3 deepCol  = mix(mix(mix(cobaltDeep, tealDeep, w1), roseDeep, w2), thPrimary, hasTheme);
  vec3 softCol  = mix(mix(mix(cobaltSoft, tealSoft, w1), roseSoft, w2), thSecondary, hasTheme);
  vec3 paperBg  = mix(mix(vec3(0.96, 0.97, 0.99), vec3(0.99, 0.96, 0.97), valence), thSurface, hasTheme);
  vec3 lightRim = mix(vec3(0.99, 0.99, 0.96), thHighlight, hasTheme);
  vec3 shadeCol = mix(vec3(0.05, 0.08, 0.20), thShadow, hasTheme);

  // --- СЛОЙ 1: ФОН / ПОЛЕ (v0.3.3: скульптурные градиенты + светящиеся кромки) ---
  float zoom = 1.15 + depth * 0.40 - breathe * 0.05;
  vec2 p0 = uv * zoom;
  float disp = (0.006 + tension * 0.012) * (0.5 + 0.5 * length(uv));
  float sG = silkLayer(p0, t, organic, density, octaves, 0.0);

  vec3 col = paperBg;
  if (bgId == 0) {
    // silk-veil: 4 плавных скульптурных световых свода с тонкими сияющими кромками
    col = mix(paperBg, mix(paperBg, lightRim, 0.35), smoothstep(-0.5, 0.55, uv.y));
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float sway = sin(t * 0.65 + fi * 1.55) * (0.08 + organic * 0.06);
      float archY = 0.28 - fi * 0.21 + 0.14 * sin(uv.x * (1.7 + fi * 0.25) + sway + fi * 1.2);
      float d = archY - uv.y;
      if (d > -0.05) {
        float mask = smoothstep(-0.020, 0.014, d);
        float falloff = exp(-max(0.0, d) * (3.1 - density * 0.7));
        float rim = exp(-pow(max(0.0, d) / 0.024, 2.0)) * (0.45 + 0.25 * energy) * edgeBoost;
        vec3 bandCol = mix(softCol, deepCol, smoothstep(0.02, 0.34, d + fi * 0.08));
        bandCol = mix(bandCol, lightRim, clamp(rim, 0.0, 0.85));
        col = mix(col, bandCol, mask * clamp(falloff * (0.55 + 0.25 * energy) + 0.08, 0.0, 0.88));
      }
    }
  } else if (bgId == 1) {
    // mist-field: благородный горизонтальный оптический градиент с тонкими световыми слоями
    float driftX = t * 0.22;
    float sBand = fbm(vec2(uv.x * 0.22 + driftX, uv.y * 3.8), max(2, octaves - 1));
    vec3 leftJade    = mix(vec3(0.46, 0.84, 0.76), thSecondary, hasTheme);
    vec3 topMist     = mix(vec3(0.95, 0.98, 0.99), thHighlight, hasTheme);
    vec3 rightIndigo = mix(vec3(0.05, 0.16, 0.42), thPrimary, hasTheme);
    vec3 botGlow     = mix(vec3(0.86, 0.94, 0.93), thSurface, hasTheme);
    float horiz = smoothstep(-0.85, 0.75, uv.x + (sBand - 0.5) * 0.24);
    vec3 midTone = mix(leftJade, rightIndigo, horiz * 0.82);
    float horizonGlow = exp(-pow((uv.y - 0.04 + (sBand - 0.5) * 0.08) / 0.14, 2.0));
    col = mix(botGlow, midTone, smoothstep(-0.55, 0.18, uv.y + (sBand - 0.5) * 0.12));
    col = mix(col, topMist, smoothstep(0.18, 0.58, uv.y) * 0.82 + horizonGlow * 0.36 * edgeBoost);
  } else if (bgId == 2) {
    // frosted-glass: галерейный матовый градиент с мягкой оптической диагональной линзой
    vec3 galleryBot = mix(vec3(0.95, 0.96, 0.97), thSurface, hasTheme);
    vec3 galleryTop = mix(vec3(0.88, 0.91, 0.94), mix(thSurface, thSecondary, 0.42), hasTheme);
    float diag = uv.x * 0.55 + uv.y * 0.85 + sin(t * 0.35) * 0.08;
    float lens = exp(-pow((diag - 0.05) / 0.28, 2.0));
    float caustic = exp(-pow((diag - 0.02) / 0.032, 2.0)) * 0.32 * edgeBoost;
    col = mix(galleryBot, galleryTop, smoothstep(-0.5, 0.55, uv.y));
    col = mix(col, mix(softCol, lightRim, 0.65), lens * (0.28 + 0.16 * energy));
    col = mix(col, lightRim, clamp(caustic, 0.0, 0.55));
  } else {
    // deep-bloom: глубокий бархатный градиент с сияющим скульптурным ядром
    vec3 baseDark = mix(vec3(0.06, 0.09, 0.22), thShadow, hasTheme);
    vec3 baseMid  = mix(deepCol, thPrimary, hasTheme);
    vec3 baseTop  = mix(softCol, thSecondary, hasTheme);
    vec2 center = vec2(sin(t * 0.30) * 0.08, -0.14 + cos(t * 0.24) * 0.05);
    float rad = length((uv - center) * vec2(0.82, 1.0));
    col = mix(baseDark, baseMid, smoothstep(1.05, 0.22, rad));
    col = mix(col, baseTop, smoothstep(0.68, 0.10, rad) * (0.65 + 0.20 * energy));
    col = mix(col, lightRim, smoothstep(0.32, 0.0, rad) * (0.45 + 0.25 * energy) * edgeBoost);
  }

  // --- СЛОЙ 2: ПРОЦЕДУРНЫЙ ОБРАЗ (v0.3.2: скульптурные градиенты, чёткие световые кромки, плёночное зерно) ---
  if (motifId == 1) {
    // botanical-bloom: скульптурные 3D-градиентные лепестки-веера (референсы №3 Lovable + №4 Cobalt)
    // warmth плавно переводит палитру от глубокого ультрамарина с кремовым светом (№4) к янтарно-маджентово-кобальтовому свечению (№3).
    vec3 bgDark = mix(mix(vec3(0.02, 0.04, 0.12), vec3(0.14, 0.12, 0.24), smoothstep(0.25, 0.85, warmth)), thShadow, hasTheme);
    vec3 bgTop  = mix(mix(vec3(0.06, 0.16, 0.52), vec3(0.32, 0.44, 0.96), smoothstep(0.25, 0.85, warmth)), thSurface, hasTheme);
    col = mix(bgDark, bgTop, smoothstep(-0.6, 0.7, uv.y) * (0.55 + 0.35 * valence));

    float rotBase = u_time * (0.04 + motion * 0.08);
    float spreadX = clamp(aspect * 0.42, 0.24, 0.46);
    float spreadY = aspect < 0.9 ? 0.30 : 0.16;

    vec3 fusedSum = vec3(0.0);
    float fusedWeight = 0.0;
    float maxMask = 0.0;

    for (int fi = 0; fi < 5; fi++) {
      if (fi >= motifCount) break;
      float fIdx = float(fi);

      vec2 basePos = vec2(0.0, -0.06);
      float sizeMul = 1.05;
      if (motifCount == 2) {
        basePos = fi == 0 ? vec2(-spreadX * 0.55, -0.02) : vec2(spreadX * 0.58, -0.10);
        sizeMul = fi == 0 ? 0.85 : 0.72;
      } else if (motifCount == 3) {
        basePos = fi == 0 ? vec2(0.0, -0.04)
                : (fi == 1 ? vec2(-spreadX * 0.86, -0.12) : vec2(spreadX * 0.84, 0.06));
        sizeMul = fi == 0 ? 0.84 : (fi == 1 ? 0.66 : 0.62);
      } else if (motifCount == 4) {
        basePos = fi == 0 ? vec2(-spreadX * 0.68, spreadY * 0.65)
                : (fi == 1 ? vec2(spreadX * 0.66, spreadY * 0.55)
                : (fi == 2 ? vec2(-spreadX * 0.46, -spreadY * 0.88) : vec2(spreadX * 0.74, -spreadY * 0.82)));
        sizeMul = fi == 0 ? 0.74 : (fi == 1 ? 0.68 : (fi == 2 ? 0.60 : 0.56));
      } else if (motifCount >= 5) {
        basePos = fi == 0 ? vec2(0.0, -0.02)
                : (fi == 1 ? vec2(-spreadX * 0.92, spreadY * 0.78)
                : (fi == 2 ? vec2(spreadX * 0.92, spreadY * 0.68)
                : (fi == 3 ? vec2(-spreadX * 0.68, -spreadY * 0.96) : vec2(spreadX * 0.72, -spreadY * 0.90))));
        sizeMul = fi == 0 ? 0.76 : (fi == 1 ? 0.60 : (fi == 2 ? 0.58 : (fi == 3 ? 0.54 : 0.52)));
      }

      vec2 driftPos = vec2(sin(u_time * 0.22 + fIdx * 1.9) * 0.015, cos(u_time * 0.19 + fIdx * 2.3) * 0.012);
      float bloomScale = (0.90 + 0.20 * energy + 0.04 * sin(u_time * (0.5 + rhythm) + fIdx * 1.4)) * sizeMul;
      vec2 p = (uv - (basePos + driftPos)) / bloomScale;

      float r = length(p);
      if (r > 1.25) continue;
      float dirRot = mod(fIdx, 2.0) < 0.5 ? 1.0 : -1.0;
      float ang = atan(p.y, p.x) + rotBase * dirRot + fIdx * 0.65;

      // Скульптурный веер из 7 объёмных градиентных лепестков без шва atan (-pi..pi)
      float petals = 7.0;
      float sector = (ang / 6.28318530718 + 0.5) * petals;
      float localU = fract(sector) - 0.5;
      float edgeDist = 0.5 - abs(localU);
      float sectorIdx = mod(floor(sector), petals);

      // Изогнутый контур вершины лепестка (параболическая капля-веер) с мягким растворением кончика (edge-dissolve)
      float arch = 0.64 + 0.32 * cos(localU * 3.14159) + 0.03 * sin(u_time * 0.6 + sectorIdx * 1.7);
      float dTip = r - arch;
      float tipSoft = 0.14 + efSoften * 0.16;
      float petalMask = smoothstep(tipSoft, -0.04, dTip);

      // Чёткий тонкий оптический шов/складка на границе соседних лепестков + 3D-выпуклость поперёк лепестка
      float dome = pow(clamp(edgeDist * 2.0, 0.0, 1.0), 0.55);
      float crease = smoothstep(0.0, 0.08 + efSoften * 0.06, edgeDist);
      float rimGlow = exp(-pow(dTip / (0.035 + efSoften * 0.03), 2.0)) * (0.45 + 0.35 * energy);

      // Индивидуальный сдвиг оттенка для каждого цветка, чтобы несколько цветков не сливались
      float localWarmth = clamp(warmth + (fIdx - 1.0) * 0.16 * (motifCount > 1 ? 1.0 : 0.0), 0.0, 1.0);
      vec3 cCoreWarm = vec3(1.00, 0.72, 0.24); // янтарное сердце (№3)
      vec3 cMidWarm  = vec3(0.98, 0.16, 0.52); // сочная фуксия (№3)
      vec3 cTipWarm  = vec3(0.76, 0.44, 0.98); // сиренево-фиолетовый ореол (№3)
      vec3 cRimWarm  = vec3(0.30, 0.46, 0.98); // электрический кобальт (№3)

      vec3 cCoreCool = vec3(0.99, 0.98, 0.93); // тёплый кремово-белый свет (№4)
      vec3 cMidCool  = vec3(0.36, 0.56, 0.96); // сияющий небесно-синий (№4)
      vec3 cTipCool  = vec3(0.05, 0.22, 0.86); // глубокий ультрамарин (№4)
      vec3 cRimCool  = vec3(0.01, 0.03, 0.14); // бархатная тень (№4)

      vec3 cCore = mix(mix(cCoreCool, cCoreWarm, localWarmth), thHighlight, hasTheme);
      vec3 cMid  = mix(mix(cMidCool, cMidWarm, localWarmth), mix(thPrimary, thSecondary, fIdx * 0.18), hasTheme);
      vec3 cTip  = mix(mix(cTipCool, cTipWarm, localWarmth), mix(thSecondary, thPrimary, fIdx * 0.15), hasTheme);
      vec3 cRim  = mix(mix(cRimCool, cRimWarm, localWarmth), thShadow, hasTheme);

      // Многоступенчатый шелковистый радиальный градиент от сердца к краю лепестка
      float g = clamp(r / max(0.15, arch), 0.0, 1.0);
      vec3 gradCol = mix(cCore, cMid, smoothstep(0.04, 0.46, g));
      gradCol = mix(gradCol, cTip, smoothstep(0.36, 0.82, g));
      gradCol = mix(gradCol, cRim, smoothstep(0.72, 1.05, g));

      // Скульптурный 3D-объём лепестка + чёткий шов + тонкое свечение кромки
      gradCol *= (0.76 + 0.30 * dome) * (0.72 + 0.28 * crease);
      vec3 rimTint = mix(mix(vec3(0.45, 0.65, 1.0), vec3(1.0, 0.72, 0.92), localWarmth), thHighlight, hasTheme);
      gradCol += rimTint * rimGlow * 0.45 * edgeBoost;
      // Яркое тёплое ядро света в основании веера
      gradCol = mix(gradCol, mix(vec3(1.0, 0.97, 0.90), thHighlight, hasTheme), smoothstep(0.24, 0.0, r) * (0.65 + 0.25 * energy));

      float hardAlpha = petalMask * (0.94 - fIdx * 0.04);
      col = mix(col, gradCol, hardAlpha * (1.0 - efColorBlend * 0.75));
      if (efColorBlend > 0.01) {
        // Плавное акварельно-жидкое вливание цветов между пересекающимися цветками!
        float softInfluence = smoothstep(arch + 0.42 * efColorBlend, -0.10, r);
        float w = pow(softInfluence, 1.35) + 0.0001;
        fusedSum += gradCol * w;
        fusedWeight += w;
        maxMask = max(maxMask, softInfluence);
      }
    }
    if (efColorBlend > 0.01 && fusedWeight > 0.001) {
      vec3 fusedCol = fusedSum / fusedWeight;
      // На зоне перекрытия цветки мягко растворяют границу и перетекают по цвету друг в друга
      col = mix(col, fusedCol, clamp(maxMask * efColorBlend * 0.92, 0.0, 0.95));
    }
  } else if (motifId == 2) {
    // optical-mist: горизонтальная оптическая выдержка — шёлковые полосы океана и неба (референс №2)
    float driftX = u_time * (0.08 + motion * 0.16);
    // Сильная горизонтальная анизотропия (motion blur вдоль горизонта)
    float yBand = uv.y * (1.8 + density * 1.4);
    float s1 = fbm(vec2(uv.x * 0.14 + driftX, yBand * 4.2), max(2, octaves - 1));
    float s2 = fbm(vec2(uv.x * 0.08 - driftX * 0.6, yBand * 9.5 + 3.1), max(2, octaves - 1));
    float fineLines = 0.5 + 0.5 * sin(uv.y * (48.0 + density * 24.0) + s1 * 5.0 - u_time * (0.6 + rhythm));

    vec3 skyCyan    = mix(vec3(0.62, 0.90, 0.99), thSecondary, hasTheme);
    vec3 pureLight  = mix(vec3(0.97, 0.99, 1.00), thHighlight, hasTheme);
    vec3 oceanBlue  = mix(vec3(0.08, 0.48, 0.86), thPrimary, hasTheme);
    vec3 deepCobalt = mix(vec3(0.04, 0.26, 0.66), thShadow, hasTheme);
    vec3 emeraldBar = mix(vec3(0.10, 0.78, 0.44), mix(thSecondary, thHighlight, 0.28), hasTheme);

    // Базовый вертикальный переход: светлое небо сверху → океанские полосы → светлый берег снизу
    vec3 streakCol = mix(pureLight, skyCyan, smoothstep(0.15, 0.52, uv.y));
    float waterBand = smoothstep(0.32, 0.22, uv.y) * smoothstep(-0.48, -0.26, uv.y);
    vec3 seaTone = mix(pureLight, oceanBlue, smoothstep(0.28, 0.72, s1));
    seaTone = mix(seaTone, deepCobalt, smoothstep(0.58, 0.88, s2) * 0.72);
    // Тончайшие световые блики-прожилки горизонтальной выдержки
    seaTone = mix(seaTone, pureLight, pow(fineLines, 3.0) * 0.45 * edgeBoost);
    streakCol = mix(streakCol, seaTone, waterBand);

    // Сочная изумрудно-бирюзовая полоса волны в нижней трети (как на референсе №2!)
    float waveCenter = -0.17 + sin(u_time * 0.45 + uv.x * 0.4) * 0.025;
    float emeraldMask = exp(-pow((uv.y - waveCenter) / (0.065 + 0.03 * energy), 2.0)) * (0.75 + 0.25 * s1);
    vec3 accentWave = mix(mix(emeraldBar, vec3(0.94, 0.46, 0.66), smoothstep(0.55, 1.0, warmth)), emeraldBar, hasTheme);
    streakCol = mix(streakCol, accentWave, emeraldMask * (0.82 + 0.14 * energy));

    // Нижняя светлая пена и мягкие лавандово-голубые полосы отражения
    float shoreMask = smoothstep(-0.24, -0.46, uv.y);
    vec3 shoreCol = mix(mix(pureLight, vec3(0.76, 0.84, 0.96), smoothstep(0.35, 0.75, s2) * 0.55), mix(thSurface, thHighlight, 0.45), hasTheme);
    streakCol = mix(streakCol, shoreCol, shoreMask * 0.88);
    col = streakCol;
  } else if (motifId == 3) {
    // infinite-glass: слоистые ботанические/архитектурные гребни со светящейся кромкой и прожилками (референс №1)
    vec3 warmSky = mix(mix(vec3(0.99, 0.97, 0.93), vec3(0.96, 0.88, 0.76), smoothstep(0.55, -0.25, uv.y)), thSurface, hasTheme);
    col = warmSky;

    vec3 leafDark  = mix(mix(vec3(0.08, 0.42, 0.22), vec3(0.10, 0.34, 0.52), 1.0 - warmth), thShadow, hasTheme);
    vec3 leafMid   = mix(mix(vec3(0.28, 0.66, 0.34), vec3(0.26, 0.60, 0.68), 1.0 - warmth), thPrimary, hasTheme);
    vec3 leafLight = mix(mix(vec3(0.84, 0.95, 0.72), vec3(0.82, 0.94, 0.92), 1.0 - warmth), thSecondary, hasTheme);
    vec3 rimWhite  = mix(vec3(0.99, 0.99, 0.92), thHighlight, hasTheme);

    // 5 перекрывающихся слоёв (дуги-холмы + световые конусы-листья с тонкими параллельными прожилками)
    for (int layer = 0; layer < 5; layer++) {
      float fl = float(layer);
      float sway = sin(u_time * (0.28 + motion * 0.35) + fl * 1.4) * 0.04;
      float baseY = 0.34 - fl * 0.175;
      float archX = (uv.x + (mod(fl, 2.0) < 0.5 ? -0.22 : 0.25) + sway);
      // Плавная широкая дуга гребня
      float ridgeY = baseY - 0.16 * archX * archX;
      float distDown = ridgeY - uv.y;
      if (distDown > -0.04) {
        float mask = smoothstep(-0.012, 0.008, distDown);
        float fadeDown = exp(-max(0.0, distDown) * (3.6 - density * 0.8));
        float topGlow = exp(-pow(max(0.0, distDown) / 0.022, 2.0));
        float veins = smoothstep(0.76, 0.96, 0.5 + 0.5 * sin(distDown * 58.0 * 3.14159));
        float depthMix = fl / 4.0;
        vec3 layerBase = mix(leafLight, mix(leafMid, leafDark, depthMix), smoothstep(0.0, 0.35, distDown + depthMix * 0.25));
        layerBase = mix(layerBase, rimWhite, veins * 0.16 * fadeDown);
        layerBase = mix(layerBase, rimWhite, topGlow * (0.55 + 0.25 * energy));
        col = mix(col, layerBase, mask * clamp(fadeDown * 0.95 + 0.18, 0.0, 0.96));
      }

      // На слоях 1 и 3 рисуем отдельный чистый светящийся пик-лист (без вертикальных швов!)
      if (layer == 1 || layer == 3) {
        float peakTipY = layer == 1 ? 0.26 : 0.06;
        float peakX = uv.x - (layer == 1 ? 0.20 : -0.26) - sway * 0.7;
        float peakH = peakTipY - abs(peakX) * 1.15 + 0.03 * exp(-pow(peakX / 0.065, 2.0));
        float pDown = peakH - uv.y;
        if (pDown > -0.03) {
          float pMask = smoothstep(-0.010, 0.008, pDown);
          float pFade = exp(-max(0.0, pDown) * 2.8);
          float pRim = exp(-pow(max(0.0, pDown) / 0.020, 2.0));
          float pVein = smoothstep(0.78, 0.96, 0.5 + 0.5 * sin((peakX / max(0.06, peakTipY + 0.04 - uv.y)) * 18.0 * 3.14159));
          vec3 pCol = mix(leafLight, leafMid, smoothstep(0.0, 0.32, pDown));
          pCol = mix(pCol, rimWhite, pVein * 0.42 * pFade);
          pCol = mix(pCol, rimWhite, pRim * (0.65 + 0.25 * energy));
          col = mix(col, pCol, pMask * clamp(pFade * 0.95 + 0.12, 0.0, 0.96));
        }
      }
    }
    // Мягкий светлый туман у самого низа кадра
    col = mix(col, mix(vec3(0.97, 0.98, 0.96), thSurface, hasTheme), smoothstep(-0.28, -0.52, uv.y) * 0.82);
  } else if (motifId == 4) {
    // pastel-smoke (v0.3.3): скульптурные шелковые световые складки-ленты со светящимися кромками и тонкими волокнами
    vec3 silkBg = mix(mix(vec3(0.98, 0.96, 0.97), vec3(0.94, 0.95, 0.98), smoothstep(-0.5, 0.55, uv.y)), thSurface, hasTheme);
    col = silkBg;

    vec3 ribCore  = mix(mix(vec3(0.99, 0.96, 0.92), vec3(0.99, 0.92, 0.96), warmth), thHighlight, hasTheme);
    vec3 ribWarm  = mix(vec3(0.95, 0.46, 0.68), thPrimary, hasTheme);
    vec3 ribCool  = mix(vec3(0.44, 0.54, 0.94), thSecondary, hasTheme);
    vec3 ribDeep  = mix(vec3(0.16, 0.18, 0.42), thShadow, hasTheme);

    // 4 перекрывающиеся скульптурные шелковые волны, струящиеся вверх по диагонали
    for (int rIdx = 0; rIdx < 4; rIdx++) {
      float fr = float(rIdx);
      float phase = u_time * (0.22 + motion * 0.30) + fr * 1.45;
      float curve = sin(uv.y * (2.6 + fr * 0.35) - phase) * (0.18 + organic * 0.08)
                  + cos(uv.y * 1.3 + phase * 0.6 + fr) * 0.08;
      float ridgeX = (fr - 1.5) * 0.34 + curve;
      float dx = uv.x - ridgeX;
      // Правая (или левая, чередуясь) сторона складки плавно растворяется длинным градиентом
      float dir = mod(fr, 2.0) < 0.5 ? 1.0 : -1.0;
      float dist = dx * dir;
      if (dist > -0.05) {
        float mask = smoothstep(-0.016, 0.012, dist);
        float grad = exp(-max(0.0, dist) * (3.2 - density * 0.8));
        float rimGlow = exp(-pow(max(0.0, dist) / 0.020, 2.0)) * (0.62 + 0.25 * energy) * edgeBoost;
        float fibers = smoothstep(0.74, 0.96, 0.5 + 0.5 * sin(dist * 44.0 * 3.14159 + uv.y * 6.0));
        float tTone = clamp(fr / 3.0 * 0.7 + warmth * 0.3, 0.0, 1.0);
        vec3 ribMid = mix(ribCool, ribWarm, tTone);
        vec3 ribCol = mix(ribCore, ribMid, smoothstep(0.01, 0.22, dist));
        ribCol = mix(ribCol, ribDeep, smoothstep(0.24, 0.58, dist) * 0.55);
        ribCol = mix(ribCol, ribCore, fibers * 0.22 * grad);
        ribCol = mix(ribCol, ribCore, clamp(rimGlow, 0.0, 0.88));
        col = mix(col, ribCol, mask * clamp(grad * 0.92 + 0.08, 0.0, 0.94));
      }
    }
    // Мягкий световой воздух сверху и снизу
    col = mix(col, silkBg, smoothstep(0.32, 0.62, abs(uv.y)) * 0.42);
  }

  // --- ПОЛЬЗОВАТЕЛЬСКИЙ СТЕК СЛОЁВ (v0.3.4: LayerStackV1 — до 8 слоёв с blur/edge-dissolve, glow, symmetry) ---
  if (layerCount > 0) {
    col = paperBg;
    for (int li = 0; li < 8; li++) {
      if (li >= layerCount) break;
      vec4 lPos  = u_layerPos[li];
      vec4 lOpt  = u_layerOpt[li];
      vec4 lColA = u_layerColA[li];
      vec4 lColB = u_layerColB[li];

      int lKind = int(floor(lOpt.x / 16.0 + 0.001));
      int lShape = int(floor(mod(lOpt.x, 16.0) + 0.5));
      float lAngle = lOpt.y;
      float lBlur = clamp(lOpt.z, 0.0, 1.0);
      float lGlow = clamp(lOpt.w, 0.0, 1.0);
      float lAlpha = clamp(lColA.w, 0.0, 1.0);
      float lSym = max(1.0, floor(lColB.w + 0.5));

      // Мягкая воздушная диффузия усиливается для слоёв с высоким blur
      vec2 lpUv = mix(uv, suv, clamp(lBlur * 1.4 + efSoften * 0.5, 0.0, 1.0));
      float drift = sin(u_time * (0.28 + motion * 0.35) + float(li) * 1.7) * 0.015 * (0.4 + organic * 0.6);
      vec2 dp = lpUv - vec2(lPos.x + drift, lPos.y + drift * 0.6);
      float ca = cos(-lAngle);
      float sa = sin(-lAngle);
      vec2 rp = mat2(ca, -sa, sa, ca) * dp;

      if (lKind == 0) {
        // gradient: наклонный многоступенчатый атмосферный фон
        float gPos = clamp(rp.y / max(0.25, lPos.w) + 0.5, 0.0, 1.0);
        vec3 gCol = mix(lColB.rgb, lColA.rgb, smoothstep(0.0, 1.0, gPos));
        gCol += lColB.rgb * lGlow * 0.18 * exp(-pow((gPos - 0.5) * 2.2, 2.0));
        col = mix(col, gCol, lAlpha);
      } else if (lKind == 1) {
        // shape: 6 SDF-примитивов (circle, ellipse, petal, stem, ring, wave) + symmetry + edge-dissolve + subsurface glow
        vec2 q = rp;
        if (lSym > 1.5) {
          float ang = atan(q.y, q.x) + u_time * (0.04 + motion * 0.06);
          float stepA = 6.28318530718 / lSym;
          float aMod = mod(ang + stepA * 0.5, stepA) - stepA * 0.5;
          q = vec2(cos(aMod), sin(aMod)) * length(q);
        }
        float sx = max(0.05, lPos.z);
        float sy = max(0.05, lPos.w);
        float d = 1.0;
        float tGrad = 0.5;
        float localBlur = lBlur;

        if (lShape == 0) {
          // circle
          float rad = length(q);
          d = rad - sx;
          tGrad = clamp(rad / sx, 0.0, 1.0);
        } else if (lShape == 1) {
          // ellipse
          vec2 e = q / vec2(sx, sy);
          float er = length(e);
          d = (er - 1.0) * min(sx, sy);
          tGrad = clamp(er, 0.0, 1.0);
        } else if (lShape == 2) {
          // petal: изогнутый полупрозрачный лепесток — чёткое основание и тонкий край, кончик мягко тает в небе
          vec2 pn = q / vec2(sx, sy);
          float taper = mix(0.32, 1.05, smoothstep(-0.85, 0.45, pn.y));
          vec2 pe = vec2(pn.x / max(0.15, taper), pn.y);
          float er = length(pe);
          d = (er - 0.86) * min(sx, sy);
          tGrad = smoothstep(-0.78, 0.82, pn.y);
          // Основание и боковые границы чёткие, а верхний край мягко растворяется (edge-dissolve)
          localBlur = clamp(lBlur * (0.08 + 1.15 * pow(tGrad, 1.8)), 0.015, 0.85);
        } else if (lShape == 3) {
          // stem: плавно изогнутый стебель с depth-blur к низу
          float curveX = sin(q.y * 2.8) * sx * 0.65;
          float width = sx * mix(0.45, 0.16, smoothstep(0.0, -sy, q.y));
          float segY = clamp(q.y, -sy, 0.05);
          d = length(vec2(q.x - curveX, q.y - segY)) - width;
          tGrad = clamp(-q.y / max(0.1, sy), 0.0, 1.0);
          localBlur = clamp(lBlur * (0.25 + 1.35 * tGrad), 0.015, 1.0);
        } else if (lShape == 4) {
          // ring: дыхательное кольцо
          float rad = length(q);
          float breath = 1.0 + 0.04 * sin(u_time * (0.6 + rhythm));
          d = abs(rad - sx * breath) - sy * 0.25;
          tGrad = clamp(abs(rad - sx) / max(0.05, sy), 0.0, 1.0);
        } else {
          // wave: плавный атмосферный холм/волна
          float wy = sin(q.x * 2.2 / max(0.2, sx) + u_time * (0.18 + motion * 0.25)) * sy * 0.35;
          d = q.y - wy;
          tGrad = clamp(-d / max(0.15, sy), 0.0, 1.0);
        }

        float feather = 0.012 + localBlur * (0.20 + efSoften * 0.14);
        float mask = smoothstep(feather, -feather * 0.65, d);
        vec3 sCol = mix(lColA.rgb, lColB.rgb, tGrad);
        if (lShape == 2) {
          // Полупрозрачная объёмность лепестка и тонкий читаемый контур перекрытия
          float edgeLine = exp(-pow(abs(d) / max(0.012, feather * 0.65), 2.0)) * (1.0 - tGrad * 0.65);
          sCol = mix(sCol, lColA.rgb * 0.76, edgeLine * 0.45);
        }
        // Subsurface glow в ядре/основании и мягкое свечение по кромке
        float innerHeat = exp(-pow(max(0.0, tGrad) / 0.38, 2.0)) * lGlow;
        float rimSoft = exp(-pow(d / max(0.02, feather * 0.8), 2.0)) * lGlow * 0.45;
        sCol = mix(sCol, mix(lColA.rgb, vec3(1.0, 0.96, 0.88), 0.55), clamp(innerHeat * 0.65 + rimSoft, 0.0, 0.85));
        if (efColorBlend > 0.01) {
          vec3 bled = mix(sCol, (col + sCol) * 0.55 + col * sCol * 0.35, efColorBlend * 0.65);
          col = mix(col, bled, mask * lAlpha);
        } else {
          col = mix(col, sCol, mask * lAlpha);
        }
      } else if (lKind == 2) {
        // ribbon: светящаяся атмосферная дуга-шлейф (как на втором референсе!)
        float sx = max(0.1, lPos.z);
        float sy = max(0.04, lPos.w);
        float arc = sin(rp.x * (1.8 / sx) + u_time * (0.15 + motion * 0.2)) * sy * 1.4
                  - 0.35 * rp.x * rp.x / sx;
        float dist = abs(rp.y - arc);
        float width = sy * (0.55 + lBlur * 1.4 + efSoften * 0.5);
        float band = exp(-pow(dist / max(0.02, width), 2.0));
        float core = exp(-pow(dist / max(0.01, width * 0.38), 2.0));
        float along = smoothstep(-0.9, 0.9, rp.x);
        vec3 rCol = mix(lColA.rgb, lColB.rgb, along);
        rCol = mix(rCol, vec3(1.0, 0.98, 0.95), core * (0.35 + lGlow * 0.55));
        col = mix(col, rCol, clamp(band * lAlpha, 0.0, 0.96));
      } else {
        // glow: мягкий радиальный световой ореол / атмосфера
        float rad = length(rp / vec2(max(0.08, lPos.z), max(0.08, lPos.w)));
        float falloff = exp(-pow(rad, 1.6 + (1.0 - lBlur) * 1.2));
        vec3 gCol = mix(lColB.rgb, lColA.rgb, smoothstep(1.2, 0.0, rad));
        col = mix(col, gCol + gCol * lGlow * 0.35, clamp(falloff * lAlpha, 0.0, 0.95));
      }
    }
  }

  // --- СЛОЙ 3: ОПТИЧЕСКАЯ ОТДЕЛКА + ПАКЕТ ЭФФЕКТОВ VisualEffectsV1 (bloom, starlight, glass sheen, analog grain) ---
  if (opticsId == 1) {
    float sR = silkLayer(p0 + vec2(disp, 0.0), t, organic, density, max(2, octaves - 1), 0.0);
    float sB = silkLayer(p0 - vec2(disp, 0.0), t, organic, density, max(2, octaves - 1), 0.0);
    col += (vec3(sR, sG, sB) - vec3(sG)) * (0.10 + tension * 0.12);
  }

  // Мягкий оптический блум светлых областей (soft-knee milk glow)
  if (efBloom > 0.01) {
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    float hi = smoothstep(0.48, 0.98, luma);
    vec3 bloomTint = mix(col, vec3(1.0, 0.97, 0.94), 0.45);
    col += bloomTint * hi * hi * (0.28 * efBloom);
  }

  // Деликатные 4-лучевые оптические звёздочки-блики (starlight — как на референсе #2)
  if (efStar > 0.01) {
    vec2 cell = floor((rawUv + 1.5) * 9.0);
    vec2 local = fract((rawUv + 1.5) * 9.0) - 0.5;
    float h = hash21(cell + 13.7);
    if (h > 0.80) {
      vec2 sp = local - (vec2(hash21(cell + 2.1), hash21(cell + 7.4)) - 0.5) * 0.45;
      float twinkle = 0.55 + 0.45 * sin(u_time * (1.2 + h * 2.5) + h * 25.0);
      float core = exp(-length(sp) * 34.0);
      float crossH = exp(-abs(sp.y) * 95.0) * exp(-abs(sp.x) * 10.0);
      float crossV = exp(-abs(sp.x) * 95.0) * exp(-abs(sp.y) * 10.0);
      float starVal = (core * 0.9 + (crossH + crossV) * 0.45) * twinkle * efStar;
      vec3 starCol = h > 0.95 ? vec3(1.0, 0.78, 0.58) : vec3(0.95, 0.98, 1.0);
      col += starCol * starVal;
    }
  }

  // Лёгкий оптический блик стекла при активном glass-refraction
  if (efGlass > 0.01) {
    float glassRib = pow(0.5 + 0.5 * sin(rawUv.x * (22.0 + density * 14.0) + u_time * 0.35), 4.0);
    col += vec3(0.95, 0.98, 1.0) * glassRib * 0.07 * efGlass;
  }

  // Оптическая глубина по краям (vignette)
  float vigStrength = max(opticsId == 2 ? 0.16 : 0.0, efVignette * 0.42);
  if (vigStrength > 0.005) {
    float vig = smoothstep(1.30, 0.22, length(rawUv * vec2(0.82, 1.0)));
    col = mix(col * (1.0 - vigStrength), col, vig);
  }

  // Аналоговое двуслойное плёночное зерно (fine 35mm grain + organic micro-texture)
  if (opticsId == 0 || opticsId == 2 || hasTheme > 0.5 || hasEffects > 0.5) {
    float baseGrain = opticsId == 0 ? (0.022 + organic * 0.012) : (opticsId == 2 ? 0.014 : 0.0);
    float grainAmt = hasEffects > 0.5 ? (0.006 + efGrain * 0.068) : mix(baseGrain, 0.006 + thGrain * 0.042, hasTheme);
    float gFine = hash21(gl_FragCoord.xy + fract(u_time * 0.35) * 31.0) - 0.5;
    float gWarm = hash21(gl_FragCoord.xy * 0.5 + vec2(41.2, 19.8)) - 0.5;
    col += vec3(gFine + gWarm * 0.25, gFine, gFine - gWarm * 0.18) * grainAmt;
  }

  // Мягкий filmic rolloff, чтобы блум и светящиеся кромки не уходили в жёсткий клиппинг
  col = col / (vec3(1.0) + max(vec3(0.0), col - vec3(0.92)) * 0.65);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`.replace(/^\s*\/\/.*$/gm, '').replace(/[ \t]+\/\/.*$/gm, '').replace(/\n{2,}/g, '\n');

export const FOUNDATION_UNIFORMS = Object.freeze([
  'u_time',
  'u_seed',
  'u_complexity',
  'u_resolution',
  'u_sem0',
  'u_sem1',
  'u_sem2',
  'u_layers',
  'u_themeSurface',
  'u_themePrimary',
  'u_themeSecondary',
  'u_themeHighlight',
  'u_themeShadow',
  'u_effects0',
  'u_effects1',
  'u_layerPos[0]', 'u_layerPos[1]', 'u_layerPos[2]', 'u_layerPos[3]',
  'u_layerPos[4]', 'u_layerPos[5]', 'u_layerPos[6]', 'u_layerPos[7]',
  'u_layerOpt[0]', 'u_layerOpt[1]', 'u_layerOpt[2]', 'u_layerOpt[3]',
  'u_layerOpt[4]', 'u_layerOpt[5]', 'u_layerOpt[6]', 'u_layerOpt[7]',
  'u_layerColA[0]', 'u_layerColA[1]', 'u_layerColA[2]', 'u_layerColA[3]',
  'u_layerColA[4]', 'u_layerColA[5]', 'u_layerColA[6]', 'u_layerColA[7]',
  'u_layerColB[0]', 'u_layerColB[1]', 'u_layerColB[2]', 'u_layerColB[3]',
  'u_layerColB[4]', 'u_layerColB[5]', 'u_layerColB[6]', 'u_layerColB[7]',
] as const);

export const FOUNDATION_SHADER_ID = 'sense.graphics.foundation.v1';

const STYLE_ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const UNIFORM_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const FORBIDDEN_STYLE_IDS = new Set<string>(['__proto__', 'constructor', 'prototype', FOUNDATION_SHADER_ID]);
const MAX_EXTRA_UNIFORMS = 16;

function isValidGlslEs300(source: unknown): source is string {
  return (
    typeof source === 'string'
    && source.length > 0
    && source.length <= GRAPHICS_LIMITS.maxShaderSourceBytes
    && source.trimStart().startsWith('#version 300 es')
  );
}

/**
 * Создаёт и строго валидирует кастомную визуальную стилистику (Style Pack) для WebGL2.
 * Автоматически подключает стандартный вершинный шейдер и все 13 uniform'ов контракта Sense
 * (время, seed, 11 семантических параметров, слои u_layers и кастомную тему u_theme*).
 */
export function defineVisualStyle(
  input: VisualStyleInput,
): Result<TrustedShaderSource, EngineError> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: 'invalid-style' } };
  }
  const { id, fragment, vertex, extraUniforms } = input;
  if (typeof id !== 'string' || !STYLE_ID_RE.test(id) || FORBIDDEN_STYLE_IDS.has(id)) {
    return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: String(id) } };
  }
  if (!isValidGlslEs300(fragment)) {
    return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `${id}:invalid-fragment` } };
  }
  const resolvedVertex = vertex === undefined ? FOUNDATION_VERTEX_GLSL : vertex;
  if (!isValidGlslEs300(resolvedVertex)) {
    return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `${id}:invalid-vertex` } };
  }

  const uniformSet = new Set<string>(FOUNDATION_UNIFORMS);
  if (extraUniforms !== undefined) {
    if (!Array.isArray(extraUniforms) || extraUniforms.length > MAX_EXTRA_UNIFORMS) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `${id}:invalid-uniforms` } };
    }
    for (const name of extraUniforms) {
      if (typeof name !== 'string' || !UNIFORM_NAME_RE.test(name)) {
        return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `${id}:invalid-uniform` } };
      }
      uniformSet.add(name);
    }
  }

  return {
    ok: true,
    value: Object.freeze({
      id,
      vertex: resolvedVertex,
      fragment,
      uniforms: Object.freeze([...uniformSet]),
    }),
  };
}

/**
 * Собирает безопасный белый список шейдеров из встроенного фундамента и набора кастомных стилистик.
 * Гарантирует отсутствие prototype pollution, дубликатов id и соблюдение лимита GRAPHICS_LIMITS.maxShaders.
 */
export function createStyleCatalog(
  styles: readonly TrustedShaderSource[],
): Result<Readonly<Record<string, TrustedShaderSource>>, EngineError> {
  if (!Array.isArray(styles)) {
    return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: 'invalid-catalog' } };
  }
  const catalog: Record<string, TrustedShaderSource> = Object.create(null);
  catalog[FOUNDATION_SHADER_ID] = TRUSTED_SHADER_CATALOG[FOUNDATION_SHADER_ID]!;
  for (const style of styles) {
    if (
      !style
      || typeof style.id !== 'string'
      || !STYLE_ID_RE.test(style.id)
      || FORBIDDEN_STYLE_IDS.has(style.id)
      || Object.hasOwn(catalog, style.id)
      || !isValidGlslEs300(style.vertex)
      || !isValidGlslEs300(style.fragment)
    ) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: String(style?.id ?? 'unknown') } };
    }
    if (Object.keys(catalog).length >= GRAPHICS_LIMITS.maxShaders) {
      return { ok: false, error: { code: 'capacity-exceeded' } };
    }
    catalog[style.id] = style;
  }
  return { ok: true, value: Object.freeze(catalog) };
}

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
