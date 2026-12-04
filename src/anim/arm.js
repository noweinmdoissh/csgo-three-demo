// 第一人称手臂骨架：肩 → 上臂 → 前臂 → 手（掌 + 5 根手指）。
// 手臂由胶囊几何拼成，袖子有褶皱法线贴图、手指有指节分段；
// 姿势完全由 ViewModel 的 IK 目标驱动（手腕位置 + 朝向 + 握持手势）。
//
// 手部局部坐标系（右手约定）：
//   +Y 指向指尖方向
//   +Z 掌心朝外（握拳时手指朝 +Z 弯）
//   +X 拇指侧（食指也在这一侧），-X 小指侧
// 左手通过 scale.x = -1 镜像得到（three.js 会自动翻转三角形绕序）。
import * as THREE from '#three';
import { fbm, hash2, clamp01, smoothstep } from '../core/util.js';
import { hexToRgb, mixRgb } from '../gfx/textures.js';

const SKIN = { base: '#c49a78', dark: '#8f6748', light: '#dcb898' };

/** 手臂骨长（米）。比真人略长：视图模型的肩是虚拟的，手要够得到护木。 */
export const ARM = { upper: 0.4, fore: 0.38, palm: 0.05, palmThick: 0.03 };

/** 袖子布料：斜纹 + 褶皱。 */
function shadeSleeve(seed, tone) {
  const base = hexToRgb(tone);
  return (u, v) => {
    const big = fbm(u * 3, v * 3, 3, seed, 3);
    const fold = fbm(u * 9, v * 2.5, 3, seed + 5, 0);
    const twill = Math.sin((u * 90 + v * 90) * Math.PI * 2) * 0.5 + 0.5;
    const fine = fbm(u * 80, v * 80, 2, seed + 9, 80);
    const h = 0.4 + fold * 0.45 + twill * 0.08 + fine * 0.1;
    let c = mixRgb([base[0] * 0.62, base[1] * 0.62, base[2] * 0.62], base, clamp01(0.25 + fold * 0.7 + big * 0.3));
    c = mixRgb(c, [base[0] * 1.25, base[1] * 1.25, base[2] * 1.25], clamp01(fine * 0.4 - 0.1));
    const k = 0.94 + twill * 0.08;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.86 - fold * 0.08 };
  };
}
/** 皮肤：细毛孔 + 轻微色斑。 */
function shadeSkin(seed) {
  const base = hexToRgb(SKIN.base);
  return (u, v) => {
    const big = fbm(u * 4, v * 4, 3, seed, 4);
    const fine = fbm(u * 120, v * 120, 2, seed + 3, 120);
    const pore = hash2(Math.floor(u * 256), Math.floor(v * 256), seed);
    const vein = smoothstep(0.62, 0.72, fbm(u * 6, v * 6, 3, seed + 8, 6)) * 0.25;
    let c = mixRgb(hexToRgb(SKIN.dark), base, clamp01(0.35 + big * 0.5 + fine * 0.25));
    c = mixRgb(c, hexToRgb(SKIN.light), clamp01(fine * 0.4 - 0.05));
    c = mixRgb(c, [150, 110, 120], vein * 0.3);
    const k = 0.96 + pore * 0.08;
    return { h: 0.5 + fine * 0.2 + pore * 0.1, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.62 + fine * 0.12 };
  };
}
/** 手套：皮革颗粒 + 磨损。 */
function shadeGlove(seed) {
  const base = hexToRgb('#6b6e70');
  return (u, v) => {
    const fine = fbm(u * 90, v * 90, 2, seed, 90);
    const big = fbm(u * 5, v * 5, 3, seed + 4, 5);
    const wear = smoothstep(0.6, 0.85, big);
    let c = mixRgb([base[0] * 0.6, base[1] * 0.6, base[2] * 0.6], base, clamp01(0.3 + fine * 0.5 + big * 0.4));
    c = mixRgb(c, [130, 122, 108], wear * 0.4);
    return { h: 0.5 + fine * 0.3, r: c[0], g: c[1], b: c[2], rough: 0.7 - wear * 0.15 + fine * 0.1 };
  };
}

function tex(size, shade, normalStrength = 1.2) {
  const N = size;
  const h = new Float32Array(N * N), col = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const s = shade(x / N, y / N), i = y * N + x;
    h[i] = s.h; col[i * 4] = s.r; col[i * 4 + 1] = s.g; col[i * 4 + 2] = s.b; col[i * 4 + 3] = 255;
  }
  const nrm = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const xm = (x + N - 1) % N, xp = (x + 1) % N, ym = (y + N - 1) % N, yp = (y + 1) % N;
    const dx = (h[y * N + xp] - h[y * N + xm]) * normalStrength, dy = (h[yp * N + x] - h[ym * N + x]) * normalStrength;
    const inv = 1 / Math.hypot(dx, dy, 1), i = (y * N + x) * 4;
    nrm[i] = (-dx * inv * 0.5 + 0.5) * 255; nrm[i + 1] = (-dy * inv * 0.5 + 0.5) * 255; nrm[i + 2] = (inv * 0.5 + 0.5) * 255; nrm[i + 3] = 255;
  }
  const mk = (data, srgb) => {
    const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 4; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  };
  return { map: mk(col, true), normalMap: mk(nrm, false) };
}

let _shared = null;
function shared() {
  if (_shared) return _shared;
  const sleeve = tex(256, shadeSleeve(41, '#6a5f4a'), 2.2);
  const skin = tex(128, shadeSkin(43), 0.6);
  const glove = tex(128, shadeGlove(45), 1.6);
  const M = (t, extra = {}) => new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughness: 0.8, metalness: 0, envMapIntensity: 0.7, ...extra });
  _shared = {
    sleeve: M(sleeve, { roughness: 0.86 }),
    cuff: M(sleeve, { roughness: 0.9, color: 0xb0a892 }),
    skin: M(skin, { roughness: 0.6 }),
    glove: M(glove, { roughness: 0.72 }),
    pad: new THREE.MeshStandardMaterial({ color: 0x1b1e20, roughness: 0.55, metalness: 0.1 }),
    plate: new THREE.MeshStandardMaterial({ color: 0x2b2e2c, roughness: 0.62, metalness: 0.05 }),
    strap: new THREE.MeshStandardMaterial({ color: 0x3a3f33, roughness: 0.85 }),
  };
  return _shared;
}

/** 沿 +Y 的锥形胶囊（底部半径 r0，顶部 r1），原点在底部。 */
function limb(r0, r1, len, seg = 14) {
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 4, true);
  g.translate(0, len / 2, 0);
  const a = new THREE.SphereGeometry(r0, seg, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  const b = new THREE.SphereGeometry(r1, seg, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  b.translate(0, len, 0);
  return [g, a, b];
}
function merge(geos) {
  let n = 0;
  const gs = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of gs) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of gs) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}
function scaled(g, sx, sy, sz) { g.scale(sx, sy, sz); return g; }

// 手指（右手约定：+X 为拇指/食指侧）。splay: 向拇指侧张开的角度（弧度）。
const FINGERS = [
  { n: 'index', x: 0.026, y: 0.094, len: 0.074, r: 0.0088, splay: 0.1 },
  { n: 'middle', x: 0.006, y: 0.098, len: 0.082, r: 0.0092, splay: 0.02 },
  { n: 'ring', x: -0.014, y: 0.094, len: 0.076, r: 0.0086, splay: -0.06 },
  { n: 'pinky', x: -0.032, y: 0.084, len: 0.06, r: 0.0076, splay: -0.15 },
];

export class Arm {
  /** @param {{side: 'L'|'R', bare?: boolean}} o */
  constructor(o) {
    const S = shared();
    this.side = o.side;
    const root = (this.root = new THREE.Group());
    root.name = 'arm:' + o.side;
    const mk = (geo, mat, name) => {
      const m = new THREE.Mesh(geo, mat);
      m.name = name; m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false;
      return m;
    };
    this.materials = [S.sleeve, S.cuff, S.skin, S.glove, S.pad, S.plate, S.strap];

    this.shoulder = new THREE.Group(); this.shoulder.name = 'shoulder';
    root.add(this.shoulder);
    this.upper = new THREE.Group(); this.upper.name = 'upper';
    this.shoulder.add(this.upper);
    this.upper.add(mk(merge(limb(0.055, 0.046, ARM.upper)), S.sleeve, 'upperMesh'));

    this.elbow = new THREE.Group(); this.elbow.name = 'elbow'; this.elbow.position.set(0, ARM.upper, 0);
    this.upper.add(this.elbow);
    this.fore = new THREE.Group(); this.fore.name = 'fore';
    this.elbow.add(this.fore);
    const fl = ARM.fore - 0.03;
    this.fore.add(mk(merge(limb(0.046, 0.034, fl)), S.sleeve, 'foreMesh'));
    const cuff = mk(merge(limb(0.038, 0.037, 0.035)), S.cuff, 'cuff');
    cuff.position.y = fl - 0.01;
    this.fore.add(cuff);
    const strap = mk(scaled(new THREE.BoxGeometry(0.078, 0.03, 0.074), 1, 1, 0.92), S.strap, 'strap');
    strap.position.y = fl * 0.62;
    this.fore.add(strap);
    // 肘部护具：第一人称里肘常进画面，护具会被透视放大成一个黑球挡手 → 默认隐藏
    const pad = mk(scaled(new THREE.SphereGeometry(0.052, 12, 8), 1, 1.25, 0.9), S.pad, 'elbowPad');
    pad.position.set(0, 0, -0.012);
    pad.visible = false;
    this.elbow.add(pad);

    // 腕
    this.wrist = new THREE.Group(); this.wrist.name = 'wrist'; this.wrist.position.set(0, ARM.fore, 0);
    this.fore.add(this.wrist);
    if (o.side === 'L') this.wrist.scale.x = -1;

    const palm = mk(merge([
      // 掌体：扁椭球（比方块圆润）
      scaled(new THREE.SphereGeometry(0.05, 16, 12), 0.92, 1.12, 0.36).translate(0, 0.052, 0),
      // 掌根
      scaled(new THREE.SphereGeometry(0.032, 12, 10), 1.2, 1.0, 0.6).translate(0, 0.012, 0.002),
      // 拇指根鱼际
      scaled(new THREE.SphereGeometry(0.024, 12, 10), 1.15, 1.45, 0.62).translate(0.03, 0.04, 0.008),
    ]), S.glove, 'palm');
    this.wrist.add(palm);
    const plate = mk(scaled(new THREE.SphereGeometry(0.034, 12, 8), 1.05, 0.72, 0.16), S.plate, 'plate');
    plate.position.set(0, 0.074, -0.0165);
    this.wrist.add(plate);

    this.fingers = {};
    for (const f of FINGERS) {
      const base = new THREE.Group(); base.name = f.n;
      base.position.set(f.x, f.y, 0.004);
      const l1 = f.len * 0.44, l2 = f.len * 0.31, l3 = f.len * 0.25;
      const j1 = new THREE.Group(), j2 = new THREE.Group(), j3 = new THREE.Group();
      j2.position.y = l1; j3.position.y = l2;
      base.add(j1); j1.add(j2); j2.add(j3);
      const mat = o.bare ? S.skin : S.glove;
      const r = f.r;
      j1.add(mk(merge(limb(r * 1.08, r, l1, 8)), mat, f.n + '1'));
      j2.add(mk(merge(limb(r, r * 0.92, l2, 8)), mat, f.n + '2'));
      j3.add(mk(merge(limb(r * 0.92, r * 0.78, l3, 8)), mat, f.n + '3'));
      this.wrist.add(base);
      this.fingers[f.n] = { base, j1, j2, j3, curl: 0, splay: f.splay, splay0: f.splay };
    }
    {
      const t = new THREE.Group(); t.name = 'thumb';
      t.position.set(0.04, 0.032, 0.016);
      t.rotation.set(0.75, 0.0, -0.35);
      const j1 = new THREE.Group(), j2 = new THREE.Group();
      j2.position.y = 0.036;
      t.add(j1); j1.add(j2);
      j1.add(mk(merge(limb(0.0125, 0.011, 0.036, 8)), S.glove, 'thumb1'));
      j2.add(mk(merge(limb(0.011, 0.009, 0.03, 8)), S.glove, 'thumb2'));
      this.wrist.add(t);
      this.fingers.thumb = { base: t, j1, j2, curl: 0, splay: 0, splay0: 0 };
    }
    this._applyPose();
  }

  /** 设置握持手势：curl 0(伸直)..1(握紧)；spread 手指张开量；thumb 拇指弯曲。 */
  setGrip(curl, spread = 0, thumb = 0.5) {
    for (const n in this.fingers) {
      const f = this.fingers[n];
      if (n === 'thumb') { f.curl = thumb; continue; }
      f.curl = curl;
      f.splay = f.splay0 * (1 + spread);
    }
    this._applyPose();
  }
  setFinger(name, curl) {
    const f = this.fingers[name];
    if (f) { f.curl = curl; this._applyPose(); }
  }
  /** 给单根手指一个相对整体的弯曲增量（负 = 更直），用于让短指/食指避开被握物体的边角。 */
  addFinger(name, delta) {
    const f = this.fingers[name];
    if (f && f.base) {
      const c = Math.max(0, f.curl + delta);
      f.j1.rotation.x = c * 1.45;
      f.j2.rotation.x = c * 1.6;
      f.j3.rotation.x = c * 1.1;
    }
  }
  _applyPose() {
    for (const n in this.fingers) {
      const f = this.fingers[n];
      if (n === 'thumb') {
        f.j1.rotation.set(0.1 + f.curl * 0.55, 0, 0);
        f.j2.rotation.set(f.curl * 0.95, 0, 0);
        continue;
      }
      f.base.rotation.z = -f.splay;
      const c = f.curl;
      // c=1 → 1.45+1.6+1.1 = 4.15 rad ≈ 238°，是真正握紧的拳；c≈0.8 → 190°（握住护木）
      f.j1.rotation.x = c * 1.45;
      f.j2.rotation.x = c * 1.6;
      f.j3.rotation.x = c * 1.1;
    }
  }
  dispose() { this.root.traverse((o) => { if (o.isMesh) o.geometry.dispose(); }); }
}

export function armMaterials() { return Object.values(shared()); }
export function setupArmMaterials(R) { for (const m of armMaterials()) R.setupMaterial(m); }
