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

  // --- СЛОЙ 2: ПРОЦЕДУРНЫЙ ОБРАЗ (v0.3.2: скульптурные градиенты, чёткие световые кромки, плёночное зерно) ---
  if (motifId == 1) {
    // botanical-bloom: скульптурные 3D-градиентные лепестки-веера (референсы №3 Lovable + №4 Cobalt)
    // warmth плавно переводит палитру от глубокого ультрамарина с кремовым светом (№4) к янтарно-маджентово-кобальтовому свечению (№3).
    vec3 bgDark = mix(vec3(0.02, 0.04, 0.12), vec3(0.14, 0.12, 0.24), smoothstep(0.25, 0.85, warmth));
    vec3 bgTop  = mix(vec3(0.06, 0.16, 0.52), vec3(0.32, 0.44, 0.96), smoothstep(0.25, 0.85, warmth));
    col = mix(bgDark, bgTop, smoothstep(-0.6, 0.7, uv.y) * (0.55 + 0.35 * valence));

    float rotBase = u_time * (0.04 + motion * 0.08);
    float spreadX = clamp(aspect * 0.42, 0.24, 0.46);
    float spreadY = aspect < 0.9 ? 0.30 : 0.16;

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

      // Изогнутый контур вершины лепестка (параболическая капля-веер)
      float arch = 0.64 + 0.32 * cos(localU * 3.14159) + 0.03 * sin(u_time * 0.6 + sectorIdx * 1.7);
      float dTip = r - arch;
      float petalMask = smoothstep(0.14, -0.02, dTip);

      // Чёткий тонкий оптический шов/складка на границе соседних лепестков + 3D-выпуклость поперёк лепестка
      float dome = pow(clamp(edgeDist * 2.0, 0.0, 1.0), 0.55);
      float crease = smoothstep(0.0, 0.08, edgeDist);
      float rimGlow = exp(-pow(dTip / 0.035, 2.0)) * (0.45 + 0.35 * energy);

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

      vec3 cCore = mix(cCoreCool, cCoreWarm, localWarmth);
      vec3 cMid  = mix(cMidCool, cMidWarm, localWarmth);
      vec3 cTip  = mix(cTipCool, cTipWarm, localWarmth);
      vec3 cRim  = mix(cRimCool, cRimWarm, localWarmth);

      // Многоступенчатый шелковистый радиальный градиент от сердца к краю лепестка
      float g = clamp(r / max(0.15, arch), 0.0, 1.0);
      vec3 gradCol = mix(cCore, cMid, smoothstep(0.04, 0.46, g));
      gradCol = mix(gradCol, cTip, smoothstep(0.36, 0.82, g));
      gradCol = mix(gradCol, cRim, smoothstep(0.72, 1.05, g));

      // Скульптурный 3D-объём лепестка + чёткий шов + тонкое свечение кромки
      gradCol *= (0.76 + 0.30 * dome) * (0.72 + 0.28 * crease);
      gradCol += mix(vec3(0.45, 0.65, 1.0), vec3(1.0, 0.72, 0.92), localWarmth) * rimGlow * 0.45;
      // Яркое тёплое ядро света в основании веера
      gradCol = mix(gradCol, vec3(1.0, 0.97, 0.90), smoothstep(0.24, 0.0, r) * (0.65 + 0.25 * energy));

      col = mix(col, gradCol, petalMask * (0.94 - fIdx * 0.04));
    }
  } else if (motifId == 2) {
    // optical-mist: горизонтальная оптическая выдержка — шёлковые полосы океана и неба (референс №2)
    float driftX = u_time * (0.08 + motion * 0.16);
    // Сильная горизонтальная анизотропия (motion blur вдоль горизонта)
    float yBand = uv.y * (1.8 + density * 1.4);
    float s1 = fbm(vec2(uv.x * 0.14 + driftX, yBand * 4.2), max(2, octaves - 1));
    float s2 = fbm(vec2(uv.x * 0.08 - driftX * 0.6, yBand * 9.5 + 3.1), max(2, octaves - 1));
    float fineLines = 0.5 + 0.5 * sin(uv.y * (48.0 + density * 24.0) + s1 * 5.0 - u_time * (0.6 + rhythm));

    vec3 skyCyan    = vec3(0.62, 0.90, 0.99);
    vec3 pureLight  = vec3(0.97, 0.99, 1.00);
    vec3 oceanBlue  = vec3(0.08, 0.48, 0.86);
    vec3 deepCobalt = vec3(0.04, 0.26, 0.66);
    vec3 emeraldBar = vec3(0.10, 0.78, 0.44);

    // Базовый вертикальный переход: светлое небо сверху → океанские полосы → светлый берег снизу
    vec3 streakCol = mix(pureLight, skyCyan, smoothstep(0.15, 0.52, uv.y));
    float waterBand = smoothstep(0.32, 0.22, uv.y) * smoothstep(-0.48, -0.26, uv.y);
    vec3 seaTone = mix(pureLight, oceanBlue, smoothstep(0.28, 0.72, s1));
    seaTone = mix(seaTone, deepCobalt, smoothstep(0.58, 0.88, s2) * 0.72);
    // Тончайшие световые блики-прожилки горизонтальной выдержки
    seaTone = mix(seaTone, pureLight, pow(fineLines, 3.0) * 0.45);
    streakCol = mix(streakCol, seaTone, waterBand);

    // Сочная изумрудно-бирюзовая полоса волны в нижней трети (как на референсе №2!)
    float waveCenter = -0.17 + sin(u_time * 0.45 + uv.x * 0.4) * 0.025;
    float emeraldMask = exp(-pow((uv.y - waveCenter) / (0.065 + 0.03 * energy), 2.0)) * (0.75 + 0.25 * s1);
    vec3 accentWave = mix(emeraldBar, vec3(0.94, 0.46, 0.66), smoothstep(0.55, 1.0, warmth));
    streakCol = mix(streakCol, accentWave, emeraldMask * (0.82 + 0.14 * energy));

    // Нижняя светлая пена и мягкие лавандово-голубые полосы отражения
    float shoreMask = smoothstep(-0.24, -0.46, uv.y);
    vec3 shoreCol = mix(pureLight, vec3(0.76, 0.84, 0.96), smoothstep(0.35, 0.75, s2) * 0.55);
    streakCol = mix(streakCol, shoreCol, shoreMask * 0.88);
    col = streakCol;
  } else if (motifId == 3) {
    // infinite-glass: слоистые ботанические/архитектурные гребни со светящейся кромкой и прожилками (референс №1)
    vec3 warmSky = mix(vec3(0.99, 0.97, 0.93), vec3(0.96, 0.88, 0.76), smoothstep(0.55, -0.25, uv.y));
    col = warmSky;

    vec3 leafDark  = mix(vec3(0.08, 0.42, 0.22), vec3(0.10, 0.34, 0.52), 1.0 - warmth);
    vec3 leafMid   = mix(vec3(0.28, 0.66, 0.34), vec3(0.26, 0.60, 0.68), 1.0 - warmth);
    vec3 leafLight = mix(vec3(0.84, 0.95, 0.72), vec3(0.82, 0.94, 0.92), 1.0 - warmth);
    vec3 rimWhite  = vec3(0.99, 0.99, 0.92);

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
    col = mix(col, vec3(0.97, 0.98, 0.96), smoothstep(-0.28, -0.52, uv.y) * 0.82);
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
