// 数学 / 随机 / 小工具。全局无状态，不依赖 three。
import * as THREE from '#three';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (v - a) / (b - a);
export const remap = (v, a, b, c, d) => c + (d - c) * clamp01((v - a) / (b - a));
export const smoothstep = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const smooth01 = (t) => t * t * (3 - 2 * t);
export const smoother01 = (t) => t * t * t * (t * (t * 6 - 15) + 10);

/** 帧率无关的指数趋近：rate 越大越快。 */
export const damp = (cur, target, rate, dt) => target + (cur - target) * Math.exp(-rate * dt);

/** 角度差归一到 [-PI, PI]。 */
export function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}
export const dampAngle = (cur, target, rate, dt) => cur + angDiff(cur, target) * (1 - Math.exp(-rate * dt));

/** 确定性伪随机（mulberry32），地图/贴图生成用，保证每次启动长得一样。 */
export function makeRng(seed = 1) {
  let s = seed >>> 0;
  const r = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.range = (a, b) => a + (b - a) * r();
  r.int = (a, b) => Math.floor(a + (b - a + 1) * r());
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.sign = () => (r() < 0.5 ? -1 : 1);
  r.gauss = () => {
    // Box-Muller
    let u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * r());
  };
  return r;
}
export const rand = (a = 0, b = 1) => a + (b - a) * Math.random();
export const randSign = () => (Math.random() < 0.5 ? -1 : 1);
export const randGauss = () => {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * Math.random());
};
export const pick = (arr) => arr[(Math.random() * arr.length) | 0];

/** 2D 值噪声 + fbm（贴图与地形起伏用）。 */
export function hash2(x, y, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function vnoise(x, y, seed = 0, period = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const w = (a, b) => (period ? ((a % period) + period) % period : a);
  const a = hash2(w(xi), w(yi), seed), b = hash2(w(xi + 1), w(yi), seed);
  const c = hash2(w(xi), w(yi + 1), seed), d = hash2(w(xi + 1), w(yi + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** period>0 时噪声在 period 个单位上无缝平铺（单位为格子数）。 */
export function fbm(x, y, oct = 4, seed = 0, period = 0, gain = 0.5, lac = 2) {
  let amp = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x * f, y * f, seed + i * 17, period ? period * f : 0);
    norm += amp;
    amp *= gain;
    f *= lac;
  }
  return sum / norm;
}

/** 可池化的临时向量（禁止在长生命周期对象里持有返回值）。 */
export const V = {
  a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(),
  d: new THREE.Vector3(), e: new THREE.Vector3(), f: new THREE.Vector3(),
};
export const Q = { a: new THREE.Quaternion(), b: new THREE.Quaternion(), c: new THREE.Quaternion() };
export const UP = new THREE.Vector3(0, 1, 0);
export const FWD = new THREE.Vector3(0, 0, -1);
export const RIGHT = new THREE.Vector3(1, 0, 0);

/** 极简事件总线：game 里各系统用它解耦。 */
export class Bus {
  constructor() { this.m = new Map(); }
  on(name, fn) {
    let l = this.m.get(name);
    if (!l) this.m.set(name, (l = []));
    l.push(fn);
    return () => this.off(name, fn);
  }
  off(name, fn) {
    const l = this.m.get(name);
    if (!l) return;
    const i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  }
  emit(name, ...args) {
    const l = this.m.get(name);
    if (!l) return;
    for (let i = 0; i < l.length; i++) l[i](...args);
  }
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.ceil(sec));
  return `${(sec / 60) | 0}:${String(sec % 60).padStart(2, '0')}`;
}
