// 音效系统：全部声音用 WebAudio 实时合成，零外部素材。
//
// 结构：
//   一次性音效 = 「发声单元」(振荡器 / 噪声源 + 滤波 + 包络)，单元结束即 disconnect；
//   3D 音效走固定 24 路「发声通道池」(增益 → 低通 → PannerNode(HRTF) → 3D 总线)，
//   通道常驻、空闲静音，按优先级分配，不为每次 play 新建一堆节点；
//   2D 音效走 2D 总线；全局一条 ConvolverNode 混响 send（脉冲响应代码生成）；
//   总线末端 DynamicsCompressor + 软削波器，保证峰值 ≤ 1。
//
// 任何方法在任何状态下都不抛异常：没有 AudioContext / 未 resume / 传入 OfflineAudioContext
// 时静默 no-op 或正常排队。

const MAX_VOICES = 24; // 3D 通道池大小
const MAX_2D = 24; // 同时存在的 2D 一次性音效上限（两者相加 = 48 路总上限）
const RATE_MS = 30; // 同名音效最小间隔
const MAX_DIST = 120; // 超过这个距离直接不播
const GAIN_2D = 1.5; // 2D 总线增益
const GAIN_3D = 2.6; // 3D 总线增益（补偿 HRTF 插入损耗）

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const rnd = (a, b) => a + (b - a) * Math.random();
const wallNow = () =>
  typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

/** 增益包络：0 → g（线性起音 a）→ 保持 hold → 指数（或线性）衰减到 dur。 */
function env(param, t, p) {
  const g = p.g;
  if (!(g > 0)) {
    param.setValueAtTime(0, t);
    return;
  }
  const dur = p.dur;
  const a = Math.min(p.a || 0.002, dur * 0.6);
  const hold = Math.min(p.hold || 0, Math.max(0, dur - a - 0.002));
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(g, t + a);
  if (hold > 0) param.setValueAtTime(g, t + a + hold);
  if (p.lin) param.linearRampToValueAtTime(0, t + dur);
  else param.exponentialRampToValueAtTime(Math.max(1e-5, g * (p.floor || 0.002)), t + dur);
}

/** 末端软削波曲线：|x| ≤ 0.62 线性，以上 tanh 收敛到 ~0.909，峰值永远 < 1。 */
function softClipCurve(n = 4097) {
  const c = new Float32Array(n);
  const k = 0.62;
  const m = 1 - k;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    c[i] = Math.sign(x) * (ax <= k ? ax : k + m * Math.tanh((ax - k) / m));
  }
  return c;
}

/** 对讲机失真：硬削波。 */
function radioCurve(n = 1025) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = clamp(x * 3.2, -1, 1);
  }
  return c;
}

/** 音量分档：def.lvBy[stage | surface | headshot] 覆盖同一声效下各变体的响度。 */
function lvScale(def, o) {
  let k = o.own && def.ownLv ? def.ownLv : 1;
  if (def.lvBy) {
    const key = o.stage || o.surface || (o.headshot ? 'headshot' : 'body');
    const v = def.lvBy[key];
    if (typeof v === 'number') k *= v;
  }
  return k;
}

function setPos(node, x, y, z) {
  if (node.positionX) {
    node.positionX.value = x;
    node.positionY.value = y;
    node.positionZ.value = z;
  } else if (node.setPosition) node.setPosition(x, y, z);
}

// ───────────────────────── 枪声配方 ─────────────────────────
// 音色差异是验收重点，四把枪的频谱/时长相距很远。
const GUN = {
  // AK：沉闷厚重 —— 低频 60~120Hz 冲击 + 中频体 + 短尾
  ak(A, g, t, own) {
    A._tone(g, t, { type: 'sine', f: 118, f1: 50, ft: 0.07, dur: 0.21, g: 0.95, a: 0.001 });
    A._tone(g, t, { type: 'triangle', f: 240, f1: 105, ft: 0.05, dur: 0.1, g: 0.42, a: 0.001 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1300, f1: 300, ftT: 0.12, dur: 0.24, g: 0.85, q: 0.8, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1650, q: 0.9, dur: 0.045, g: 0.3, a: 0.001 });
    A._noise(g, t + 0.012, { kind: 'white', ft: 'highpass', f: 4200, dur: 0.09, g: 0.09, a: 0.002 });
    if (own) A._tone(g, t, { type: 'sine', f: 68, f1: 36, ft: 0.12, dur: 0.23, g: 0.75, a: 0.001 });
    return own ? 0.3 : 0.24;
  },
  // M4：清脆紧凑 —— 更亮、更短
  m4(A, g, t, own) {
    A._tone(g, t, { type: 'sine', f: 195, f1: 96, ft: 0.035, dur: 0.085, g: 0.6, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2700, f1: 1500, ftT: 0.05, q: 0.8, dur: 0.1, g: 0.8, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 4600, dur: 0.045, g: 0.5, a: 0.0008 });
    A._noise(g, t + 0.01, { kind: 'pink', ft: 'lowpass', f: 1900, f1: 700, ftT: 0.06, dur: 0.11, g: 0.22, q: 0.6 });
    if (own) A._tone(g, t, { type: 'sine', f: 112, f1: 58, ft: 0.06, dur: 0.1, g: 0.45, a: 0.001 });
    return own ? 0.16 : 0.14;
  },
  // 手枪：短促
  pistol(A, g, t, own) {
    A._tone(g, t, { type: 'sine', f: 265, f1: 120, ft: 0.03, dur: 0.06, g: 0.6, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3200, q: 1.1, dur: 0.035, g: 0.65, a: 0.0008 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 2300, f1: 900, ftT: 0.04, dur: 0.07, g: 0.3, q: 0.7 });
    if (own) A._tone(g, t, { type: 'sine', f: 135, f1: 70, ft: 0.05, dur: 0.07, g: 0.42, a: 0.001 });
    return 0.09;
  },
  // AWP：巨大轰鸣 —— 长低频尾 + 强混响
  awp(A, g, t, own) {
    A._tone(g, t, { type: 'sine', f: 98, f1: 30, ft: 0.3, dur: 0.72, g: 1.0, a: 0.001, floor: 0.0008 });
    A._tone(g, t, { type: 'triangle', f: 175, f1: 58, ft: 0.12, dur: 0.26, g: 0.55, a: 0.001 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1000, f1: 150, ftT: 0.4, dur: 0.9, g: 1.0, q: 0.7, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1500, q: 0.8, dur: 0.06, g: 0.5, a: 0.001 });
    A._noise(g, t + 0.05, { kind: 'pink', ft: 'lowpass', f: 520, f1: 130, ftT: 0.8, dur: 1.3, g: 0.42, q: 0.5, a: 0.06 });
    if (own) A._tone(g, t, { type: 'sine', f: 58, f1: 25, ft: 0.25, dur: 0.5, g: 0.85, a: 0.001 });
    return 0.62;
  },
};
const GUN_REVERB = { ak: 0.26, m4: 0.17, pistol: 0.1, awp: 0.62 };

// ───────────────────────── 换弹机械动作 ─────────────────────────
// 每个阶段质感不同：摩擦「嚓」/ 锁止「咔」/ 余响「铛」/ 落地「咚」/ 销子「叮」
const RELOAD = {
  magOut(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2100, f1: 900, ftT: 0.11, q: 1.4, dur: 0.13, g: 0.5, a: 0.012 });
    A._noise(g, t + 0.11, { kind: 'white', ft: 'bandpass', f: 3200, q: 2.5, dur: 0.022, g: 0.4, a: 0.0005 });
    A._tone(g, t + 0.11, { type: 'triangle', f: 950, dur: 0.022, g: 0.22, a: 0.0005 });
  },
  magIn(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2800, q: 2, dur: 0.026, g: 0.5, a: 0.0005 });
    A._tone(g, t + 0.045, { type: 'square', f: 1250, f1: 900, dur: 0.022, g: 0.24, a: 0.0005, lp: 5000 });
    A._noise(g, t + 0.045, { kind: 'white', ft: 'bandpass', f: 1900, q: 1.6, dur: 0.036, g: 0.6, a: 0.0005 });
    A._tone(g, t + 0.045, { type: 'sine', f: 190, f1: 118, dur: 0.065, g: 0.45, a: 0.001 });
  },
  boltBack(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1000, f1: 600, ftT: 0.13, q: 2, dur: 0.15, g: 0.55, a: 0.012 });
    A._tone(g, t, { type: 'sine', f: 2300, f1: 1900, dur: 0.05, g: 0.07, a: 0.004 });
    A._noise(g, t + 0.14, { kind: 'white', ft: 'bandpass', f: 2600, q: 3, dur: 0.016, g: 0.35, a: 0.0005 });
  },
  boltFwd(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 2600, dur: 0.022, g: 0.65, a: 0.0005 });
    A._tone(g, t, { type: 'square', f: 720, f1: 520, dur: 0.032, g: 0.32, a: 0.0005, lp: 4000 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 900, dur: 0.045, g: 0.35, a: 0.001 });
  },
  boltRelease(A, g, t) {
    const f = rnd(1850, 2050);
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3000, q: 2, dur: 0.02, g: 0.55, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f, dur: 0.24, g: 0.25, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 1.51, dur: 0.17, g: 0.16, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 2.27, dur: 0.11, g: 0.09, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: 165, f1: 100, dur: 0.055, g: 0.35, a: 0.001 });
  },
  magDrop(A, g, t) {
    A._tone(g, t, { type: 'sine', f: 150, f1: 84, dur: 0.075, g: 0.55, a: 0.001 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 700, dur: 0.065, g: 0.4, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1500, q: 1.5, dur: 0.03, g: 0.18, a: 0.001 });
  },
  shellInsert(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2500, q: 2, dur: 0.03, g: 0.45, a: 0.0005 });
    A._tone(g, t + 0.02, { type: 'triangle', f: 1100, f1: 800, dur: 0.026, g: 0.24, a: 0.0005 });
    A._noise(g, t + 0.05, { kind: 'white', ft: 'bandpass', f: 3600, q: 3, dur: 0.016, g: 0.3, a: 0.0005 });
  },
  boltUp(A, g, t) {
    A._tone(g, t, { type: 'triangle', f: 2100, f1: 2400, dur: 0.02, g: 0.3, a: 0.0005 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 5200, q: 3, dur: 0.022, g: 0.35, a: 0.0005 });
  },
  boltDown(A, g, t) {
    A._tone(g, t, { type: 'triangle', f: 1350, f1: 1000, dur: 0.04, g: 0.4, a: 0.0005 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2200, q: 2, dur: 0.04, g: 0.5, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f: 180, f1: 128, dur: 0.075, g: 0.42, a: 0.001 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 700, dur: 0.07, g: 0.32, a: 0.001 }); // 栓体压实的低频体
  },
  pinPull(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3400, f1: 4600, ftT: 0.05, q: 3, dur: 0.062, g: 0.45, a: 0.004 });
    A._tone(g, t, { type: 'triangle', f: 1900, f1: 2700, ft: 0.05, dur: 0.07, g: 0.3, a: 0.003 }); // 销子滑出的主体声（确定性，不靠随机噪声）
    A._tone(g, t + 0.05, { type: 'sine', f: 3600, dur: 0.075, g: 0.14, a: 0.001 });
    A._noise(g, t + 0.055, { kind: 'white', ft: 'highpass', f: 6000, dur: 0.014, g: 0.3, a: 0.0005 });
  },
  pinPing(A, g, t) {
    const f = rnd(4100, 4500);
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 7000, dur: 0.012, g: 0.3, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f, dur: 0.4, g: 0.24, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 1.46, dur: 0.3, g: 0.15, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 1.97, dur: 0.2, g: 0.09, a: 0.001 });
  },
  safetyClick(A, g, t) {
    A._tone(g, t, { type: 'triangle', f: 2900, dur: 0.03, g: 0.36, a: 0.0005 });
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 6500, dur: 0.03, g: 0.42, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f: 4100, dur: 0.075, g: 0.12, a: 0.001 }); // 弹簧回弹的余音
    A._tone(g, t + 0.012, { type: 'sine', f: 620, f1: 480, dur: 0.05, g: 0.24, a: 0.001 }); // 保险到位
  },
};
const RELOAD_PITCH = { ak: 0.9, m4: 1.1, pistol: 1.18, awp: 0.78 };

// ───────────────────────── 脚步材质 ─────────────────────────
const STEP = {
  sand(A, g, t, k) {
    // 沙地：带通噪声沙沙
    A._noise(g, t, { kind: 'pink', ft: 'bandpass', f: 1300, f1: 800, ftT: 0.12, q: 0.5, dur: 0.19, g: 0.6 * k, a: 0.025 });
    A._noise(g, t + 0.02, { kind: 'white', ft: 'highpass', f: 3200, dur: 0.15, g: 0.18 * k, a: 0.03 });
    A._tone(g, t, { type: 'sine', f: 95, f1: 60, dur: 0.07, g: 0.22 * k, a: 0.004 });
  },
  wood(A, g, t, k) {
    // 木板：低频空腔咚咚
    const f = rnd(130, 155);
    A._tone(g, t, { type: 'sine', f, f1: f * 0.68, dur: 0.15, g: 0.75 * k, a: 0.002 });
    A._tone(g, t, { type: 'sine', f: f * 2.05, dur: 0.075, g: 0.24 * k, a: 0.002 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 520, dur: 0.09, g: 0.45 * k, a: 0.002 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1100, q: 1.5, dur: 0.02, g: 0.16 * k, a: 0.001 });
  },
  metal(A, g, t, k) {
    // 金属：带泛音的当啷
    const f = rnd(480, 560);
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2800, q: 1.5, dur: 0.03, g: 0.38 * k, a: 0.0008 });
    A._tone(g, t, { type: 'sine', f, dur: 0.23, g: 0.34 * k, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 2.27, dur: 0.27, g: 0.22 * k, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 3.33, dur: 0.19, g: 0.14 * k, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: f * 5.02, dur: 0.11, g: 0.09 * k, a: 0.001 });
    A._tone(g, t, { type: 'sine', f: 112, f1: 80, dur: 0.06, g: 0.32 * k, a: 0.002 });
  },
  stone(A, g, t, k) {
    // 石头：清脆短促
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: rnd(2200, 2700), q: 1.6, dur: 0.042, g: 0.6 * k, a: 0.0008 });
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 5000, dur: 0.024, g: 0.28 * k, a: 0.0006 });
    A._tone(g, t, { type: 'sine', f: 205, f1: 130, dur: 0.05, g: 0.42 * k, a: 0.001 });
    A._noise(g, t + 0.035, { kind: 'white', ft: 'bandpass', f: 3400, q: 2, dur: 0.02, g: 0.2 * k, a: 0.0008 });
  },
};

// ───────────────────────── 子弹落点材质 ─────────────────────────
const IMPACT = {
  sand(A, g, t) {
    A._noise(g, t, { kind: 'pink', ft: 'bandpass', f: 1500, f1: 900, ftT: 0.1, q: 0.5, dur: 0.14, g: 0.75, a: 0.002 });
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 4000, dur: 0.1, g: 0.2, a: 0.002 });
    A._tone(g, t, { type: 'sine', f: 110, f1: 70, dur: 0.06, g: 0.32, a: 0.002 });
  },
  stone(A, g, t) {
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3300, q: 2, dur: 0.03, g: 0.8, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f: rnd(4800, 5600), f1: 3600, dur: 0.09, g: 0.14, a: 0.0008 });
    A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1300, dur: 0.05, g: 0.45, a: 0.001 });
    A._noise(g, t + 0.02, { kind: 'white', ft: 'highpass', f: 5000, dur: 0.06, g: 0.12, a: 0.004 });
  },
  wood(A, g, t) {
    A._tone(g, t, { type: 'sine', f: 270, f1: 150, dur: 0.07, g: 0.75, a: 0.001 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1250, q: 1.5, dur: 0.045, g: 0.55, a: 0.0008 });
    A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2900, q: 3, dur: 0.02, g: 0.28, a: 0.0005 });
  },
  metal(A, g, t) {
    const f = rnd(1300, 1500);
    A._noise(g, t, { kind: 'white', ft: 'highpass', f: 3000, dur: 0.02, g: 0.55, a: 0.0005 });
    A._tone(g, t, { type: 'sine', f, dur: 0.32, g: 0.3, a: 0.0008 });
    A._tone(g, t, { type: 'sine', f: f * 1.64, dur: 0.26, g: 0.22, a: 0.0008 });
    A._tone(g, t, { type: 'sine', f: f * 2.39, dur: 0.18, g: 0.15, a: 0.0008 });
    A._tone(g, t, { type: 'sine', f: f * 3.37, dur: 0.12, g: 0.09, a: 0.0008 });
  },
};

// ───────────────────────── 无线电音节表 ─────────────────────────
// [起始偏移, 时长, 音高系数, 共振峰 F1, 共振峰 F2]
const RADIO = {
  go: [[0.03, 0.11, 1.0, 420, 1150], [0.17, 0.13, 1.12, 480, 900]],
  plant: [[0.03, 0.1, 1.05, 650, 1100], [0.16, 0.09, 0.95, 400, 1900], [0.28, 0.16, 1.0, 600, 950]],
  defuse: [[0.03, 0.09, 0.92, 350, 2000], [0.15, 0.12, 1.08, 500, 1500], [0.3, 0.15, 0.88, 380, 2100]],
  enemySpotted: [
    [0.03, 0.08, 1.15, 550, 1700],
    [0.13, 0.08, 1.1, 420, 2000],
    [0.23, 0.1, 1.2, 600, 1300],
    [0.35, 0.11, 0.95, 450, 1000],
  ],
  bombDown: [[0.03, 0.13, 1.0, 600, 1000], [0.19, 0.1, 0.9, 450, 1300], [0.32, 0.18, 0.8, 350, 800]],
  needBackup: [[0.03, 0.12, 1.1, 300, 2200], [0.18, 0.12, 1.0, 350, 1800], [0.33, 0.2, 0.95, 550, 950]],
};

// ───────────────────────── 一次性音效表 ─────────────────────────
// lv: 音量；rv: 混响 send；ui: 永远 2D；ownLv: own=true 时的音量系数
const SFX = {
  shot: {
    lv: 1.0,
    ownLv: 1.15,
    fn(A, g, t, o) {
      const id = o.weaponId || o.weapon || o.id;
      const build = GUN[id] || GUN.ak;
      A._send(g, GUN_REVERB[id] || 0.24);
      build(A, g, t, !!o.own);
    },
  },
  dryFire: {
    lv: 4.0,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3800, q: 3, dur: 0.02, g: 0.55, a: 0.0005 });
      A._tone(g, t, { type: 'square', f: 1900, f1: 1500, dur: 0.014, g: 0.2, a: 0.0005, lp: 6000 });
      A._noise(g, t + 0.028, { kind: 'white', ft: 'bandpass', f: 2400, q: 2.5, dur: 0.022, g: 0.28, a: 0.0005 });
    },
  },
  reload: {
    lv: 0.6,
    lvBy: { boltBack: 2.2, boltFwd: 1.6, shellInsert: 2.2, boltUp: 4.2, pinPull: 1.9, safetyClick: 3.2 },
    rv: 0.06,
    fn(A, g, t, o) {
      g.pitch = RELOAD_PITCH[o.weaponId] || 1;
      (RELOAD[o.stage] || RELOAD.magIn)(A, g, t);
    },
  },
  shellCasing: {
    lv: 0.5,
    lvBy: { sand: 4.3, stone: 2.5 },
    rv: 0.08,
    fn(A, g, t, o) {
      // 高频金属「叮」，按材质改变余响与伴随声
      const s = o.surface;
      const base = rnd(3000, 3700);
      const ring = s === 'metal' ? 0.34 : s === 'sand' ? 0.07 : s === 'wood' ? 0.14 : 0.18;
      const amp = s === 'sand' ? 0.12 : 0.22;
      for (let b = 0; b < 2; b++) {
        const tb = t + (b ? rnd(0.08, 0.12) : 0);
        const k = b ? 0.45 : 1;
        const f = base * (b ? rnd(1.03, 1.1) : 1);
        A._noise(g, tb, { kind: 'white', ft: 'highpass', f: 6000, dur: 0.008, g: 0.3 * k, a: 0.0004 });
        A._tone(g, tb, { type: 'sine', f, dur: ring * (b ? 0.6 : 1), g: amp * k, a: 0.0006 });
        A._tone(g, tb, { type: 'sine', f: f * 1.47, dur: ring * 0.8 * (b ? 0.6 : 1), g: amp * 0.6 * k, a: 0.0006 });
        A._tone(g, tb, { type: 'sine', f: f * 2.09, dur: ring * 0.6 * (b ? 0.6 : 1), g: amp * 0.4 * k, a: 0.0006 });
      }
      if (s === 'sand') A._noise(g, t, { kind: 'pink', ft: 'bandpass', f: 1800, q: 0.6, dur: 0.08, g: 0.35, a: 0.004 });
      else if (s === 'wood') {
        A._tone(g, t, { type: 'sine', f: 320, f1: 240, dur: 0.05, g: 0.4, a: 0.001 });
        A._tone(g, t, { type: 'sine', f: 185, f1: 150, dur: 0.07, g: 0.34, a: 0.001 }); // 木板的空腔声
        A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 600, dur: 0.06, g: 0.32, a: 0.001 });
      } else if (s === 'metal') A._tone(g, t, { type: 'sine', f: 900, f1: 860, dur: 0.12, g: 0.14, a: 0.001 });
      else A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2600, q: 2, dur: 0.015, g: 0.3, a: 0.0005 });
    },
  },
  footstep: {
    lv: 0.65,
    rv: 0.06,
    ownLv: 1.0,
    lvBy: { sand: 1.6, stone: 1.4 },
    fn(A, g, t, o) {
      (STEP[o.surface] || STEP.stone)(A, g, t, o.run ? 1.25 : 1);
    },
  },
  land: {
    lv: 0.75,
    rv: 0.1,
    fn(A, g, t, o) {
      const k = 0.35 + 0.65 * clamp(num(o.strength, 0.6), 0, 1);
      A._tone(g, t, { type: 'sine', f: 125, f1: 48, ft: 0.08, dur: 0.17, g: 0.85 * k, a: 0.002 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 600, f1: 250, ftT: 0.08, dur: 0.14, g: 0.6 * k, a: 0.002 });
      A._noise(g, t + 0.01, { kind: 'white', ft: 'bandpass', f: 1500, q: 0.8, dur: 0.07, g: 0.16 * k, a: 0.006 });
    },
  },
  jump: {
    lv: 0.5,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 700, f1: 1500, ftT: 0.1, q: 1.2, dur: 0.14, g: 0.4, a: 0.02 });
      A._tone(g, t, { type: 'sine', f: 150, f1: 230, dur: 0.075, g: 0.32, a: 0.004 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 500, dur: 0.055, g: 0.28, a: 0.002 });
    },
  },
  hit: {
    lv: 0.75,
    lvBy: { headshot: 1.5 },
    rv: 0.08,
    fn(A, g, t, o) {
      if (o.headshot) {
        // 爆头：音调明显更高更脆
        A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 4300, q: 2.2, dur: 0.045, g: 0.75, a: 0.0006 });
        A._tone(g, t, { type: 'triangle', f: 2500, f1: 1700, dur: 0.04, g: 0.45, a: 0.0006 });
        A._tone(g, t, { type: 'sine', f: 950, f1: 620, dur: 0.06, g: 0.38, a: 0.0008 });
        A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 800, dur: 0.05, g: 0.32, a: 0.001 });
      } else {
        A._tone(g, t, { type: 'sine', f: 190, f1: 85, dur: 0.085, g: 0.75, a: 0.001 });
        A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 950, dur: 0.075, g: 0.55, a: 0.001 });
        A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1700, q: 1, dur: 0.024, g: 0.28, a: 0.0006 });
      }
    },
  },
  hitMarker: {
    lv: 1.25,
    ui: 1,
    fn(A, g, t, o) {
      if (o.headshot) {
        A._tone(g, t, { type: 'triangle', f: 2500, dur: 0.075, g: 0.45, a: 0.0008 });
        A._tone(g, t, { type: 'sine', f: 3750, dur: 0.095, g: 0.28, a: 0.0008 });
        A._noise(g, t, { kind: 'white', ft: 'highpass', f: 6000, dur: 0.022, g: 0.22, a: 0.0005 });
      } else {
        A._tone(g, t, { type: 'triangle', f: 1450, f1: 1250, dur: 0.05, g: 0.45, a: 0.0008 });
        A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3200, q: 2, dur: 0.014, g: 0.18, a: 0.0005 });
      }
    },
  },
  killConfirm: {
    lv: 0.6,
    ui: 1,
    rv: 0.12,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 880, dur: 0.13, g: 0.42, a: 0.002 });
      A._tone(g, t + 0.075, { type: 'sine', f: 1320, dur: 0.2, g: 0.48, a: 0.002 });
      A._tone(g, t + 0.075, { type: 'triangle', f: 2640, dur: 0.12, g: 0.13, a: 0.002 });
      A._tone(g, t, { type: 'sine', f: 160, f1: 90, dur: 0.085, g: 0.42, a: 0.001 });
    },
  },
  hurt: {
    lv: 0.8,
    ui: 1,
    rv: 0.05,
    fn(A, g, t, o) {
      const k = 0.45 + 0.55 * clamp(num(o.amount, 20) / 60, 0, 1);
      A._tone(g, t, { type: 'sawtooth', f: 150, f1: 95, dur: 0.18, g: 0.55 * k, a: 0.004, lp: 650 }); // 闷哼
      A._tone(g, t, { type: 'sine', f: 72, f1: 38, dur: 0.23, g: 0.85 * k, a: 0.002 }); // 低频冲击
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 450, dur: 0.12, g: 0.5 * k, a: 0.002 });
    },
  },
  death: {
    lv: 0.75,
    rv: 0.15,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sawtooth', f: 170, f1: 65, dur: 0.42, g: 0.45, a: 0.01, lp: 520 });
      A._tone(g, t + 0.3, { type: 'sine', f: 95, f1: 40, dur: 0.3, g: 0.75, a: 0.003 }); // 倒地
      A._noise(g, t + 0.3, { kind: 'pink', ft: 'lowpass', f: 500, dur: 0.17, g: 0.55, a: 0.003 });
      A._noise(g, t + 0.32, { kind: 'white', ft: 'bandpass', f: 1400, q: 0.8, dur: 0.09, g: 0.16, a: 0.008 });
    },
  },
  bulletImpact: {
    lv: 0.7,
    lvBy: { sand: 2.7, stone: 8.6 },
    rv: 0.12,
    fn(A, g, t, o) {
      (IMPACT[o.surface] || IMPACT.stone)(A, g, t);
    },
  },
  bulletWhiz: {
    lv: 0.85,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, {
        kind: 'white',
        ft: 'bandpass',
        f: rnd(3200, 4200),
        f1: rnd(700, 1000),
        ftT: 0.16,
        q: 5,
        dur: 0.21,
        g: 0.75,
        a: 0.03,
      });
      A._noise(g, t, { kind: 'white', ft: 'highpass', f: 5500, dur: 0.014, g: 0.4, a: 0.0005 });
      A._noise(g, t + 0.02, { kind: 'pink', ft: 'bandpass', f: 1200, f1: 500, ftT: 0.15, q: 1.5, dur: 0.19, g: 0.28, a: 0.03 });
    },
  },
  knifeSwing: {
    lv: 0.55,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 800, f1: 2800, ftT: 0.11, q: 2.2, dur: 0.18, g: 0.65, a: 0.035 });
      A._noise(g, t + 0.04, { kind: 'white', ft: 'highpass', f: 4500, dur: 0.08, g: 0.18, a: 0.03 });
    },
  },
  knifeHit: {
    lv: 0.7,
    rv: 0.08,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 210, f1: 95, dur: 0.075, g: 0.65, a: 0.001 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1600, dur: 0.065, g: 0.6, a: 0.001 });
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 4200, q: 2, dur: 0.024, g: 0.38, a: 0.0005 });
      A._tone(g, t, { type: 'sine', f: 2900, dur: 0.065, g: 0.08, a: 0.0008 });
    },
  },
  grenadeBounce: {
    lv: 0.6,
    rv: 0.12,
    fn(A, g, t) {
      const f = rnd(850, 980);
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 800, dur: 0.045, g: 0.55, a: 0.001 });
      A._tone(g, t, { type: 'sine', f, dur: 0.13, g: 0.38, a: 0.0008 });
      A._tone(g, t, { type: 'sine', f: f * 1.73, dur: 0.1, g: 0.24, a: 0.0008 });
      A._tone(g, t, { type: 'sine', f: f * 2.6, dur: 0.07, g: 0.13, a: 0.0008 });
    },
  },
  grenadePin: {
    lv: 1.4,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3500, f1: 4800, ftT: 0.05, q: 3, dur: 0.062, g: 0.55, a: 0.003 });
      A._tone(g, t + 0.05, { type: 'sine', f: 5200, dur: 0.15, g: 0.12, a: 0.001 });
      A._noise(g, t + 0.05, { kind: 'white', ft: 'highpass', f: 6500, dur: 0.014, g: 0.32, a: 0.0005 });
    },
  },
  grenadeThrow: {
    lv: 0.55,
    rv: 0.05,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 500, f1: 1600, ftT: 0.18, q: 1.4, dur: 0.25, g: 0.55, a: 0.04 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1000, dur: 0.12, g: 0.28, a: 0.01 });
    },
  },
  explosion: {
    lv: 1.0,
    rv: 0.7,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1300, q: 0.7, dur: 0.09, g: 0.85, a: 0.0008 }); // 初始爆裂
      A._tone(g, t, { type: 'sine', f: 75, f1: 24, ft: 0.5, dur: 1.2, g: 1.0, a: 0.002, floor: 0.0008 }); // 超低频
      A._tone(g, t, { type: 'triangle', f: 140, f1: 45, ft: 0.25, dur: 0.5, g: 0.65, a: 0.002 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 1100, f1: 110, ftT: 0.8, dur: 1.5, g: 1.0, q: 0.6, a: 0.003 });
      A._noise(g, t + 0.12, { kind: 'white', ft: 'bandpass', f: 2600, f1: 1200, ftT: 0.4, q: 0.8, dur: 0.6, g: 0.15, a: 0.05 }); // 碎屑
    },
  },
  bombBeep: {
    lv: 0.55,
    rv: 0.1,
    fn(A, g, t, o) {
      const u = clamp(num(o.urgency, 0), 0, 1);
      const f = 2000 + 700 * u;
      A._tone(g, t, { type: 'sine', f, dur: 0.075, g: 0.6, a: 0.002, hold: 0.03 });
      A._tone(g, t, { type: 'square', f: f / 2, dur: 0.065, g: 0.11, a: 0.002, lp: 5000, hold: 0.02 });
      if (u > 0.75) A._tone(g, t + 0.09, { type: 'sine', f: f * 1.12, dur: 0.055, g: 0.45, a: 0.002, hold: 0.015 });
    },
  },
  bombPlant: {
    lv: 0.6,
    rv: 0.1,
    fn(A, g, t) {
      const fs = [1250, 1560, 1870];
      for (let i = 0; i < 3; i++) {
        A._tone(g, t + i * 0.09, { type: 'square', f: fs[i], dur: 0.065, g: 0.2, a: 0.002, lp: 4500, hold: 0.025 });
      }
      A._tone(g, t + 0.32, { type: 'sine', f: 160, f1: 85, dur: 0.095, g: 0.65, a: 0.002 }); // 压实
      A._noise(g, t + 0.32, { kind: 'white', ft: 'bandpass', f: 2100, q: 1.5, dur: 0.04, g: 0.45, a: 0.001 });
    },
  },
  bombDefuseStart: {
    lv: 0.55,
    rv: 0.05,
    fn(A, g, t) {
      for (let i = 0; i < 7; i++) {
        const ti = t + i * 0.17;
        A._tone(g, ti, { type: 'sine', f: 3300 - i * 60, dur: 0.028, g: 0.34, a: 0.0008 });
        A._noise(g, ti, { kind: 'white', ft: 'bandpass', f: 4200, q: 3, dur: 0.014, g: 0.22, a: 0.0005 });
      }
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1800, q: 2, dur: 0.05, g: 0.32, a: 0.004 }); // 钳子夹住
    },
  },
  bombDefused: {
    lv: 0.65,
    rv: 0.2,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 1400, f1: 380, ft: 0.45, dur: 0.5, g: 0.38, a: 0.004 }); // 断电下滑
      A._tone(g, t + 0.3, { type: 'sine', f: 660, dur: 0.17, g: 0.42, a: 0.003 });
      A._tone(g, t + 0.42, { type: 'sine', f: 990, dur: 0.32, g: 0.48, a: 0.003 });
      A._noise(g, t, { kind: 'white', ft: 'highpass', f: 5000, dur: 0.03, g: 0.22, a: 0.0005 });
    },
  },
  bombExplode: {
    lv: 1.0,
    rv: 0.85,
    fn(A, g, t) {
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 1000, q: 0.6, dur: 0.12, g: 0.9, a: 0.0008 });
      A._tone(g, t, { type: 'sine', f: 62, f1: 20, ft: 0.7, dur: 1.6, g: 1.0, a: 0.002, floor: 0.0006 });
      A._tone(g, t, { type: 'triangle', f: 110, f1: 35, ft: 0.35, dur: 0.7, g: 0.7, a: 0.002 });
      A._noise(g, t, { kind: 'pink', ft: 'lowpass', f: 900, f1: 90, ftT: 1.1, dur: 2.0, g: 1.0, q: 0.6, a: 0.003 });
      A._noise(g, t + 0.2, { kind: 'white', ft: 'bandpass', f: 2200, f1: 900, ftT: 0.6, q: 0.7, dur: 0.9, g: 0.17, a: 0.08 });
    },
  },
  uiClick: {
    lv: 1.3,
    ui: 1,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 1450, f1: 1150, dur: 0.04, g: 0.45, a: 0.0008 });
      A._noise(g, t, { kind: 'white', ft: 'highpass', f: 6000, dur: 0.014, g: 0.22, a: 0.0005 });
    },
  },
  uiHover: {
    lv: 1.5,
    ui: 1,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 2300, dur: 0.035, g: 0.36, a: 0.002 });
      A._tone(g, t, { type: 'sine', f: 3450, dur: 0.025, g: 0.12, a: 0.002 });
    },
  },
  buy: {
    lv: 0.55,
    ui: 1,
    rv: 0.08,
    fn(A, g, t) {
      A._tone(g, t, { type: 'triangle', f: 1760, dur: 0.095, g: 0.38, a: 0.001 });
      A._tone(g, t + 0.065, { type: 'triangle', f: 2637, dur: 0.21, g: 0.42, a: 0.001 });
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 6500, q: 2, dur: 0.04, g: 0.22, a: 0.0005 });
      A._tone(g, t, { type: 'sine', f: 520, dur: 0.055, g: 0.17, a: 0.001 });
    },
  },
  buyFail: {
    lv: 0.55,
    ui: 1,
    fn(A, g, t) {
      A._tone(g, t, { type: 'square', f: 185, dur: 0.12, g: 0.34, a: 0.002, lp: 1800, hold: 0.06 });
      A._tone(g, t + 0.14, { type: 'square', f: 138, dur: 0.17, g: 0.34, a: 0.002, lp: 1500, hold: 0.08 });
    },
  },
  pickup: {
    lv: 1.2,
    ui: 1,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 700, f1: 1450, ft: 0.07, dur: 0.095, g: 0.45, a: 0.002 });
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2600, q: 1.5, dur: 0.032, g: 0.28, a: 0.001 });
      A._tone(g, t + 0.05, { type: 'triangle', f: 1900, dur: 0.055, g: 0.17, a: 0.001 });
    },
  },
  roundStart: {
    lv: 0.6,
    ui: 1,
    rv: 0.25,
    fn(A, g, t) {
      const fs = [440, 554.4, 659.3];
      for (let i = 0; i < 3; i++) {
        A._tone(g, t + i * 0.12, { type: 'triangle', f: fs[i], dur: i === 2 ? 0.4 : 0.17, g: 0.42, a: 0.004 });
        A._tone(g, t + i * 0.12, { type: 'sine', f: fs[i] * 2, dur: 0.13, g: 0.13, a: 0.004 });
      }
      A._tone(g, t, { type: 'sine', f: 110, dur: 0.5, g: 0.32, a: 0.01 });
    },
  },
  roundWin: {
    lv: 0.6,
    ui: 1,
    rv: 0.3,
    fn(A, g, t) {
      const fs = [523.3, 659.3, 784, 1046.5];
      for (let i = 0; i < 4; i++) {
        A._tone(g, t + i * 0.09, { type: 'triangle', f: fs[i], dur: i === 3 ? 0.6 : 0.21, g: 0.4, a: 0.004 });
        A._tone(g, t + i * 0.09, { type: 'sine', f: fs[i] * 2, dur: 0.16, g: 0.11, a: 0.004 });
      }
      A._tone(g, t + 0.27, { type: 'sine', f: 261.6, dur: 0.6, g: 0.27, a: 0.01 });
    },
  },
  roundLose: {
    lv: 0.6,
    ui: 1,
    rv: 0.3,
    fn(A, g, t) {
      const fs = [440, 370, 311.1, 233.1];
      for (let i = 0; i < 4; i++) {
        A._tone(g, t + i * 0.13, { type: 'triangle', f: fs[i], dur: i === 3 ? 0.65 : 0.23, g: 0.42, a: 0.006 });
      }
      A._tone(g, t + 0.39, { type: 'sine', f: 116.5, dur: 0.65, g: 0.32, a: 0.01 });
    },
  },
  matchWin: {
    lv: 0.65,
    ui: 1,
    rv: 0.35,
    fn(A, g, t) {
      const fs = [523.3, 659.3, 784, 1046.5, 1318.5];
      for (let i = 0; i < 5; i++) {
        A._tone(g, t + i * 0.11, { type: 'triangle', f: fs[i], dur: 0.26, g: 0.37, a: 0.004 });
        A._tone(g, t + i * 0.11, { type: 'square', f: fs[i] / 2, dur: 0.21, g: 0.07, a: 0.004, lp: 3000 });
      }
      const tc = t + 0.6;
      for (const f of [523.3, 659.3, 784, 1046.5]) {
        A._tone(g, tc, { type: 'triangle', f, dur: 1.0, g: 0.22, a: 0.006 });
      }
      A._tone(g, tc, { type: 'sine', f: 130.8, dur: 1.0, g: 0.32, a: 0.01 });
    },
  },
  matchLose: {
    lv: 0.65,
    ui: 1,
    rv: 0.35,
    fn(A, g, t) {
      const fs = [392, 329.6, 261.6, 196];
      for (let i = 0; i < 4; i++) {
        A._tone(g, t + i * 0.2, { type: 'triangle', f: fs[i], dur: i === 3 ? 1.1 : 0.31, g: 0.42, a: 0.008 });
      }
      A._tone(g, t + 0.6, { type: 'sine', f: 98, dur: 1.1, g: 0.42, a: 0.01 });
      A._tone(g, t + 0.6, { type: 'sawtooth', f: 196, f1: 185, dur: 1.0, g: 0.09, a: 0.02, lp: 900 });
    },
  },
  countdownTick: {
    lv: 1.2,
    ui: 1,
    fn(A, g, t) {
      A._tone(g, t, { type: 'sine', f: 1000, dur: 0.065, g: 0.55, a: 0.001, hold: 0.01 });
      A._tone(g, t, { type: 'sine', f: 2000, dur: 0.035, g: 0.17, a: 0.001 });
      A._noise(g, t, { kind: 'white', ft: 'bandpass', f: 3500, q: 3, dur: 0.012, g: 0.22, a: 0.0005 });
    },
  },
  radio: {
    lv: 0.2,
    ui: 1,
    rv: 0.06,
    fn(A, g, t, o) {
      A._radio(g, t, o.kind);
    },
  },
};

// ───────────────────────── 主类 ─────────────────────────
export class AudioSys {
  /** @param {{context?: BaseAudioContext}} [opts] 可注入 OfflineAudioContext（测试用） */
  constructor({ context } = {}) {
    this.ctx = null;
    this.ok = false;
    this.offline = false;
    this._vol = 0.8;
    this._last = Object.create(null);
    this._lx = 0;
    this._ly = 0;
    this._lz = 0;
    this._pool = null;
    this._live2d = 0;
    this._liveNodes = 0;
    this._amb = null;
    this._ambOn = false;
    this._stat = { played: 0, dropped: 0, rateLimited: 0, culled: 0, errors: 0 };
    this._lastError = null;
    try {
      if (context) this._attach(context);
    } catch (e) {
      this._fail(e);
    }
  }

  _fail(e) {
    this._stat.errors++;
    this._lastError = e;
    try {
      this.ok = false;
    } catch (_) {
      /* noop */
    }
  }

  _attach(ctx) {
    this.ctx = ctx;
    this.offline = typeof ctx.startRendering === 'function';
    this._build();
    this.ok = true;
  }

  /** 总线 / 压缩 / 混响 / 噪声缓冲：只在拿到 context 时建一次。 */
  _build() {
    const c = this.ctx;
    const sr = c.sampleRate || 44100;
    this._white = this._mkNoise(sr, 2, false);
    this._pink = this._mkNoise(sr, 3, true);

    const master = c.createGain();
    master.gain.value = this._vol;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -8;
    comp.knee.value = 6;
    comp.ratio.value = 6;
    comp.attack.value = 0.002;
    comp.release.value = 0.18;
    const clip = c.createWaveShaper();
    clip.curve = softClipCurve();
    clip.oversample = '2x';
    master.connect(comp);
    comp.connect(clip);
    clip.connect(c.destination);
    this.master = master;

    this.bus2d = c.createGain();
    this.bus2d.gain.value = GAIN_2D;
    this.bus2d.connect(master);
    this.bus3d = c.createGain();
    this.bus3d.gain.value = 1;
    this.bus3d.connect(master);

    this.revIn = c.createGain();
    const conv = c.createConvolver();
    conv.buffer = this._mkIR(sr, 1.4);
    const revOut = c.createGain();
    revOut.gain.value = 0.85;
    this.revIn.connect(conv);
    conv.connect(revOut);
    revOut.connect(master);
  }

  /** 预生成噪声缓冲：白噪 2s、粉噪 3s，循环播放；首尾交叉淡化保证无缝。 */
  _mkNoise(sr, sec, pink) {
    const c = this.ctx;
    const n = Math.floor(sr * sec);
    const F = 2048;
    const raw = new Float32Array(n + F);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n + F; i++) {
      const w = Math.random() * 2 - 1;
      if (!pink) {
        raw[i] = w;
        continue;
      }
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    const buf = c.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = raw[i];
    for (let i = 0; i < F; i++) {
      const w = i / F;
      d[i] = raw[i] * w + raw[n + i] * (1 - w);
    }
    return buf;
  }

  /** 混响脉冲响应：指数衰减噪声（尾部逐渐变暗）+ 几处早期反射，约 1.4s。 */
  _mkIR(sr, dur) {
    const c = this.ctx;
    const n = Math.floor(sr * dur);
    const buf = c.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const tt = i / sr;
        const e = Math.exp((-6.9 * tt) / dur);
        const k = 0.25 + 0.6 * (tt / dur);
        lp += (1 - k) * (Math.random() * 2 - 1 - lp);
        d[i] = lp * e * (tt < 0.004 ? tt / 0.004 : 1);
      }
      const taps =
        ch === 0
          ? [[0.011, 0.55], [0.023, -0.4], [0.041, 0.3], [0.067, -0.2]]
          : [[0.013, -0.5], [0.027, 0.42], [0.046, -0.28], [0.071, 0.22]];
      for (const [tt, a] of taps) {
        const i0 = Math.floor(tt * sr);
        for (let j = 0; j < 24; j++) d[i0 + j] += a * (1 - j / 24) * 0.6;
      }
    }
    return buf;
  }

  /** 可以真正发声了吗？（OfflineAudioContext 渲染前 state 也是 suspended，要放行） */
  _ready() {
    return this.ok && (this.offline || this.ctx.state === 'running');
  }

  // ───────────── 发声通道池 ─────────────
  _ensurePool() {
    if (this._pool) return this._pool;
    const c = this.ctx;
    const pool = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      const inp = c.createGain();
      inp.gain.value = 1; // 通道本身不静音：没有源连着时输出自然为 0
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 19000;
      lp.Q.value = 0.5;
      const pan = c.createPanner();
      pan.panningModel = 'HRTF';
      pan.distanceModel = 'inverse';
      pan.refDistance = 4;
      pan.rolloffFactor = 1.2;
      pan.maxDistance = 10000;
      inp.connect(lp);
      lp.connect(pan);
      pan.connect(this.bus3d);
      pool.push({ in: inp, lp, pan, busy: false, endTime: 0, prio: 0, grp: null });
    }
    this._pool = pool;
    return pool;
  }

  /** 分配一路通道：空闲优先；全忙时顶掉优先级（音量/距离）最低的那一路。 */
  _allocVoice(prio, t) {
    const pool = this._ensurePool();
    const now = this.ctx.currentTime;
    let best = null;
    let freeOne = null;
    for (let i = 0; i < pool.length; i++) {
      const v = pool[i];
      if (!v.busy) {
        freeOne = v;
        break;
      }
      if (now >= v.endTime) {
        this._release(v, now);
        freeOne = v;
        break;
      }
      if (!best || v.prio < best.prio) best = v;
    }
    if (freeOne) return freeOne;
    if (best && best.prio < prio) {
      // 抢占：旧声音静音但保持连接（否则它的发声单元不会触发 onended，节点就漏了）
      if (best.grp) {
        best.grp.mute(t);
        best.grp.stolen = true;
        best.grp = null;
      }
      return best;
    }
    return null;
  }

  /** 通道自然结束：静音 + 回收组节点。 */
  _release(v, t) {
    const g = v.grp;
    v.grp = null;
    v.busy = false;
    if (g) g.free();
  }

  // ───────────── 发声单元 ─────────────
  /** 登记一个发声单元：结束后断开所有节点并让所属分组回收。 */
  _reg(g, src, nodes, t1) {
    const cnt = nodes.length;
    this._liveNodes += cnt;
    g.n++;
    if (t1 > g.end) g.end = t1;
    let done = false;
    src.onended = () => {
      if (done) return; // 同一个源只会 ended 一次；这里只是防御
      done = true;
      this._liveNodes -= cnt;
      for (let i = 0; i < nodes.length; i++) {
        try {
          nodes[i].disconnect();
        } catch (e) {
          /* 已断开 */
        }
      }
      g.n--;
      if (g.n <= 0 && g.free) g.free();
    };
  }

  /** 振荡器单元。p: {type,f,f1,ft,dur,g,a,hold,lp,lin,floor,det} */
  _tone(g, t, p) {
    const c = this.ctx;
    const k = g.pitch || 1;
    const osc = c.createOscillator();
    osc.type = p.type || 'sine';
    const f0 = Math.max(1, p.f * k);
    osc.frequency.setValueAtTime(f0, t);
    if (p.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(1, p.f1 * k), t + (p.ft || p.dur));
    if (p.det) osc.detune.value = p.det;
    const amp = c.createGain();
    env(amp.gain, t, p);
    osc.connect(amp);
    const nodes = [osc, amp];
    if (p.lp) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = clamp(p.lp * k, 20, 20000);
      amp.connect(f);
      f.connect(g.out);
      nodes.push(f);
    } else {
      amp.connect(g.out);
    }
    osc.start(t);
    osc.stop(t + p.dur + 0.04);
    this._reg(g, osc, nodes, t + p.dur + 0.04);
  }

  /** 噪声单元。p: {kind,ft,f,f1,ftT,q,dur,g,a,hold,lin,floor} */
  _noise(g, t, p) {
    const c = this.ctx;
    const k = g.pitch || 1;
    const buf = p.kind === 'pink' ? this._pink : this._white;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = p.ft || 'bandpass';
    f.frequency.setValueAtTime(clamp(p.f * k, 20, 20000), t);
    if (p.f1) f.frequency.exponentialRampToValueAtTime(clamp(p.f1 * k, 20, 20000), t + (p.ftT || p.dur));
    f.Q.value = Math.max(0, p.q || 0.7);
    const amp = c.createGain();
    env(amp.gain, t, p);
    src.connect(f);
    f.connect(amp);
    amp.connect(g.out);
    src.start(t, Math.random() * (buf.duration - 0.05));
    src.stop(t + p.dur + 0.04);
    this._reg(g, src, [src, f, amp], t + p.dur + 0.04);
  }

  /** 混响 send：2D 音效现挂一个 send 增益；3D 音效用组上的 send（被抢占时一起静音）。 */
  _send(g, v) {
    if (!(v > 0)) return;
    const c = this.ctx;
    const s = c.createGain();
    s.gain.value = g.voice ? v / (1 + (g.dist || 0) * 0.08) : v;
    g.out.connect(s);
    s.connect(this.revIn);
    g.nodes.push(s);
    g.count++;
    this._liveNodes++;
  }

  // ───────────── 播放入口 ─────────────
  _fire(name, def, o) {
    if (!this._ready()) return false;
    const nowMs = wallNow();
    // 同名音效 ≥30ms 内不重复触发；不同枪械算不同音色，不互相吞。
    const pos = def.ui ? null : o.pos || o.position || null;
    const key = o.weaponId ? name + ':' + o.weaponId : name;
    const last = this._last[key];
    if (last !== undefined && nowMs - last < RATE_MS) {
      this._stat.rateLimited++;
      return false;
    }
    this._last[key] = nowMs;
    const t = this.ctx.currentTime + 0.003;
    const ok = pos && typeof pos === 'object' ? this._play3d(def, o, t, pos) : this._play2d(def, o, t);
    if (ok) this._stat.played++;
    return ok;
  }

  _play2d(def, o, t) {
    if (this._live2d >= MAX_2D) {
      this._stat.dropped++;
      return false;
    }
    const c = this.ctx;
    const out = c.createGain();
    out.gain.value = def.lv * lvScale(def, o);
    out.connect(this.bus2d);
    const g = {
      out,
      t,
      n: 0,
      end: t,
      dead: false,
      stolen: false,
      nodes: [out],
      count: 1,
      pitch: 1,
      voice: null,
      dist: 0,
      mute() {
        try {
          out.gain.setTargetAtTime(0, t, 0.004);
        } catch (e) {
          out.gain.value = 0;
        }
      },
    };
    g.free = () => {
      if (g.dead) return;
      g.dead = true;
      this._live2d--;
      this._liveNodes -= g.count;
      for (let i = 0; i < g.nodes.length; i++) {
        try {
          g.nodes[i].disconnect();
        } catch (e) {
          /* noop */
        }
      }
    };
    this._liveNodes += 1;
    this._live2d++;
    try {
      if (def.rv) this._send(g, def.rv);
      def.fn(this, g, t, o);
    } catch (e) {
      g.free();
      throw e;
    }
    if (g.n === 0) g.free();
    return true;
  }

  _play3d(def, o, t, pos) {
    const x = num(pos.x, 0);
    const y = num(pos.y, 0);
    const z = num(pos.z, 0);
    const dx = x - this._lx;
    const dy = y - this._ly;
    const dz = z - this._lz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > MAX_DIST) {
      this._stat.culled++;
      return false;
    }
    const prio = def.lv / (1 + d * 0.06);
    const v = this._allocVoice(prio, t);
    if (!v) {
      this._stat.dropped++;
      return false;
    }
    setPos(v.pan, x, y, z);
    // 距离越远高频越少
    v.lp.frequency.setValueAtTime(clamp(19000 / (1 + d * 0.11), 800, 19000), t);
    const c = this.ctx;
    const out = c.createGain();
    // 距离衰减全部交给 PannerNode（契约：inverse / refDistance 4 / rolloff 1.2）；
    // 这里只补偿 HRTF 插入损耗。
    out.gain.value = def.lv * lvScale(def, o) * (1 + (GAIN_3D - 1) / (1 + d * 0.12));
    out.connect(v.in);
    const g = {
      out,
      t,
      n: 0,
      end: t,
      dead: false,
      stolen: false,
      nodes: [out],
      count: 1,
      pitch: 1,
      voice: v,
      dist: d,
      mute(tt) {
        try {
          out.gain.setTargetAtTime(0, tt, 0.004);
        } catch (e) {
          out.gain.value = 0;
        }
      },
    };
    g.free = () => {
      if (g.dead) return;
      g.dead = true;
      if (!g.stolen && v.grp === g) {
        v.grp = null;
        v.busy = false;
      }
      this._liveNodes -= g.count;
      for (let i = 0; i < g.nodes.length; i++) {
        try {
          g.nodes[i].disconnect();
        } catch (e) {
          /* noop */
        }
      }
    };
    this._liveNodes += 1;
    v.grp = g;
    v.busy = true;
    v.prio = prio;
    v.endTime = t + 4;
    try {
      if (def.rv) this._send(g, def.rv);
      def.fn(this, g, t, o);
    } catch (e) {
      g.free();
      throw e;
    }
    if (g.n === 0) g.free();
    else v.endTime = g.end + 0.06;
    return true;
  }

  // ───────────── 无线电 ─────────────
  /** 锯齿波 + 三共振峰 + 气声噪声 + 音节包络，再过对讲机带通与硬削波。 */
  _radio(g, t, kind) {
    const c = this.ctx;
    const syl = RADIO[kind] || RADIO.go;
    let total = 0;
    for (const s of syl) total = Math.max(total, s[0] + s[1]);
    total += 0.14;

    const osc = c.createOscillator();
    osc.type = 'sawtooth';
    const f1 = c.createBiquadFilter();
    f1.type = 'bandpass';
    f1.Q.value = 5;
    const f2 = c.createBiquadFilter();
    f2.type = 'bandpass';
    f2.Q.value = 7;
    const f3 = c.createBiquadFilter();
    f3.type = 'bandpass';
    f3.Q.value = 8;
    f3.frequency.value = 2700;
    const mix = c.createGain();
    mix.gain.value = 1.1;
    const envG = c.createGain();
    envG.gain.value = 0;
    osc.connect(f1);
    osc.connect(f2);
    osc.connect(f3);
    f1.connect(mix);
    f2.connect(mix);
    f3.connect(mix);
    mix.connect(envG);

    const nz = c.createBufferSource();
    nz.buffer = this._white;
    nz.loop = true;
    const nf = c.createBiquadFilter();
    nf.type = 'bandpass';
    nf.Q.value = 1.2;
    const ng = c.createGain();
    ng.gain.value = 0;
    nz.connect(nf);
    nf.connect(ng);
    ng.connect(envG);

    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 520;
    const sh = c.createWaveShaper();
    sh.curve = radioCurve();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3000;
    lp.Q.value = 1.2;
    envG.connect(hp);
    hp.connect(sh);
    sh.connect(lp);
    lp.connect(g.out);

    envG.gain.setValueAtTime(0, t);
    ng.gain.setValueAtTime(0, t);
    osc.frequency.setValueAtTime(118, t);
    for (const [off, dur, pm, a1, a2] of syl) {
      const ts = t + off;
      const te = ts + dur;
      const up = Math.min(0.025, dur * 0.3);
      const dn = Math.min(0.03, dur * 0.3);
      osc.frequency.setValueAtTime(118 * pm * 1.06, ts);
      osc.frequency.linearRampToValueAtTime(118 * pm * 0.9, te);
      f1.frequency.setValueAtTime(a1, ts);
      f2.frequency.setValueAtTime(a2, ts);
      nf.frequency.setValueAtTime(a2 * 1.6, ts);
      envG.gain.setValueAtTime(0, ts);
      envG.gain.linearRampToValueAtTime(1, ts + up);
      envG.gain.setValueAtTime(1, te - dn);
      envG.gain.linearRampToValueAtTime(0, te);
      ng.gain.setValueAtTime(0.55, ts); // 辅音气声在音节头
      ng.gain.linearRampToValueAtTime(0.1, ts + 0.04);
    }
    osc.start(t);
    nz.start(t, Math.random() * 1.5);
    osc.stop(t + total);
    nz.stop(t + total);
    this._reg(g, osc, [osc, f1, f2, f3, mix, envG, nz, nf, ng, hp, sh, lp], t + total);

    // 开头按键声 + 结尾静噪尾
    this._noise(g, t, { kind: 'white', ft: 'bandpass', f: 2600, q: 1.2, dur: 0.03, g: 0.35, a: 0.002 });
    this._noise(g, t + total - 0.08, { kind: 'white', ft: 'bandpass', f: 2200, q: 0.9, dur: 0.075, g: 0.4, a: 0.002 });
  }

  // ───────────── 环境风声 ─────────────
  _ambStart() {
    const c = this.ctx;
    const t = c.currentTime;
    const src1 = c.createBufferSource();
    src1.buffer = this._pink;
    src1.loop = true;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 420;
    bp.Q.value = 0.6;
    const g1 = c.createGain();
    g1.gain.value = 0.5;
    const lfo1 = c.createOscillator();
    lfo1.frequency.value = 0.08;
    const lg1 = c.createGain();
    lg1.gain.value = 220;
    lfo1.connect(lg1);
    lg1.connect(bp.frequency);
    const src2 = c.createBufferSource();
    src2.buffer = this._white;
    src2.loop = true;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 260;
    lp.Q.value = 0.4;
    const g2 = c.createGain();
    g2.gain.value = 0.25;
    const lfo2 = c.createOscillator();
    lfo2.frequency.value = 0.05;
    const lg2 = c.createGain();
    lg2.gain.value = 0.12;
    lfo2.connect(lg2);
    lg2.connect(g1.gain);
    const out = c.createGain();
    out.gain.value = 0;
    src1.connect(bp);
    bp.connect(g1);
    g1.connect(out);
    src2.connect(lp);
    lp.connect(g2);
    g2.connect(out);
    out.connect(this.bus2d);
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(0.22, t + 1.5);
    src1.start(t);
    src2.start(t, 0.7);
    lfo1.start(t);
    lfo2.start(t);
    this._amb = {
      out,
      srcs: [src1, src2, lfo1, lfo2],
      nodes: [src1, bp, g1, lfo1, lg1, src2, lp, g2, lfo2, lg2, out],
    };
  }

  _ambStop() {
    const a = this._amb;
    if (!a) return;
    this._amb = null;
    const t = this.ctx.currentTime;
    try {
      a.out.gain.cancelScheduledValues(t);
      a.out.gain.setValueAtTime(a.out.gain.value, t);
      a.out.gain.linearRampToValueAtTime(0, t + 0.6);
    } catch (e) {
      /* noop */
    }
    const kill = () => {
      for (let i = 0; i < a.nodes.length; i++) {
        try {
          a.nodes[i].disconnect();
        } catch (e) {
          /* noop */
        }
      }
    };
    a.srcs[0].onended = kill;
    for (const s of a.srcs) {
      try {
        s.stop(t + 0.7);
      } catch (e) {
        /* noop */
      }
    }
  }

  // ───────────── 契约 API ─────────────
  /** 首次用户手势后调用；可重复调用。永远 resolve，不抛异常。 */
  async resume() {
    try {
      if (!this.ctx) {
        const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
        if (!AC) return false;
        this._attach(new AC({ latencyHint: 'interactive' }));
      }
      if (!this.offline && this.ctx.state === 'suspended') {
        // 没有用户手势时 resume() 可能永远 pending：最多等 300ms，不阻塞启动
        await Promise.race([
          this.ctx.resume(),
          new Promise((r) => setTimeout(r, 300)),
        ]);
      }
      if (this._ready()) {
        this.master.gain.setTargetAtTime(this._vol, this.ctx.currentTime, 0.02);
        if (this._ambOn && !this._amb) this._ambStart();
      }
      return this._ready();
    } catch (e) {
      this._fail(e);
      return false;
    }
  }

  setMasterVolume(v) {
    this._vol = clamp(num(v, this._vol), 0, 1);
    if (this.ok) this.master.gain.setTargetAtTime(this._vol, this.ctx.currentTime, 0.02);
  }

  setListener(pos, forward, up) {
    if (pos && typeof pos === 'object') {
      this._lx = num(pos.x, this._lx);
      this._ly = num(pos.y, this._ly);
      this._lz = num(pos.z, this._lz);
    }
    if (!this.ok) return;
    try {
      const l = this.ctx.listener;
      if (l.positionX) {
        l.positionX.value = this._lx;
        l.positionY.value = this._ly;
        l.positionZ.value = this._lz;
      } else if (l.setPosition) l.setPosition(this._lx, this._ly, this._lz);

      let fx = forward ? num(forward.x, 0) : 0;
      let fy = forward ? num(forward.y, 0) : 0;
      let fz = forward ? num(forward.z, -1) : -1;
      if (fx * fx + fy * fy + fz * fz < 1e-6) {
        fx = 0;
        fy = 0;
        fz = -1;
      }
      let ux = up ? num(up.x, 0) : 0;
      let uy = up ? num(up.y, 1) : 1;
      let uz = up ? num(up.z, 0) : 0;
      if (ux * ux + uy * uy + uz * uz < 1e-6) {
        ux = 0;
        uy = 1;
        uz = 0;
      }
      // forward 与 up 共线会让 HRTF 解算出 NaN：换一个垂直方向
      const cx = fy * uz - fz * uy;
      const cy = fz * ux - fx * uz;
      const cz = fx * uy - fy * ux;
      if (cx * cx + cy * cy + cz * cz < 1e-6) {
        if (Math.abs(fy) > 0.9) {
          ux = 0;
          uy = 0;
          uz = 1;
        } else {
          ux = 0;
          uy = 1;
          uz = 0;
        }
      }
      if (l.forwardX) {
        l.forwardX.value = fx;
        l.forwardY.value = fy;
        l.forwardZ.value = fz;
        l.upX.value = ux;
        l.upY.value = uy;
        l.upZ.value = uz;
      } else if (l.setOrientation) l.setOrientation(fx, fy, fz, ux, uy, uz);
    } catch (e) {
      this._fail(e);
    }
  }

  /** 每帧调用：回收已结束的 3D 通道（极轻）。 */
  update(dt) {
    if (!this.ok || !this._pool) return;
    const now = this.ctx.currentTime;
    const pool = this._pool;
    for (let i = 0; i < pool.length; i++) {
      const v = pool[i];
      if (v.busy && now >= v.endTime) this._release(v, now);
    }
  }

  /** 一次性音效总入口。未知名字静默 no-op。 */
  play(name, opts) {
    const def = Object.prototype.hasOwnProperty.call(SFX, name) ? SFX[name] : null;
    if (!def) return false;
    return this._fire(name, def, opts || {});
  }

  shot(weaponId, o) {
    this.play('shot', Object.assign({}, o, { weaponId }));
  }
  dryFire(o) {
    this.play('dryFire', o);
  }
  reload(weaponId, stage, o) {
    this.play('reload', Object.assign({}, o, { weaponId, stage }));
  }
  shellCasing(o) {
    this.play('shellCasing', o);
  }
  footstep(surface, o) {
    this.play('footstep', Object.assign({}, o, { surface }));
  }
  land(o) {
    this.play('land', o);
  }
  jump(o) {
    this.play('jump', o);
  }
  hit(headshot, o) {
    this.play('hit', Object.assign({}, o, { headshot: !!headshot }));
  }
  hitMarker(headshot) {
    this.play('hitMarker', { headshot: !!headshot });
  }
  killConfirm() {
    this.play('killConfirm');
  }
  hurt(o) {
    this.play('hurt', o);
  }
  death(o) {
    this.play('death', o);
  }
  bulletImpact(surface, o) {
    this.play('bulletImpact', Object.assign({}, o, { surface }));
  }
  bulletWhiz(o) {
    this.play('bulletWhiz', o);
  }
  knifeSwing(o) {
    this.play('knifeSwing', o);
  }
  knifeHit(o) {
    this.play('knifeHit', o);
  }
  grenadeBounce(o) {
    this.play('grenadeBounce', o);
  }
  grenadePin(o) {
    this.play('grenadePin', o);
  }
  grenadeThrow(o) {
    this.play('grenadeThrow', o);
  }
  explosion(o) {
    this.play('explosion', o);
  }
  bombBeep(o) {
    this.play('bombBeep', o);
  }
  bombPlant(o) {
    this.play('bombPlant', o);
  }
  bombDefuseStart(o) {
    this.play('bombDefuseStart', o);
  }
  bombDefused(o) {
    this.play('bombDefused', o);
  }
  bombExplode(o) {
    this.play('bombExplode', o);
  }
  uiClick() {
    this.play('uiClick');
  }
  uiHover() {
    this.play('uiHover');
  }
  buy() {
    this.play('buy');
  }
  buyFail() {
    this.play('buyFail');
  }
  pickup() {
    this.play('pickup');
  }
  roundStart() {
    this.play('roundStart');
  }
  roundWin() {
    this.play('roundWin');
  }
  roundLose() {
    this.play('roundLose');
  }
  matchWin() {
    this.play('matchWin');
  }
  matchLose() {
    this.play('matchLose');
  }
  countdownTick() {
    this.play('countdownTick');
  }
  radio(kind) {
    this.play('radio', { kind });
  }

  /** 沙漠风声底噪（循环）。 */
  ambience(on) {
    this._ambOn = !!on;
    if (!this._ready()) return;
    if (this._ambOn) {
      if (!this._amb) this._ambStart();
    } else this._ambStop();
  }

  /** 调试用：当前节点 / 通道占用与丢弃统计。 */
  debugStats() {
    const pool = this._pool;
    let busy = 0;
    if (pool) for (let i = 0; i < pool.length; i++) if (pool[i].busy) busy++;
    const poolNodes = pool ? pool.length * 3 : 0;
    const ambNodes = this._amb ? this._amb.nodes.length : 0;
    const transient = Math.max(0, this._liveNodes);
    return {
      state: this.ctx ? this.ctx.state : 'none',
      ok: this.ok,
      offline: this.offline,
      activeNodes: transient + poolNodes + ambNodes,
      transientNodes: transient,
      poolNodes,
      ambienceNodes: ambNodes,
      activeVoices: busy,
      poolVoices: pool ? pool.length : 0,
      active2d: this._live2d,
      played: this._stat.played,
      dropped: this._stat.dropped,
      rateLimited: this._stat.rateLimited,
      culled: this._stat.culled,
      errors: this._stat.errors,
      lastError: this._lastError ? String(this._lastError) : null,
    };
  }
}

// 兜底：所有公开方法吞掉异常（AudioSys 的契约是「任何情况下不抛」）。
for (const k of Object.getOwnPropertyNames(AudioSys.prototype)) {
  if (k === 'constructor') continue;
  const f = AudioSys.prototype[k];
  if (typeof f !== 'function') continue;
  AudioSys.prototype[k] = function (...args) {
    try {
      const r = f.apply(this, args);
      if (r && typeof r.then === 'function') {
        return r.catch((e) => {
          this._fail(e);
          return undefined;
        });
      }
      return r;
    } catch (e) {
      this._fail(e);
      return undefined;
    }
  };
}

export default AudioSys;
