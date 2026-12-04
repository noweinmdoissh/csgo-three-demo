// 程序化贴图：全部用 Canvas 2D 逐像素生成，并从高度图推导法线/粗糙度。
// 目标：沙石质感、有磨损和接缝，不追求写实照片，但要有明暗层次。
import * as THREE from '#three';
import { fbm, vnoise, hash2, makeRng, clamp01, lerp, smoothstep } from '../core/util.js';

const cache = new Map();

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mixRgb(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * 生成一套 PBR 贴图（albedo / normal / roughness）。
 * @param {number} size 贴图边长（像素）
 * @param {(u:number,v:number,ctx:object)=>{h:number, r:number,g:number,b:number, rough:number}} shade
 *        shade(u,v) 返回该点的高度 h(0..1)、反照率 rgb(0..255)、粗糙度(0..1)
 * @param {{normalStrength?:number, repeat?:[number,number]}} opts
 */
export function bakeMaterial(name, size, shade, opts = {}) {
  if (cache.has(name)) return cache.get(name);
  const N = size;
  const heights = new Float32Array(N * N);
  const col = new Uint8ClampedArray(N * N * 4);
  const rough = new Uint8ClampedArray(N * N * 4);
  const ctx = { N };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const s = shade(x / N, y / N, ctx);
      const i = y * N + x;
      heights[i] = s.h;
      col[i * 4] = s.r; col[i * 4 + 1] = s.g; col[i * 4 + 2] = s.b; col[i * 4 + 3] = 255;
      const r = Math.round(clamp01(s.rough) * 255);
      rough[i * 4] = r; rough[i * 4 + 1] = r; rough[i * 4 + 2] = r; rough[i * 4 + 3] = 255;
    }
  }
  const out = {
    map: toTexture(col, N, true),
    roughnessMap: toTexture(rough, N, false),
    normalMap: toTexture(normalFromHeight(heights, N, opts.normalStrength ?? 2.5), N, false),
    height: heights,
    size: N,
  };
  cache.set(name, out);
  return out;
}

function toTexture(data, N, srgb) {
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** 高度 → 切线空间法线（环绕采样，保证平铺无缝）。 */
function normalFromHeight(h, N, strength) {
  const out = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) {
    const yu = ((y + N - 1) % N) * N, yd = ((y + 1) % N) * N, yc = y * N;
    for (let x = 0; x < N; x++) {
      const xl = (x + N - 1) % N, xr = (x + 1) % N;
      const dx = (h[yc + xr] - h[yc + xl]) * strength;
      const dy = (h[yd + x] - h[yu + x]) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const i = (yc + x) * 4;
      out[i] = (-dx * inv * 0.5 + 0.5) * 255;
      out[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      out[i + 2] = (inv * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return out;
}

// ───────────────────────────── 表面配方 ─────────────────────────────
// 每个配方都返回 (u,v) → {h, r,g,b, rough}。所有噪声都用周期参数保证无缝。

/** 夯土沙地：细颗粒 + 风蚀波纹 + 零星石子。 */
export function shadeSand(seed = 1) {
  const base = hexToRgb('#c9a66f'), dark = hexToRgb('#a07f4c'), light = hexToRgb('#e0c391');
  return (u, v) => {
    const big = fbm(u * 4, v * 4, 4, seed, 4);
    const mid = fbm(u * 16, v * 16, 3, seed + 5, 16);
    const fine = fbm(u * 64, v * 64, 2, seed + 9, 64);
    // 风蚀波纹：沿 v 方向的弯曲条纹
    const warp = fbm(u * 3, v * 3, 2, seed + 20, 3) * 1.6;
    const ripple = Math.sin((v * 14 + warp * 3 + u * 2) * Math.PI * 2) * 0.5 + 0.5;
    const grain = hash2(Math.floor(u * 256), Math.floor(v * 256), seed) ;
    let h = big * 0.45 + mid * 0.3 + ripple * 0.12 + fine * 0.1 + grain * 0.03;
    // 石子
    const peb = vnoise(u * 40, v * 40, seed + 31, 40);
    const isPeb = peb > 0.82 ? smoothstep(0.82, 0.9, peb) : 0;
    h += isPeb * 0.18;
    const t = clamp01(big * 0.9 + mid * 0.4 - 0.15);
    let c = mixRgb(dark, base, t);
    c = mixRgb(c, light, clamp01(ripple * 0.35 + fine * 0.4 - 0.15));
    c = mixRgb(c, [150, 138, 122], isPeb * 0.7);
    const k = 0.92 + grain * 0.16;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.92 - isPeb * 0.25 - fine * 0.06 };
  };
}

/** 抹灰泥墙：底色 + 斑驳 + 细裂纹 + 底部返潮。 */
export function shadePlaster(seed = 2, tone = '#d9c6a0') {
  const base = hexToRgb(tone), stain = hexToRgb('#9c8560'), pale = hexToRgb('#efe2c4');
  return (u, v) => {
    const big = fbm(u * 3, v * 3, 4, seed, 3);
    const mid = fbm(u * 12, v * 12, 3, seed + 3, 12);
    const fine = fbm(u * 48, v * 48, 2, seed + 7, 48);
    // 裂纹：噪声等值线 —— 只在局部出现，且又细又淡
    const mask = smoothstep(0.55, 0.7, fbm(u * 2, v * 2, 2, seed + 17, 2));
    const cr = Math.abs(fbm(u * 6, v * 6, 3, seed + 11, 6) - 0.5);
    const crack = (1 - smoothstep(0.0, 0.004, cr)) * mask;
    // 抹灰刀痕：方向性条纹
    const trowel = fbm(u * 4, v * 40, 2, seed + 23, 0);
    const h = big * 0.3 + mid * 0.35 + fine * 0.25 + trowel * 0.1 - crack * 0.2;
    let c = mixRgb(stain, base, clamp01(big * 0.7 + mid * 0.6 - 0.1));
    c = mixRgb(c, pale, clamp01(fine * 0.6 - 0.1));
    c = mixRgb(c, [96, 82, 62], crack * 0.45);
    const k = 0.94 + fine * 0.12;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.88 + fine * 0.08 - big * 0.05 };
  };
}

/** 石块砌墙：错缝石块，缝隙下凹，每块石料色差。 */
export function shadeStoneWall(seed = 3, opts = {}) {
  const rows = opts.rows ?? 4, cols = opts.cols ?? 2;
  const rng = makeRng(seed * 977 + 13);
  const tint = Array.from({ length: rows * cols * 2 }, () => rng.range(-0.12, 0.12));
  const base = hexToRgb(opts.tone ?? '#b79f7c'), dark = hexToRgb('#7f6a4c'), mortar = hexToRgb('#8d7b60');
  return (u, v) => {
    const ry = v * rows, row = Math.floor(ry), fy = ry - row;
    const off = (row % 2) * 0.5 + hash2(row, 7, seed) * 0.2;
    const cx = u * cols + off, colI = Math.floor(cx), fx = cx - colI;
    const id = ((row * cols + ((colI % cols) + cols) % cols) * 2) % tint.length;
    // 到缝隙的距离
    const ex = Math.min(fx, 1 - fx) * (1 / cols) * rows;
    const ey = Math.min(fy, 1 - fy);
    const edge = Math.min(ex, ey);
    const gap = 1 - smoothstep(0.03, 0.075, edge);
    const round = smoothstep(0.0, 0.22, edge);
    const n1 = fbm(u * 24, v * 24, 3, seed + 2, 24);
    const n2 = fbm(u * 96, v * 96, 2, seed + 4, 96);
    const chip = vnoise(u * 10, v * 10, seed + 6, 10);
    const h = round * 0.6 + n1 * 0.22 + n2 * 0.12 - gap * 0.55 - (chip > 0.86 ? 0.12 : 0);
    let c = mixRgb(base, dark, clamp01(0.5 - tint[id] * 3 + n1 * 0.5 - 0.25));
    c = mixRgb(c, [226, 208, 176], clamp01(n2 * 0.5 - 0.1));
    c = mixRgb(c, mortar, gap * 0.9);
    const k = 0.9 + n2 * 0.2;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.86 + gap * 0.1 - round * 0.05 };
  };
}

/** 木板：纵向木纹 + 节疤 + 板缝。 */
export function shadeWood(seed = 4, opts = {}) {
  const planks = opts.planks ?? 4;
  const base = hexToRgb(opts.tone ?? '#8f6a42'), dark = hexToRgb('#5a3d22'), light = hexToRgb('#b8905e');
  return (u, v) => {
    const px = u * planks, pi = Math.floor(px), fx = px - pi;
    const pid = pi % planks;
    const shift = hash2(pid, 3, seed) * 5;
    // 木纹：沿 v 方向拉伸的噪声
    const g1 = fbm(u * 48 + shift, v * 3 + shift, 3, seed + pid, 0);
    const ring = Math.sin((g1 * 6 + u * 90 + shift) * Math.PI) * 0.5 + 0.5;
    const knotN = vnoise(u * planks * 1.2 + shift, v * 2.2, seed + 40, 0);
    const knot = smoothstep(0.78, 0.95, knotN);
    const fine = fbm(u * 128, v * 8, 2, seed + 9, 0);
    const gap = 1 - smoothstep(0.0, 0.035, Math.min(fx, 1 - fx));
    const h = ring * 0.3 + fine * 0.2 + knot * 0.15 - gap * 0.7 + 0.4;
    const tone = hash2(pid, 11, seed);
    let c = mixRgb(dark, base, clamp01(0.25 + ring * 0.45 + tone * 0.4));
    c = mixRgb(c, light, clamp01(fine * 0.5 - 0.1));
    c = mixRgb(c, [52, 34, 18], clamp01(knot * 0.8 + gap * 0.9));
    const k = 0.9 + fine * 0.2;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.74 + fine * 0.12 - ring * 0.05 };
  };
}

/** 旧金属：锈蚀斑 + 划痕 + 凹坑。 */
export function shadeMetal(seed = 5, opts = {}) {
  const base = hexToRgb(opts.tone ?? '#6d7478'), rust = hexToRgb('#7a4a2c'), dark = hexToRgb('#3d4246');
  return (u, v) => {
    const big = fbm(u * 4, v * 4, 4, seed, 4);
    const mid = fbm(u * 20, v * 20, 3, seed + 3, 20);
    const fine = fbm(u * 96, v * 96, 2, seed + 6, 96);
    const rustMask = smoothstep(0.52, 0.72, big * 0.6 + mid * 0.6);
    // 划痕：细长的方向性噪声
    const sc = fbm(u * 6, v * 160, 2, seed + 8, 0);
    const scratch = smoothstep(0.72, 0.78, sc) * 0.5;
    const pit = vnoise(u * 70, v * 70, seed + 12, 70) > 0.88 ? 1 : 0;
    const h = 0.5 + mid * 0.2 + fine * 0.1 - pit * 0.25 - scratch * 0.12 + rustMask * 0.12;
    let c = mixRgb(dark, base, clamp01(0.3 + mid * 0.6));
    c = mixRgb(c, rust, rustMask * 0.85);
    c = mixRgb(c, [190, 195, 200], scratch * 0.5);
    const k = 0.9 + fine * 0.2;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.42 + rustMask * 0.45 + fine * 0.1 - scratch * 0.15 };
  };
}

/** 瓦楞铁皮：竖向波纹 + 锈 + 横向接缝。 */
export function shadeCorrugated(seed = 6, tone = '#7f8a8c') {
  const base = hexToRgb(tone), rust = hexToRgb('#8a5230'), dark = hexToRgb('#4b5356');
  return (u, v) => {
    const wave = Math.sin(u * Math.PI * 2 * 16) * 0.5 + 0.5;
    const seam = 1 - smoothstep(0.0, 0.02, Math.min((v * 2) % 1, 1 - ((v * 2) % 1)));
    const big = fbm(u * 3, v * 3, 3, seed, 3);
    const mid = fbm(u * 18, v * 18, 3, seed + 2, 18);
    const streak = fbm(u * 40, v * 3, 2, seed + 5, 0); // 竖向水渍
    const rustMask = smoothstep(0.5, 0.75, big * 0.5 + streak * 0.6 + mid * 0.2);
    const h = wave * 0.7 + mid * 0.1 - seam * 0.3 + rustMask * 0.05;
    let c = mixRgb(dark, base, clamp01(0.25 + wave * 0.55 + mid * 0.3));
    c = mixRgb(c, rust, rustMask * 0.8);
    c = mixRgb(c, [40, 36, 32], seam * 0.7);
    const k = 0.9 + mid * 0.2;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.5 + rustMask * 0.4 + mid * 0.1 };
  };
}

/** 水泥地：颗粒 + 污渍 + 伸缩缝。 */
export function shadeConcrete(seed = 7, tone = '#9a958c') {
  const base = hexToRgb(tone), dark = hexToRgb('#6b675f'), pale = hexToRgb('#b9b4aa');
  return (u, v) => {
    const big = fbm(u * 3, v * 3, 4, seed, 3);
    const mid = fbm(u * 14, v * 14, 3, seed + 2, 14);
    const fine = fbm(u * 80, v * 80, 2, seed + 5, 80);
    const gx = Math.abs(((u * 2) % 1) - 0.5), gy = Math.abs(((v * 2) % 1) - 0.5);
    const joint = 1 - smoothstep(0.488, 0.498, Math.max(gx, gy));
    const pore = vnoise(u * 60, v * 60, seed + 9, 60) > 0.9 ? 1 : 0;
    const h = 0.55 + mid * 0.2 + fine * 0.15 - joint * 0.5 - pore * 0.2;
    let c = mixRgb(dark, base, clamp01(0.2 + big * 0.6 + mid * 0.4));
    c = mixRgb(c, pale, clamp01(fine * 0.5 - 0.1));
    c = mixRgb(c, [48, 46, 42], clamp01(joint * 0.8 + pore * 0.4));
    const k = 0.92 + fine * 0.16;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.84 + fine * 0.1 - big * 0.06 };
  };
}

/** 帆布/布料：经纬编织 + 褶皱。 */
export function shadeCanvas(seed = 8, tone = '#6f7a55') {
  const base = hexToRgb(tone), dark = hexToRgb('#4a5238'), light = hexToRgb('#939c79');
  return (u, v) => {
    const wx = Math.sin(u * Math.PI * 2 * 96) * 0.5 + 0.5;
    const wy = Math.sin(v * Math.PI * 2 * 96) * 0.5 + 0.5;
    const weave = wx * 0.5 + wy * 0.5;
    const fold = fbm(u * 3, v * 3, 3, seed, 3);
    const fine = fbm(u * 48, v * 48, 2, seed + 4, 48);
    const h = weave * 0.25 + fold * 0.5 + fine * 0.2;
    let c = mixRgb(dark, base, clamp01(0.3 + fold * 0.6 + weave * 0.2));
    c = mixRgb(c, light, clamp01(fine * 0.4 - 0.1));
    const k = 0.92 + weave * 0.12;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.9 - weave * 0.05 };
  };
}

/** 砖墙：红砖错缝 + 灰缝 + 剥落。 */
export function shadeBrick(seed = 9) {
  const rows = 8, cols = 4;
  const rng = makeRng(seed * 31 + 7);
  const tint = Array.from({ length: rows * cols }, () => rng.range(0, 1));
  const brick = hexToRgb('#a8623f'), dark = hexToRgb('#7b4429'), mortar = hexToRgb('#b3a48c'), pale = hexToRgb('#c98a62');
  return (u, v) => {
    const ry = v * rows, row = Math.floor(ry), fy = ry - row;
    const cx = u * cols + (row % 2) * 0.5, ci = Math.floor(cx), fx = cx - ci;
    const id = (row * cols + (((ci % cols) + cols) % cols)) % tint.length;
    const ex = Math.min(fx, 1 - fx) * (rows / cols), ey = Math.min(fy, 1 - fy);
    const edge = Math.min(ex, ey);
    const gap = 1 - smoothstep(0.05, 0.12, edge);
    const n1 = fbm(u * 32, v * 32, 3, seed + 2, 32);
    const n2 = fbm(u * 128, v * 128, 2, seed + 4, 128);
    const chip = smoothstep(0.7, 0.8, vnoise(u * 14, v * 14, seed + 6, 14));
    const h = (1 - gap) * 0.6 + n1 * 0.2 + n2 * 0.12 - chip * 0.3;
    let c = mixRgb(dark, brick, clamp01(0.3 + tint[id] * 0.6));
    c = mixRgb(c, pale, clamp01(n1 * 0.6 - 0.15));
    c = mixRgb(c, mortar, clamp01(gap * 0.95 + chip * 0.6));
    const k = 0.9 + n2 * 0.2;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.85 + gap * 0.1 };
  };
}

// ───────────────────────────── 材质工厂 ─────────────────────────────

/**
 * 标准材质。tex 的 repeat 由调用方按面尺寸设置（材质会被 clone 以获得独立 repeat）。
 * @param {string} name 贴图缓存键
 * @param {number} size 贴图分辨率
 * @param {Function} shader 上面某个 shade* 函数
 * @param {{repeat?:[number,number], normalScale?:number, metalness?:number, color?:number, envMapIntensity?:number}} opts
 */
export function makeMaterial(name, size, shader, opts = {}) {
  const t = bakeMaterial(name, size, shader, { normalStrength: opts.normalStrength });
  const [rx, ry] = opts.repeat || [1, 1];
  const map = t.map.clone(), nm = t.normalMap.clone(), rm = t.roughnessMap.clone();
  for (const x of [map, nm, rm]) { x.repeat.set(rx, ry); x.needsUpdate = true; }
  const ns = opts.normalScale ?? 1;
  return new THREE.MeshStandardMaterial({
    map, normalMap: nm, roughnessMap: rm,
    normalScale: new THREE.Vector2(ns, ns),
    roughness: 1, metalness: opts.metalness ?? 0,
    color: opts.color ?? 0xffffff,
    envMapIntensity: opts.envMapIntensity ?? 0.6,
  });
}

/** 弹孔贴图（带透明通道）：中心深坑 + 放射裂纹 + 崩边。 */
export function makeDecalTexture(kind = 'bullet') {
  const key = `decal:${kind}`;
  if (cache.has(key)) return cache.get(key);
  const N = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d');
  const rng = makeRng(kind === 'bullet' ? 77 : 91);
  const cx = N / 2, cy = N / 2;
  // 外圈崩落（浅色碎屑）
  for (let i = 0; i < 26; i++) {
    const a = rng() * Math.PI * 2, r = rng.range(8, 30);
    const rad = rng.range(3, 9) * (1 - r / 40);
    const grd = g.createRadialGradient(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0, cx + Math.cos(a) * r, cy + Math.sin(a) * r, rad);
    grd.addColorStop(0, 'rgba(60,52,42,0.55)');
    grd.addColorStop(1, 'rgba(60,52,42,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, N, N);
  }
  // 裂纹
  g.strokeStyle = 'rgba(25,20,16,0.8)';
  for (let i = 0; i < 7; i++) {
    let a = rng() * Math.PI * 2, x = cx, y = cy, len = rng.range(16, 44);
    g.lineWidth = rng.range(0.8, 1.8);
    g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 6; s++) {
      a += rng.range(-0.5, 0.5);
      x += Math.cos(a) * len / 6; y += Math.sin(a) * len / 6;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // 深坑
  const core = g.createRadialGradient(cx, cy, 0, cx, cy, 13);
  core.addColorStop(0, 'rgba(6,5,4,1)');
  core.addColorStop(0.55, 'rgba(18,14,11,0.95)');
  core.addColorStop(1, 'rgba(30,24,18,0)');
  g.fillStyle = core;
  g.beginPath(); g.arc(cx, cy, 14, 0, Math.PI * 2); g.fill();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cache.set(key, tex);
  return tex;
}

/** 血迹贴图：若干不规则血滴。 */
export function makeBloodTexture(seed = 5) {
  const key = `blood:${seed}`;
  if (cache.has(key)) return cache.get(key);
  const N = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d');
  const rng = makeRng(seed * 13 + 1);
  for (let i = 0; i < 14; i++) {
    const a = rng() * Math.PI * 2, r = rng() * rng() * 40;
    const x = N / 2 + Math.cos(a) * r, y = N / 2 + Math.sin(a) * r;
    const rad = rng.range(3, 16) * (1 - r / 60);
    const grd = g.createRadialGradient(x, y, 0, x, y, rad);
    grd.addColorStop(0, 'rgba(110,6,6,0.95)');
    grd.addColorStop(0.7, 'rgba(85,4,4,0.85)');
    grd.addColorStop(1, 'rgba(70,0,0,0)');
    g.fillStyle = grd;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

/** 圆形软粒子（烟尘/火花/枪口焰通用）。 */
export function makeSoftParticle(kind = 'smoke') {
  const key = `particle:${kind}`;
  if (cache.has(key)) return cache.get(key);
  const N = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d');
  const rng = makeRng(kind === 'smoke' ? 3 : kind === 'spark' ? 5 : 9);
  if (kind === 'smoke') {
    // 团状烟雾：多个柔和圆叠在一起
    for (let i = 0; i < 18; i++) {
      const a = rng() * Math.PI * 2, r = rng() * 16;
      const x = N / 2 + Math.cos(a) * r, y = N / 2 + Math.sin(a) * r, rad = rng.range(8, 20);
      const grd = g.createRadialGradient(x, y, 0, x, y, rad);
      grd.addColorStop(0, 'rgba(255,255,255,0.22)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, N, N);
    }
  } else {
    const grd = g.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(255,255,255,0.7)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, N, N);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

/** 枪口焰贴图：星芒状火焰。 */
export function makeMuzzleTexture() {
  const key = 'muzzle';
  if (cache.has(key)) return cache.get(key);
  const N = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d');
  const rng = makeRng(42);
  g.translate(N / 2, N / 2);
  // 放射状火舌
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const len = rng.range(30, 60), w = rng.range(5, 11);
    g.save(); g.rotate(a);
    const grd = g.createLinearGradient(0, 0, len, 0);
    grd.addColorStop(0, 'rgba(255,250,225,1)');
    grd.addColorStop(0.35, 'rgba(255,190,90,0.85)');
    grd.addColorStop(1, 'rgba(255,90,20,0)');
    g.fillStyle = grd;
    g.beginPath(); g.moveTo(0, -w); g.quadraticCurveTo(len * 0.6, -w * 0.4, len, 0); g.quadraticCurveTo(len * 0.6, w * 0.4, 0, w); g.closePath(); g.fill();
    g.restore();
  }
  const core = g.createRadialGradient(0, 0, 0, 0, 0, 22);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.6, 'rgba(255,225,150,0.8)');
  core.addColorStop(1, 'rgba(255,160,60,0)');
  g.fillStyle = core;
  g.beginPath(); g.arc(0, 0, 22, 0, Math.PI * 2); g.fill();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

export { hexToRgb, mixRgb };
