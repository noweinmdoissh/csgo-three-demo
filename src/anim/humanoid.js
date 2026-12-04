// 第三人称角色：关节层级骨架 + 全程序化动画。
//
// 约定见 docs/CONTRACTS.md 第 3 节：yaw=0 朝 -Z、正值左转；pitch 正值向上。
// 角色局部坐标：-Z 前、+X 右、+Y 上；root.position = Actor.pos（脚底），root.rotation.y = yaw。
//
// 骨骼层级：
//   root → hips → spine → chest → neck → head
//                          ├→ shoulderL → upperArmL → foreArmL → handL
//                          └→ shoulderR → upperArmR → foreArmR → handR（武器挂在这里）
//          ├→ thighL → shinL → footL
//          └→ thighR → shinR → footR
//
// 肢体尺寸取自 game/hitbox.js 的 BODY，腿的落点与步态相位直接复用 computeHitboxes 的公式，
// 所以"看到的"和"打到的"是同一组胶囊。
import { BODY } from '../game/hitbox.js';
import { Spring, Spring3 } from './springs.js';
import { ease, wobble } from './keyframe.js';
import { instantiateWeapon, setupWeaponMaterials } from './weaponModels.js';

const PI = Math.PI, TAU = PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (p, a, b) => clamp01((p - a) / (b - a));
const io = (t) => ease.inOutCubic(clamp01(t));
const io2 = (t) => ease.inOutQuad(clamp01(t));

const TORSO = BODY.neckY - BODY.hipY;          // 髋 → 颈
const UPPER = 0.30, FORE = 0.28;               // 臂长（略长于命中体，肩到腕 ≈ 0.58）
const THIGH = BODY.thigh, SHIN = BODY.shin;    // 0.42 / 0.43
const ANKLE = 0.09;                            // 踝关节离地高度（靴底厚度）
const HIP_J = -0.02;                           // 髋关节相对 hips 原点的高度

// ───────────────────────────── 随机 ─────────────────────────────
function makeRng(seed) {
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
  return r;
}

// ───────────────────────────── 外观配色 ─────────────────────────────
const SKINS = ['#d9a983', '#c48f68', '#a87650', '#8a5a3c', '#6b4630'];
const CT = {
  cloth: ['#4a6282', '#45607f', '#52709a'],
  pants: ['#3a4c66', '#36465e', '#40526c'],
  gear: ['#5d6877', '#55606e', '#68717c'],
  boot: ['#26292d', '#2c2925'],
};
const TT = {
  cloth: ['#b39a6b', '#9c8a5e', '#6f7449', '#8b7a62'],
  pants: ['#4b4636', '#5a5140', '#3f4a3a'],
  gear: ['#6e5a3c', '#5d4c34', '#7a6a48'],
  accent: ['#8f3a2e', '#2f5d50', '#c2a56b', '#39527a'],
  boot: ['#2a2018', '#3a2c1e'],
};

// ───────────────────────────── 程序化贴图 ─────────────────────────────
// 贴图只存"明暗细节"（0.7~1.0 灰度），颜色由材质 color 相乘 —— 一套贴图供所有配色复用。
let _detail = null;
function detailTextures(T) {
  if (_detail && _detail.T === T) return _detail;
  const N = 256;
  const hash = (x, y, k) => {
    let n = (x * 374761393 + y * 668265263 + k * 97) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const bake = (kind) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = N;
    const g = cv.getContext('2d'), img = g.createImageData(N, N), d = img.data;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let v;
        if (kind === 0) {
          // 斜纹布：斜向织纹 + 细颗粒 + 两组柔和褶皱
          const tw = ((x + y) % 6) / 6;
          const w = Math.abs(tw - 0.5) * 2;
          const f1 = Math.sin(x * 0.045 + Math.sin(y * 0.021) * 2.2) * 0.5 + 0.5;
          const f2 = Math.sin(y * 0.071 + Math.sin(x * 0.031) * 1.7) * 0.5 + 0.5;
          v = 0.8 + 0.08 * w + 0.06 * (hash(x, y, 1) - 0.5) + 0.09 * (f1 * 0.6 + f2 * 0.4 - 0.5);
        } else if (kind === 1) {
          // 尼龙装备：粗经纬格 + 颗粒
          const gx = x % 8, gy = y % 8;
          const web = gx < 2 || gy < 2 ? -0.1 : gx === 4 || gy === 4 ? 0.045 : 0;
          v = 0.84 + web + 0.07 * (hash(x, y, 2) - 0.5) + 0.05 * Math.sin(x * 0.031) * Math.sin(y * 0.027);
        } else {
          // 皮肤 / 皮革：细颗粒
          v = 0.9 + 0.07 * (hash(x, y, 3) - 0.5) + 0.05 * (hash(x >> 2, y >> 2, 4) - 0.5);
        }
        const i = (y * N + x) * 4, c = clamp(v, 0, 1) * 255;
        d[i] = d[i + 1] = d[i + 2] = c; d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return cv;
  };
  const tex = (cv, srgb, rep) => {
    const t = new T.CanvasTexture(cv);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.repeat.set(rep, rep);
    t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const c0 = bake(0), c1 = bake(1), c2 = bake(2);
  _detail = {
    T,
    fabric: tex(c0, true, 3), fabricB: tex(c0, false, 3),
    nylon: tex(c1, true, 3), nylonB: tex(c1, false, 3),
    grain: tex(c2, true, 2), grainB: tex(c2, false, 2),
  };
  return _detail;
}

// ───────────────────────────── 几何工具 ─────────────────────────────
function lathe(T, pts, segN = 12) {
  return new T.LatheGeometry(pts.map((p) => new T.Vector2(Math.max(1e-4, p[0]), p[1])), segN);
}
/** 锥形胶囊：底端球心 y0 半径 r0，顶端球心 y1 半径 r1（y0 < y1）。 */
function tcap(T, r0, r1, y0, y1, segN = 12, cap = 3) {
  const pts = [];
  for (let i = 0; i <= cap; i++) { const a = -PI / 2 + (PI / 2) * (i / cap); pts.push([r0 * Math.cos(a), y0 + r0 * Math.sin(a)]); }
  for (let i = 0; i <= cap; i++) { const a = (PI / 2) * (i / cap); pts.push([r1 * Math.cos(a), y1 + r1 * Math.sin(a)]); }
  return lathe(T, pts, segN);
}
function mergeGeo(T, list) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of list) {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, c * 3), o * 3);
    nor.set(g.attributes.normal.array.subarray(0, c * 3), o * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array.subarray(0, c * 2), o * 2);
    o += c;
    g.dispose();
  }
  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(pos, 3));
  out.setAttribute('normal', new T.BufferAttribute(nor, 3));
  out.setAttribute('uv', new T.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}
/** 按材质收集几何，最后每种材质合并成一个 Mesh（一个骨骼段 1~3 个 draw call）。 */
class Builder {
  constructor(T) { this.T = T; this.map = new Map(); }
  add(mat, geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const T = this.T;
    const m = new T.Matrix4().compose(
      new T.Vector3(x, y, z),
      new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz, 'YXZ')),
      new T.Vector3(sx, sy, sz));
    let g = geo;
    if (geo.index) { g = geo.toNonIndexed(); geo.dispose(); }
    g.applyMatrix4(m);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (!this.map.has(mat)) this.map.set(mat, []);
    this.map.get(mat).push(g);
    return this;
  }
  build(parent, name) {
    const T = this.T, out = [];
    for (const [mat, list] of this.map) {
      const mesh = new T.Mesh(mergeGeo(T, list), mat);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      out.push(mesh);
    }
    this.map.clear();
    return out;
  }
}

/** 骨骼 -Y 轴指向 dir，+Z 轴尽量朝向 hint（决定护膝/护肘等附属物的朝向）。 */
function quatFromDown(T, out, dir, hint) {
  const y = _q1.copy(dir).negate();
  const z = _q2.copy(hint).addScaledVector(y, -hint.dot(y));
  if (z.lengthSq() < 1e-8) {
    z.set(Math.abs(y.x) < 0.9 ? 1 : 0, 0, Math.abs(y.x) < 0.9 ? 0 : 1);
    z.addScaledVector(y, -z.dot(y));
  }
  z.normalize();
  const x = _q3.crossVectors(y, z);
  _m1.makeBasis(x, y, z);
  return out.setFromRotationMatrix(_m1);
}
/** 两段 IK：肩 S、目标 Tg、臂长 a/b、肘部偏向 pole。输出肘 E 与（夹短后的）实际目标 Tc。 */
function solve2(S, Tg, a, b, pole, E, Tc) {
  const d = _d.subVectors(Tg, S);
  let len = d.length();
  if (len < 1e-6) { d.set(0, -1, 0); len = 1e-6; } else d.multiplyScalar(1 / len);
  const dc = clamp(len, Math.abs(a - b) + 0.02, (a + b) * 0.998);
  const x = (a * a - b * b + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, a * a - x * x));
  const pv = _p.set(pole.x, pole.y, pole.z);
  const p = _p2.copy(pv).addScaledVector(d, -pv.dot(d));
  if (p.lengthSq() < 1e-8) { p.set(0, 0, 1).addScaledVector(d, -d.z); }
  p.normalize();
  E.copy(S).addScaledVector(d, x).addScaledVector(p, h);
  Tc.copy(S).addScaledVector(d, dc);
}
let _q1, _q2, _q3, _m1, _d, _p, _p2;

/** 脚踝离地高度：脚掌绕踝俯仰 p（>0 脚尖上翘、以脚跟为支点；<0 脚跟抬起、以脚尖为支点）。 */
function ankleHeight(p) {
  const a = Math.abs(p);
  return ANKLE * Math.cos(a) + (p > 0 ? 0.085 : 0.19) * Math.sin(a);
}

// 左手腕相对 gripL 锚点的偏移（武器局部）；第四项 = 掌心朝右（否则朝上）
const LGRIP = {
  rifle: [-0.014, -0.03, 0.04, 0], sniper: [-0.014, -0.03, 0.04, 0],
  pistol: [-0.026, 0.004, 0.04, 1], grenade: [0, -0.035, 0.035, 0], c4: [-0.1, 0.0, 0.0, 1],
};

// 各武器的持握基准（root 局部空间）。gx/gy/gz 相对"肩"（c4 相对髋）；turn = 上身侧转（负值 = 左肩在前）。
const HOLD = {
  rifle:   { gx: 0.08, gy: -0.27, gz: -0.22, turn: -0.42, pk: 0.85, back: 0.030, up: 0.046, kick: 1.0, two: true, p0: 0 },
  sniper:  { gx: 0.08, gy: -0.27, gz: -0.22, turn: -0.42, pk: 0.85, back: 0.060, up: 0.100, kick: 1.7, two: true, p0: 0 },
  pistol:  { gx: 0.05, gy: -0.17, gz: -0.30, turn: -0.30, pk: 0.85, back: 0.024, up: 0.075, kick: 1.2, two: true, p0: 0 },
  knife:   { gx: 0.17, gy: -0.31, gz: -0.20, turn: -0.12, pk: 0.30, back: 0, up: 0, kick: 0, two: false, p0: 0.55 },
  grenade: { gx: 0.15, gy: -0.25, gz: -0.21, turn: -0.12, pk: 0.30, back: 0, up: 0, kick: 0, two: true, p0: 0.2 },
  c4:      { gx: 0.02, gy: -0.62, gz: -0.30, turn: 0, pk: 0, back: 0, up: 0, kick: 0, two: true, p0: 0, hip: true },
};

export class Humanoid {
  /**
   * @param {object} o
   * @param {object} o.THREE      three 命名空间（宿主传入，避免直接依赖 vendor 路径）
   * @param {object} o.R          Renderer（用 R.setupMaterial(mat) 让材质参与级联阴影）
   * @param {'T'|'CT'} o.team     阵营（决定配色/装备外观）
   * @param {number} [o.seed]     外观随机种子（身高±4%、体型、肤色、头巾/帽子样式）
   */
  constructor(o) {
    const T = (this.T = o.THREE);
    this.R = o.R;
    this.team = o.team === 'CT' ? 'CT' : 'T';
    this.seed = (o.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    const rnd = (this._rnd = makeRng(this.seed));

    if (!_q1) { _q1 = new T.Vector3(); _q2 = new T.Vector3(); _q3 = new T.Vector3(); _m1 = new T.Matrix4(); _d = new T.Vector3(); _p = new T.Vector3(); _p2 = new T.Vector3(); }
    this._t = {
      a: new T.Vector3(), b: new T.Vector3(), c: new T.Vector3(), d: new T.Vector3(), e: new T.Vector3(), f: new T.Vector3(),
      g: new T.Vector3(), h: new T.Vector3(), i: new T.Vector3(), j: new T.Vector3(), k: new T.Vector3(), wq: new T.Quaternion(),
      q: new T.Quaternion(), q2: new T.Quaternion(), q3: new T.Quaternion(), q4: new T.Quaternion(), q5: new T.Quaternion(),
      eu: new T.Euler(), m: new T.Matrix4(),
    };
    setupWeaponMaterials(this.R);

    // 外观
    const L = (this.look = {
      height: 1 + rnd.range(-0.04, 0.04),
      build: 1 + rnd.range(-0.06, 0.06),
      skin: rnd.pick(SKINS),
      style: rnd.int(0, 2),
      hat: rnd.pick(['#2b2f33', '#3a3226', '#1f2a3a', '#4a4034']),
    });
    if (this.team === 'CT') { L.cloth = rnd.pick(CT.cloth); L.pants = rnd.pick(CT.pants); L.gear = rnd.pick(CT.gear); L.boot = rnd.pick(CT.boot); L.accent = L.hat; }
    else { L.cloth = rnd.pick(TT.cloth); L.pants = rnd.pick(TT.pants); L.gear = rnd.pick(TT.gear); L.boot = rnd.pick(TT.boot); L.accent = rnd.pick(TT.accent); }

    // 动画状态
    this._time = rnd.range(0, 50);
    this._dead = false;
    this._death = null;
    this._weapon = null;
    this._weaponId = null;
    this._pendingWeapon = null;
    this._swapT = 1; this._swapDown = 0;
    this._lastShots = 0;
    this._lastFiringT = 10;
    this._lookTarget = null;
    this._headYaw = 0; this._headPitch = 0;
    this._air = new Spring(140, 20);
    this._rec = { z: new Spring(380, 30), p: new Spring(320, 26), y: new Spring(300, 24), sh: new Spring(160, 17), wx: new Spring(260, 24) };
    this._hit = {
      headX: new Spring(150, 16), headY: new Spring(150, 16), headZ: new Spring(150, 16),
      chestX: new Spring(150, 17), chestY: new Spring(150, 17), spineX: new Spring(140, 16),
      armL: new Spring3(170, 18), armR: new Spring3(170, 18), legL: new Spring3(170, 18), legR: new Spring3(170, 18),
    };
    this._wpn = new Spring3(150, 20);       // 武器位置平滑（切枪/换弹/受击的过渡都经过它）

    this._build();
  }

  // ───────────────────────────── 构建 ─────────────────────────────
  _build() {
    const T = this.T, L = this.look, R = this.R, isCT = this.team === 'CT';
    const D = detailTextures(T);
    const mat = (color, tex, rough, bump = 0.6, rep) => {
      const m = new T.MeshStandardMaterial({
        color: new T.Color(color), map: tex[0], bumpMap: tex[1], bumpScale: bump,
        roughness: rough, metalness: 0,
      });
      R.setupMaterial(m);
      return m;
    };
    const M = (this._mats = {
      cloth: mat(L.cloth, [D.fabric, D.fabricB], 0.86, 0.7),
      pants: mat(L.pants, [D.fabric, D.fabricB], 0.88, 0.7),
      gear: mat(L.gear, [D.nylon, D.nylonB], 0.78, 0.8),
      skin: mat(L.skin, [D.grain, D.grainB], 0.72, 0.25),
      boot: mat(L.boot, [D.grain, D.grainB], 0.82, 0.5),
      dark: mat('#17181a', [D.nylon, D.nylonB], 0.74, 0.4),
      accent: mat(L.accent, [D.fabric, D.fabricB], 0.9, 0.8),
      hair: mat(L.hat, [D.fabric, D.fabricB], 0.9, 0.9),
    });
    M.gear.envMapIntensity = 0.5;

    const root = (this._root = new T.Group());
    root.name = 'humanoid:' + this.team;
    const bone = (name, parent, x = 0, y = 0, z = 0) => {
      const b = new T.Object3D();
      b.name = name;
      b.position.set(x, y, z);
      parent.add(b);
      return b;
    };
    const J = (this._j = {});
    J.root = root;
    J.hips = bone('hips', root, 0, BODY.hipY, 0);
    J.spine = bone('spine', J.hips);
    J.chest = bone('chest', J.spine, 0, 0.27, 0);
    J.neck = bone('neck', J.chest, 0, 0.29, 0);
    J.head = bone('head', J.neck, 0, 0.1, 0);
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? -1 : 1;
      J['shoulder' + s] = bone('shoulder' + s, J.chest, sg * BODY.shoulderX * 0.94, 0.25, 0);
      J['upper' + s] = bone('upperArm' + s, J['shoulder' + s]);
      J['fore' + s] = bone('foreArm' + s, J['upper' + s], 0, -UPPER, 0);
      J['hand' + s] = bone('hand' + s, J['fore' + s], 0, -FORE, 0);
      J['thigh' + s] = bone('thigh' + s, J.hips, sg * BODY.hipX, HIP_J, 0);
      J['shin' + s] = bone('shin' + s, J['thigh' + s], 0, -THIGH, 0);
      J['foot' + s] = bone('foot' + s, J['shin' + s], 0, -SHIN, 0);
    }
    root.scale.setScalar(L.height);
    const B = L.build;      // 体型：躯干粗细
    const seg12 = 12, seg14 = 14;

    // ── 骨盆 ──
    let b = new Builder(T);
    b.add(M.pants, tcap(T, 0.108 * B, 0.108 * B, -0.05, 0.05), 0, 0.01, 0, 0, 0, PI / 2, 1, 1, 0.9);
    b.add(M.gear, new T.CylinderGeometry(0.132 * B, 0.13 * B, 0.042, seg14, 1, true), 0, 0.085, 0, 0, 0, 0, 1, 1, 0.82);
    b.add(M.dark, new T.BoxGeometry(0.05, 0.035, 0.02), 0, 0.085, -0.112 * B);
    if (!isCT) {
      // T：腰包
      b.add(M.gear, new T.BoxGeometry(0.11, 0.085, 0.055), -0.15 * B, 0.03, 0.03, 0, 0.25, 0);
      b.add(M.dark, new T.BoxGeometry(0.112, 0.02, 0.058), -0.15 * B, 0.062, 0.03, 0, 0.25, 0);
    }
    b.build(J.hips, 'hips');

    // ── 腹部 ──
    b = new Builder(T);
    b.add(M.cloth, tcap(T, 0.146 * B, 0.16 * B, 0.03, 0.24, seg14), 0, 0, 0, 0, 0, 0, 1, 1, 0.8);
    if (isCT) {
      // 弹挂：三个弹匣包 + 横向织带
      for (let i = -1; i <= 1; i++) {
        b.add(M.gear, new T.BoxGeometry(0.066, 0.115, 0.045), i * 0.074, 0.115, -0.128 * B);
        b.add(M.dark, new T.BoxGeometry(0.068, 0.022, 0.047), i * 0.074, 0.16, -0.129 * B);
      }
      b.add(M.gear, new T.BoxGeometry(0.3 * B, 0.05, 0.02), 0, 0.06, -0.118 * B);
    } else {
      // T：斜挎包的下半段背带（从左腰绕到右后）
      b.add(M.gear, new T.BoxGeometry(0.045, 0.3, 0.014), 0.02, 0.14, -0.118 * B, 0, 0, 0.5);
      b.add(M.gear, new T.BoxGeometry(0.045, 0.3, 0.014), 0.02, 0.14, 0.118 * B, 0, 0, -0.5);
    }
    b.build(J.spine, 'spine');

    // ── 胸腔（上宽下窄的卵形 + 肩球） ──
    b = new Builder(T);
    const rib = [
      [0.0, -0.055], [0.09, -0.05], [0.142, -0.028], [0.164, 0.03], [0.176, 0.11], [0.178, 0.185],
      [0.166, 0.245], [0.128, 0.288], [0.07, 0.31], [0.0, 0.318],
    ].map(([r, y]) => [r * B, y]);
    b.add(M.cloth, lathe(T, rib, seg14), 0, 0, 0, 0, 0, 0, 1, 1, 0.76);
    for (const sg of [-1, 1]) b.add(M.cloth, new T.SphereGeometry(0.07, 10, 8), sg * 0.178, 0.25, 0);
    if (isCT) {
      // 战术背心：比胸腔略大的壳 + 肩带 + 胸前电台
      const vest = [
        [0.0, -0.03], [0.15, -0.03], [0.176, 0.0], [0.19, 0.08], [0.19, 0.2], [0.172, 0.255], [0.12, 0.275], [0.0, 0.27],
      ].map(([r, y]) => [r * B, y]);
      b.add(M.gear, lathe(T, vest, seg14), 0, 0, 0, 0, 0, 0, 1, 1, 0.8);
      for (const sg of [-1, 1]) b.add(M.gear, new T.BoxGeometry(0.055, 0.03, 0.2), sg * 0.105, 0.292, 0);
      b.add(M.dark, new T.BoxGeometry(0.05, 0.075, 0.025), -0.075, 0.19, -0.156 * B);
      b.add(M.dark, new T.BoxGeometry(0.012, 0.05, 0.012), -0.06, 0.245, -0.158 * B);
      // 肩垫
      for (const sg of [-1, 1]) b.add(M.gear, new T.SphereGeometry(0.088, 10, 8), sg * 0.2, 0.275, 0, 0, 0, 0, 1.05, 0.62, 1.15);
    } else {
      // T：斜挎包上半段背带（从右肩到左腰）
      for (const zz of [-1, 1]) b.add(M.gear, new T.BoxGeometry(0.045, 0.3, 0.014), 0.085, 0.13, zz * 0.125 * B, 0, 0, 0.5);
      b.add(M.gear, new T.BoxGeometry(0.05, 0.02, 0.2), 0.155, 0.265, 0);
      // 衣领
      b.add(M.cloth, new T.TorusGeometry(0.062, 0.018, 6, 12), 0, 0.305, 0.005, PI / 2, 0, 0, 1, 1, 1);
    }
    b.build(J.chest, 'chest');

    // ── 颈 ──
    b = new Builder(T);
    b.add(M.skin, tcap(T, 0.047, 0.045, -0.04, 0.09, 10), 0, 0, 0);
    if (!isCT) {
      // T：围巾（环 + 垂下的一截）
      b.add(M.accent, new T.TorusGeometry(0.07, 0.032, 7, 14), 0, 0.005, 0.004, PI / 2, 0, 0, 1, 0.92, 1);
      b.add(M.accent, new T.BoxGeometry(0.075, 0.17, 0.026), 0.045, -0.09, -0.085, 0.12, 0, -0.1);
    } else {
      b.add(M.cloth, new T.TorusGeometry(0.058, 0.02, 6, 12), 0, -0.005, 0, PI / 2, 0, 0);
    }
    b.build(J.neck, 'neck');

    // ── 头 ──
    b = new Builder(T);
    b.add(M.skin, new T.SphereGeometry(0.108, 16, 12), 0, 0.04, -0.008, 0, 0, 0, 0.94, 1.06, 1.02);
    b.add(M.skin, new T.SphereGeometry(0.078, 12, 10), 0, -0.04, -0.03, 0, 0, 0, 0.92, 0.8, 1.0);     // 下颌
    b.add(M.skin, new T.ConeGeometry(0.017, 0.042, 5), 0, 0.002, -0.117, -PI / 2 + 0.25, 0, 0);          // 鼻
    for (const sg of [-1, 1]) {
      b.add(M.skin, new T.SphereGeometry(0.023, 8, 6), sg * 0.102, 0.02, 0.006, 0, 0, 0, 0.5, 1, 0.7);  // 耳
      b.add(M.dark, new T.BoxGeometry(0.026, 0.012, 0.01), sg * 0.04, 0.04, -0.1);                      // 眼
      b.add(M.dark, new T.BoxGeometry(0.034, 0.009, 0.012), sg * 0.04, 0.06, -0.102, 0, 0, sg * -0.12); // 眉
    }
    b.add(M.dark, new T.BoxGeometry(0.04, 0.007, 0.008), 0, -0.035, -0.103);                             // 嘴
    if (isCT) {
      // 战术头盔 + 护目镜条带
      b.add(M.gear, new T.SphereGeometry(0.13, 16, 10, 0, TAU, 0, 1.72), 0, 0.045, 0.002, 0, 0, 0, 1, 1, 1.05);
      b.add(M.dark, new T.BoxGeometry(0.205, 0.012, 0.21), 0, 0.085, 0.0);                               // 盔沿
      const goggleH = L.style === 0 ? 0.04 : 0.062;
      b.add(M.dark, new T.BoxGeometry(0.205, goggleH, 0.05), 0, 0.05, -0.1, 0.1, 0, 0);                  // 护目镜框
      b.add(M.hair, new T.BoxGeometry(0.19, goggleH - 0.012, 0.052), 0, 0.05, -0.102, 0.1, 0, 0);        // 镜片（反光感）
      for (const sg of [-1, 1]) {
        b.add(M.gear, new T.SphereGeometry(0.042, 8, 6), sg * 0.118, 0.012, 0.004, 0, 0, 0, 0.55, 1, 1); // 耳罩
        b.add(M.dark, new T.BoxGeometry(0.012, 0.02, 0.15), sg * 0.118, 0.06, -0.03);                    // 镜带
      }
      b.add(M.dark, new T.BoxGeometry(0.05, 0.03, 0.03), 0, 0.15, -0.06);                                // 盔顶配件
    } else if (L.style === 0) {
      // 头巾
      b.add(M.accent, new T.SphereGeometry(0.122, 16, 10, 0, TAU, 0, 1.9), 0, 0.046, 0.004, 0, 0, 0, 0.97, 1, 1.03);
      b.add(M.accent, new T.BoxGeometry(0.115, 0.13, 0.03), 0, -0.02, 0.112, -0.28, 0, 0);               // 脑后垂布
      b.add(M.accent, new T.BoxGeometry(0.05, 0.035, 0.035), 0.035, 0.075, -0.112, 0, 0, 0.3);           // 额头结
      b.add(M.dark, new T.BoxGeometry(0.16, 0.022, 0.02), 0, 0.03, 0.108);
    } else if (L.style === 1) {
      // 棒球帽 + 面巾
      b.add(M.hair, new T.SphereGeometry(0.118, 16, 8, 0, TAU, 0, 1.42), 0, 0.05, 0.002, 0, 0, 0, 0.98, 1, 1.04);
      b.add(M.hair, new T.BoxGeometry(0.15, 0.012, 0.115), 0, 0.07, -0.155, 0.16, 0, 0);                 // 帽檐
      b.add(M.dark, new T.BoxGeometry(0.012, 0.012, 0.012), 0, 0.166, 0.0);
      b.add(M.accent, new T.SphereGeometry(0.103, 14, 8, 0, TAU, 1.32, 0.95), 0, 0.028, -0.012, 0, 0, 0, 0.97, 1, 1.08); // 面巾
      b.add(M.accent, new T.BoxGeometry(0.09, 0.07, 0.03), 0, -0.05, 0.1, -0.3, 0, 0);
    } else {
      // 寸头 + 头带
      b.add(M.hair, new T.SphereGeometry(0.111, 14, 8, 0, TAU, 0, 1.25), 0, 0.042, 0.0, 0, 0, 0, 0.96, 1.05, 1.03);
      b.add(M.accent, new T.TorusGeometry(0.107, 0.014, 6, 16), 0, 0.075, -0.004, PI / 2 - 0.12, 0, 0, 0.96, 1.03, 1);
      b.add(M.accent, new T.BoxGeometry(0.03, 0.06, 0.02), 0.09, 0.03, 0.09, 0, 0, 0.3);
    }
    b.build(J.head, 'head');

    // ── 手臂 ──
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? -1 : 1;
      b = new Builder(T);
      if (isCT) {
        b.add(M.cloth, tcap(T, 0.047, 0.056, -UPPER, 0, seg12));
        b.add(M.gear, new T.BoxGeometry(0.062, 0.075, 0.014), 0, -0.12, 0.054);                            // 臂袋（骨骼 +Z = 肘朝向外侧）
        b.add(M.dark, new T.BoxGeometry(0.064, 0.018, 0.016), 0, -0.09, 0.055);
      } else {
        // T：短袖（上半截衣袖 + 下半截裸露）
        b.add(M.cloth, tcap(T, 0.058, 0.058, -0.12, 0, seg12));
        b.add(M.skin, tcap(T, 0.044, 0.05, -UPPER, -0.08, seg12));
      }
      b.build(J['upper' + s], 'upperArm' + s);

      b = new Builder(T);
      if (isCT) {
        b.add(M.cloth, tcap(T, 0.04, 0.048, -FORE, 0, seg12));
        b.add(M.gear, new T.CylinderGeometry(0.05, 0.045, 0.09, 10, 1, true), 0, -0.1, 0);                 // 护臂
      } else {
        b.add(M.skin, tcap(T, 0.037, 0.046, -FORE, 0, seg12));
        b.add(M.accent, new T.CylinderGeometry(0.042, 0.04, 0.045, 10, 1, true), 0, -0.215, 0);            // 绷带/护腕
      }
      b.build(J['fore' + s], 'foreArm' + s);

      // 手：半握拳（掌 + 蜷起的手指 + 拇指），-Y 为手指方向
      b = new Builder(T);
      b.add(M.dark, tcap(T, 0.021, 0.024, -0.07, -0.012, 10), 0, 0, 0, 0, 0, 0, 1, 1, 1.65);
      b.add(M.dark, new T.SphereGeometry(0.03, 8, 6), -sg * 0.014, -0.074, -0.016, 0, 0, 0, 0.9, 0.85, 1.25);
      b.add(M.dark, tcap(T, 0.011, 0.014, -0.03, 0.0, 6, 2), sg * 0.02, -0.035, -0.04, 0.5, 0, sg * 0.5);
      b.build(J['hand' + s], 'hand' + s);
    }

    // ── 腿 ──
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? -1 : 1;
      b = new Builder(T);
      b.add(M.pants, tcap(T, 0.068, 0.09 * B, -THIGH, 0, seg12));
      if (isCT) {
        b.add(M.gear, new T.BoxGeometry(0.032, 0.12, 0.085), -sg * 0.092, -0.17, 0.0);                  // 腿包（骨骼 +X = 内侧，外侧在 -sg）
        b.add(M.dark, new T.BoxGeometry(0.034, 0.02, 0.087), -sg * 0.092, -0.125, 0.0);
      } else {
        b.add(M.dark, new T.CylinderGeometry(0.092 * B, 0.09 * B, 0.022, 12, 1, true), 0, -0.02, 0);     // 腰带
      }
      b.build(J['thigh' + s], 'thigh' + s);

      b = new Builder(T);
      b.add(M.pants, tcap(T, 0.05, 0.068, -SHIN + 0.06, 0, seg12));
      b.add(M.boot, new T.CylinderGeometry(0.064, 0.058, 0.14, 12, 1, true), 0, -SHIN + 0.085, 0);         // 靴筒
      if (isCT) {
        b.add(M.gear, new T.SphereGeometry(0.072, 10, 8), 0, 0.0, 0.03, 0, 0, 0, 0.95, 1.15, 0.75);        // 护膝（骨骼 +Z = 膝盖朝向）
        b.add(M.dark, new T.BoxGeometry(0.13, 0.022, 0.11), 0, -0.03, 0.005);
      } else {
        b.add(M.accent, new T.CylinderGeometry(0.056, 0.053, 0.03, 10, 1, true), 0, -SHIN + 0.17, 0);     // 绑腿带
      }
      b.build(J['shin' + s], 'shin' + s);

      // 靴子：脚踝球 + 鞋面（沿 -Z 的锥形胶囊）+ 鞋底
      b = new Builder(T);
      b.add(M.boot, new T.SphereGeometry(0.054, 10, 8), 0, 0.005, 0.005);
      b.add(M.boot, tcap(T, 0.044, 0.05, -0.06, 0.085, 10), 0, -0.042, -0.02, PI / 2, 0, 0, 1, 0.82, 1);
      b.add(M.dark, new T.BoxGeometry(0.1, 0.03, 0.275), 0, -0.075, -0.05);
      b.add(M.dark, new T.BoxGeometry(0.085, 0.022, 0.05), 0, -0.072, -0.175, -0.25, 0, 0);
      b.build(J['foot' + s], 'foot' + s);
    }

    // ── 名牌 ──
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 64;
    this._tagCanvas = cv;
    const tex = new T.CanvasTexture(cv);
    tex.colorSpace = T.SRGBColorSpace;
    const sm = new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
    const sp = new T.Sprite(sm);
    sp.name = 'nameTag';
    sp.scale.set(0.66, 0.165, 1);
    sp.position.set(0, 1.98, 0);
    sp.renderOrder = 20;
    sp.visible = false;
    root.add(sp);
    this._tag = sp;

    // 地面约束探针（死亡倒地时防穿地）：[骨骼, 包络半径]
    this._probes = [
      [J.footL, 0.055], [J.footR, 0.055], [J.shinL, 0.065], [J.shinR, 0.065],
      [J.thighL, 0.085], [J.thighR, 0.085], [J.hips, 0.105], [J.spine, 0.14], [J.chest, 0.15],
      [J.head, 0.125], [J.upperL, 0.06], [J.upperR, 0.06], [J.foreL, 0.05], [J.foreR, 0.05],
      [J.handL, 0.04], [J.handR, 0.04],
    ];
  }

  // ───────────────────────────── 公开接口 ─────────────────────────────
  /** 根节点（位置 = Actor.pos，朝向 = yaw）。宿主把它 add 到 scene。 */
  get root() { return this._root; }

  /** 换武器模型（切枪时调用；内部做 0.3s 的"放下→举起"过渡）。 */
  setWeapon(id) {
    if (this._dead) { this._weaponId = id; return; }
    if (!this._weaponId && !this._pendingWeapon) { this._mountWeapon(id); this._swapT = 1; return; }   // 首次：直接挂上
    if (id === this._weaponId) { this._pendingWeapon = null; return; }
    if (id === this._pendingWeapon) return;
    this._pendingWeapon = id;
    if (this._swapT >= 0.3) { this._swapT = 0; }
  }

  /** 枪口世界坐标（枪口焰/曳光用）。 */
  getMuzzleWorld(out) {
    const v = this._t.a;
    const m = this._weapon && this._weapon.anchors.muzzle;
    if (m) m.getWorldPosition(v); else this._j.handR.getWorldPosition(v);
    return copyTo(out, v);
  }

  /** 头部骨骼世界坐标（名牌/爆头特效用）。 */
  getHeadWorld(out) {
    const v = this._t.a;
    this._j.head.getWorldPosition(v);
    v.y += 0.04 * this.look.height;
    return copyTo(out, v);
  }

  /** 头部注视目标（世界坐标 {x,y,z} 或 null）。 */
  setLookTarget(p) { this._lookTarget = p || null; }

  /** 头顶名牌（仅队友显示）。 */
  setNameTag(text, isAlly) {
    const sp = this._tag;
    if (!text || !isAlly || this._dead) { sp.visible = false; return; }
    const cv = this._tagCanvas, g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.font = '600 30px "Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(8,12,18,0.85)';
    g.strokeText(text, 128, 30);
    g.fillStyle = '#9fd4ff';
    g.fillText(text, 128, 30);
    // 下方小三角
    g.beginPath(); g.moveTo(118, 50); g.lineTo(138, 50); g.lineTo(128, 62); g.closePath();
    g.fillStyle = '#9fd4ff'; g.fill();
    sp.material.map.needsUpdate = true;
    sp.visible = true;
  }

  // ───────────────────────────── 每帧 ─────────────────────────────
  /** 每帧更新。hitboxes 可选：computeHitboxes 的结果，用于校验/对齐；lookAt 可选：注视目标（世界坐标）。 */
  update(dt, actor, hitboxes, lookAt) {
    if (!actor) return;
    dt = Math.min(dt, 0.05);
    if (!(dt > 0)) return;
    const root = this._root;
    root.position.set(actor.pos.x, actor.pos.y, actor.pos.z);
    root.rotation.y = actor.yaw;
    this._time += dt;
    if (this._dead) { this._updateDeath(dt, actor); return; }

    const T = this.T, t = this._t, J = this._j, H = this._hit, S = this._rec;
    const w = actor.active, def = w ? w.def : null;
    const kind = def ? def.kind : 'knife';
    const hold = HOLD[kind] || HOLD.knife;
    const c = clamp01(actor.crouch || 0);
    const mb = clamp01(actor.moveBlend || 0);
    const moving = (actor.speed2D || 0) > 0.3;
    const ph = actor.stepPhase || 0;
    const pitch = clamp(actor.pitch || 0, -1.55, 1.55);
    const zoom = w ? clamp01(w.zoom || 0) : 0;
    const aim = 0.35 + 0.65 * (1 - zoom);
    const sp = Math.sin(pitch), cp = Math.cos(pitch);
    const grounded = actor.grounded !== false;
    const time = this._time;
    const s = this.look.height;

    // 换模型过渡
    if (this._pendingWeapon && this._swapT >= 0.15 && this._weaponId !== this._pendingWeapon) this._mountWeapon(this._pendingWeapon);
    if (this._swapT < 0.3) {
      this._swapT += dt;
      if (this._swapT >= 0.3) { this._swapT = 1; this._pendingWeapon = null; }
    }
    const swapDown = this._swapT < 0.15 ? this._swapT / 0.15 : this._swapT < 0.3 ? 1 - (this._swapT - 0.15) / 0.15 : 0;
    const drawP = w && w.drawT > 0 ? 1 - clamp01(w.drawT / (def.drawTime || 0.5)) : 1;
    const down = Math.max(smoothDown(swapDown), 1 - ease.outBack(clamp01(drawP * 1.08)));

    // ── 开火后坐（检测 shotsFired 增加）──
    const shots = actor.shotsFired | 0;
    if (shots > this._lastShots) {
      const n = Math.min(3, shots - this._lastShots);
      const k = hold.kick * n;
      S.z.kick(k * 1.55 * hold.back / 0.03);
      S.p.kick(k * 1.5 * hold.up / 0.045);
      S.y.kick(k * (this._rnd() - 0.5) * 0.5);
      S.sh.kick(k * 12);
      S.wx.kick(k * 0.25);
    }
    this._lastShots = shots;
    // 刀的挥砍：firingT 被清零
    if (actor.firingT < this._lastFiringT - 0.05 && hold.kick === 0) {
      S.z.kick(-2.2); S.p.kick(-1.4); S.y.kick(2.6); S.sh.kick(-0.8);
    }
    this._lastFiringT = actor.firingT;
    for (const k in S) S[k].update(dt);
    for (const k in H) H[k].update(dt);
    this._wpn.update(dt);
    this._air.target = grounded ? 0 : 1;
    this._air.update(dt);
    const air = clamp01(this._air.x);

    // ── 髋与躯干 ──
    const stride = moving ? lerp(0.16, 0.46, mb) * (1 - 0.5 * c) : 0;
    const sL = Math.sin(ph), sR = -sL, cph = Math.cos(ph);
    const liftL = moving ? Math.max(0, sL > 0 ? cph : -cph) * 0.16 : 0;
    const liftR = moving ? Math.max(0, sR > 0 ? cph : -cph) * 0.16 : 0;
    const landDip = actor.landT > 0 ? Math.sin(clamp01(actor.landT / 0.28) * PI) * 0.11 * (actor.landStrength || 0) : 0;
    const bob = moving ? (Math.cos(2 * ph) - 1) * 0.5 * lerp(0.026, 0.07, mb) * (1 - 0.5 * c) : 0;
    const breathe = Math.sin(time * 1.75) * (1 - 0.6 * mb);
    const sway = wobble(time * 0.33, this.seed % 97) * (1 - mb);
    const walkLow = actor.walkMode ? 0.035 * (1 - c) : 0;
    let hipY = BODY.hipY - 0.36 * c + bob - landDip * 1.5 - walkLow - air * 0.0;
    const hipX = (moving ? cph * 0.014 * (0.5 + 0.5 * mb) : 0) + sway * 0.012;
    const leanRun = 0.15 * mb * (1 - c) + (actor.walkMode ? 0.05 * (1 - c) : 0);
    const lean = 0.2 * c + leanRun + landDip * 0.9 + air * 0.05;
    const pitchShare = pitch * 0.12;

    J.hips.position.set(hipX, hipY, 0);
    t.eu.set(-lean * 0.55 + pitchShare + H.spineX.x, sL * 0.07 * mb + sway * 0.02, -sway * 0.035 - (moving ? cph * 0.03 * mb : 0), 'YXZ');
    J.hips.quaternion.setFromEuler(t.eu);
    t.eu.set(-lean * 0.45 + pitchShare * 0.4 + breathe * 0.006, hold.turn * aim - sL * 0.05 * mb - S.sh.x * 0.04, sway * 0.03, 'YXZ');
    J.spine.quaternion.setFromEuler(t.eu);
    const chestYaw = hold.turn * aim * 0.75 - sL * 0.09 * mb + H.chestY.x - S.sh.x * 0.05;
    t.eu.set(-lean * 0.3 + H.chestX.x + breathe * 0.012 + S.sh.x * 0.03, chestYaw, 0, 'YXZ');
    J.chest.quaternion.setFromEuler(t.eu);
    J.chest.position.y = 0.27 + breathe * 0.004;
    J.chest.scale.set(1 + breathe * 0.008, 1, 1 + breathe * 0.022);

    // ── 头部（pitch 分摊 + 注视 + 受击）──
    const torsoYaw = hold.turn * aim * 1.75 - sL * 0.07 * mb - S.sh.x * 0.09;
    let wantYaw = -torsoYaw, wantPitch = pitch * 0.82;
    const lt = lookAt || this._lookTarget;
    if (lt) {
      const dx = lt.x - actor.pos.x, dz = lt.z - actor.pos.z;
      const cy = Math.cos(actor.yaw), sy = Math.sin(actor.yaw);
      const lx = dx * cy - dz * sy, lz = -dx * sy - dz * cy;
      const d = Math.hypot(lx, lz);
      if (d > 0.3) {
        wantYaw = clamp(Math.atan2(-lx, -lz) - torsoYaw, -1.2, 1.2);
        const ly = (lt.y ?? actor.pos.y + 1.5) - (actor.pos.y + actor.eyeHeight);
        wantPitch = clamp(Math.atan2(ly, d), -0.7, 0.7);
      }
    }
    const hk = 1 - Math.exp(-9 * dt);
    this._headYaw += (wantYaw - this._headYaw) * hk;
    this._headPitch += (wantPitch - this._headPitch) * hk;
    const hYaw = this._headYaw + H.headY.x, hPitch = this._headPitch + H.headX.x + air * 0.06;
    t.eu.set(hPitch * 0.35, hYaw * 0.4, -zoom * 0.1, 'YXZ');
    J.neck.quaternion.setFromEuler(t.eu);
    t.eu.set(hPitch * 0.65 - zoom * 0.1, hYaw * 0.6, H.headZ.x - zoom * 0.2 + landDip * 0.8, 'YXZ');
    J.head.quaternion.setFromEuler(t.eu);
    J.head.position.set(0, 0.1 - zoom * 0.012, -zoom * 0.035);

    // 肩部后顶（右肩被后坐推后）
    J.shoulderR.position.set(BODY.shoulderX * 0.94 + S.sh.x * 0.004, 0.25 + S.sh.x * 0.012, S.sh.x * 0.03);
    root.updateMatrixWorld(true);

    // ── 腿（IK 到与命中体一致的落点）──
    const rootQ = root.quaternion;
    const hipsQ = t.q.copy(rootQ).multiply(J.hips.quaternion);
    const hipDrop = BODY.hipY - hipY;
    const tuck = air * 0.16 + (actor.jumpT > 0 ? Math.sin(clamp01(actor.jumpT / 0.3) * PI) * 0.05 : 0);
    for (const s2 of ['L', 'R']) {
      const sg = s2 === 'L' ? -1 : 1;
      // hitbox.js 里 legL 在 +X、legR 在 -X（与手臂相反），这里按"胶囊在哪一侧"取摆动相位
      const sw = sg > 0 ? sL : sR, lift = sg > 0 ? liftL : liftR;
      const legHit = hitboxes && hitboxes.length >= 7 ? hitboxes[sg > 0 ? 5 : 6] : null;
      const hk2 = H['leg' + s2];
      let fz, fy;
      if (legHit) {
        const rx = legHit.bx - actor.pos.x, rz = legHit.bz - actor.pos.z;
        fz = -rx * Math.sin(actor.yaw) - rz * Math.cos(actor.yaw);
        fy = legHit.by - actor.pos.y;
      } else {
        fz = -sw * stride - c * 0.18;
        fy = BODY.footY + lift + hipDrop * 0.25;
      }
      const n = stride > 1e-4 ? sw : 0;
      const liftN = lift / 0.1;
      // 脚掌俯仰：前摆落地前脚尖上翘（脚跟着地）→ 放平 → 后蹬脚跟抬起；抬腿时脚尖下垂；下蹲踮脚
      let fp = (n > 0 ? 0.36 * n : 0.55 * n) * (0.5 + 0.5 * mb) - liftN * (0.35 + 0.35 * mb) - 0.42 * c - air * 0.5;
      const toeOut = sg * (0.1 + 0.22 * c);
      const tx = sg * (BODY.hipX * 1.05 + 0.02 * c + 0.012) + hipX + hk2.x.x;
      const ty = ankleHeight(fp) + Math.max(0, fy - BODY.footY - hipDrop * 0.25) * (1 + 0.6 * mb) + tuck + hk2.y.x;
      const tz = fz - 0.02 * c + hk2.z.x;
      // 髋关节比 hips 原点低 HIP_J；腿长 = (THIGH+SHIN)*身高。髋踝距不足腿长时 IK 会强行屈膝，
      // 所以这里把髋再抬高一点（站立时约 +0.045），让站立腿基本伸直，步态中的屈膝才明显。
      const need = (THIGH + SHIN) * s * 0.992;
      const hx0 = sg * BODY.hipX + hipX, hy0 = hipY + HIP_J;
      const gap = Math.hypot(tx - hx0, ty - hy0, tz);
      J['thigh' + s2].position.y = HIP_J + Math.max(0, need - gap) * (1 - 0.85 * c);
      t.a.set(tx, ty, tz).applyMatrix4(root.matrixWorld);                       // 踝目标（世界）
      J['thigh' + s2].getWorldPosition(t.b);                                    // 髋（世界）
      t.c.set(sg * (0.12 + 0.5 * c), 0.05, -1).applyQuaternion(rootQ);           // 膝盖朝前（略外展）
      solve2(t.b, t.a, THIGH * s, SHIN * s, t.c, t.d, t.e);
      t.f.subVectors(t.d, t.b).normalize();
      t.g.subVectors(t.e, t.d).normalize();
      quatFromDown(T, t.q2, t.f, t.c);
      quatFromDown(T, t.q3, t.g, t.c);
      J['thigh' + s2].quaternion.copy(t.q4.copy(hipsQ).invert()).multiply(t.q2);
      J['shin' + s2].quaternion.copy(t.q4.copy(t.q2).invert()).multiply(t.q3);
      t.eu.set(fp, toeOut, 0, 'YXZ');
      t.q5.copy(rootQ).multiply(t.q4.setFromEuler(t.eu));
      J['foot' + s2].quaternion.copy(t.q4.copy(t.q3).invert()).multiply(t.q5);
    }

    // ── 武器期望位姿（root 局部）──
    const shY = hipY + TORSO * 0.94 * Math.cos(0.2 * c), shZ = -Math.sin(0.2 * c) * TORSO * 0.94;
    const aimPitch = clamp(pitch + (actor.recoilPitch || 0), -1.5, 1.5);
    const aimYaw = actor.recoilYaw || 0;
    const pw = aimPitch * hold.pk;
    const low = Math.max(0, -pitch);            // 低头时把枪往身体收，保证左臂够得到
    let gx = hold.gx - 0.05 * low + (hold.two ? 0 : 0);
    let gy = (hold.hip ? hipY : shY) + hold.gy + sp * 0.22 * (hold.two ? 1 : 0.4) + 0.05 * low;
    let gz = shZ + hold.gz * cp * aim + 0.05 * low * cp;
    let wp = pw + hold.p0, wy = aimYaw * 0.8, wr = 0;
    // 开镜：枪举到眼前、枪托抵肩
    if (zoom > 0.001) {
      const ez = actor.eyeHeight;
      gx = lerp(gx, 0.05, zoom * 0.8);
      gy = lerp(gy, ez - 0.085, zoom * 0.85);
      gz = lerp(gz, -0.17, zoom * 0.8);
      wr += 0.06 * zoom;
    }
    // 切枪：从下方抬起
    if (down > 0.001) {
      gy -= 0.36 * down; gz += 0.1 * down; gx += 0.03 * down;
      wp -= 1.05 * down; wr += 0.45 * down; wy += 0.25 * down;
    }
    // 换弹姿态
    const rl = w && w.reloadT > 0 && w.reloadDur > 0 ? 1 - clamp01(w.reloadT / w.reloadDur) : -1;
    let rel = 0;
    if (rl >= 0) {
      rel = Math.min(seg(rl, 0, 0.09), 1 - seg(rl, 0.93, 1));
      gy -= 0.045 * rel; gz += 0.06 * rel; gx -= 0.03 * rel;
      wp += 0.24 * rel - 0.05 * rel * Math.sin(seg(rl, 0.87, 0.93) * PI);
      wr -= 0.6 * rel; wy += 0.12 * rel;
      gy += 0.014 * Math.sin(seg(rl, 0.875, 0.93) * PI);
    }
    // AWP 拉栓循环
    const bt = w && w.boltT > 0 ? 1 - clamp01(w.boltT / 1.25) : -1;
    if (bt >= 0) {
      const bell = Math.sin(clamp01(bt) * PI);
      wr += 0.16 * bell; wp += 0.05 * bell; gy -= 0.02 * bell;
    }
    // 行走晃动 + 呼吸 + 后坐 + 受击
    const gaitW = moving ? 1 : 0;
    gy += Math.cos(2 * ph) * 0.009 * gaitW * (0.5 + mb) + breathe * 0.003;
    gx += Math.sin(ph) * 0.011 * gaitW + sway * 0.004;
    wr += Math.sin(ph) * 0.03 * gaitW * (0.4 + mb) + sway * 0.012;
    gy -= 0.02 * mb * (1 - c);
    // 后坐：沿枪身向后退 + 枪口上跳（世界/局部 y、z 近似）
    const rz = S.z.x, rp = S.p.x;
    gz += rz * Math.cos(pw) + rp * 0.012;
    gy += -rz * Math.sin(pw) + rp * 0.2;
    wp += rp * 1.6; wy += S.y.x * 0.02;
    gx += H.armR.x.x * 0.5 + H.armL.x.x * 0.3; gy += H.armR.y.x * 0.5; gz += H.armR.z.x * 0.5;

    t.a.set(gx, gy, gz).applyMatrix4(root.matrixWorld);                        // 武器原点（世界）
    t.eu.set(wp, wy, wr, 'YXZ');
    t.wq.copy(rootQ).multiply(t.q2.setFromEuler(t.eu));                          // 武器朝向（世界）

    // 右手 IK → gripR
    const W = this._weapon;
    const chestQ = t.q3.copy(hipsQ).multiply(J.spine.quaternion).multiply(J.chest.quaternion);
    const gR = W ? W.anchors.gripR.position : _zero;
    const gL = W ? W.anchors.gripL.position : _zero;
    const mw = W ? W.anchors.magwell.position : _zero;
    const wristR = t.k.set(gR.x + 0.012, gR.y + 0.01, gR.z + 0.039).applyQuaternion(t.wq).add(t.a);
    this._solveArm('R', chestQ, wristR, t.c.set(0.6, -0.75, 0.28).applyQuaternion(rootQ), t.q);
    // 右手朝向：手长轴沿枪口方向略下压（手背朝右、掌心朝左握住握把）
    t.q4.copy(t.wq).multiply(t.q5.setFromEuler(t.eu.set(PI / 2 + 0.25, 0, 0, 'YXZ'))).multiply(t.q5.setFromEuler(t.eu.set(0, PI / 2, 0, 'YXZ')));
    this._handQuat('R', t.q4);

    root.updateMatrixWorld(true);
    // 武器挂在右手骨骼下：反算局部变换，使其世界位姿 = 期望位姿
    if (W) {
      J.handR.updateWorldMatrix(true, false);
      t.m.copy(J.handR.matrixWorld).invert();
      W.group.position.copy(t.a).applyMatrix4(t.m);
      W.group.quaternion.copy(t.q4.copy(J.handR.getWorldQuaternion(t.q5)).invert()).multiply(t.wq);
      W.group.updateMatrixWorld(true);
    }

    // 左手 IK → gripL / 换弹路径 / 拉栓
    if (!hold.two) {
      // 刀：左手护在胸前
      t.b.set(-0.15, shY - 0.3, shZ - 0.2);
    } else if (rl >= 0 && W) {
      // 换弹：护木 → 弹匣 → 拔出 → 腰间取新 → 插入 → 拍 → 护木
      const p = rl;
      const pull = io(seg(p, 0.11, 0.217)), ins = io(seg(p, 0.74, 0.87));
      const Pm = t.i.set(mw.x, mw.y - 0.13, mw.z + 0.01);
      const Ph = t.j.set(-0.21, hipY + 0.06, -0.06).applyMatrix4(root.matrixWorld).sub(t.a).applyQuaternion(t.q5.copy(t.wq).invert());
      if (p < 0.09) { const u = io(p / 0.09); t.b.set(lerp(gL.x, Pm.x, u), lerp(gL.y, Pm.y, u), lerp(gL.z, Pm.z, u)); }
      else if (p < 0.217) t.b.set(Pm.x, Pm.y - 0.2 * pull, Pm.z);
      else if (p < 0.52) { const u = io((p - 0.217) / 0.303); t.b.set(lerp(Pm.x, Ph.x, u), lerp(Pm.y - 0.2, Ph.y, u), lerp(Pm.z, Ph.z, u)); }
      else if (p < 0.74) { const u = io((p - 0.52) / 0.22); t.b.set(lerp(Ph.x, Pm.x, u), lerp(Ph.y, Pm.y - 0.2, u), lerp(Ph.z, Pm.z, u)); }
      else if (p < 0.87) t.b.set(Pm.x, Pm.y - 0.2 * (1 - ins), Pm.z);
      else if (p < 0.93) t.b.set(Pm.x, Pm.y + 0.012 * Math.sin(seg(p, 0.87, 0.93) * PI), Pm.z);
      else { const u = io((p - 0.93) / 0.07); t.b.set(lerp(Pm.x, gL.x, u), lerp(Pm.y, gL.y, u), lerp(Pm.z, gL.z, u)); }
      // 弹匣
      const mag = W.parts.mag;
      if (mag) {
        const mb0 = W._magBase;
        if (p < 0.217) mag.position.set(mb0.x, mb0.y - 0.2 * pull, mb0.z);
        else if (p < 0.74) {
          mag.position.set(t.b.x, t.b.y + 0.115, t.b.z);
          mag.visible = !(p > 0.36 && p < 0.4);
        } else {
          mag.visible = true;
          mag.position.set(mb0.x, mb0.y - 0.2 * (1 - ins), mb0.z);
        }
      }
      // 上膛：枪栓后拉回弹
      const bolt = W.parts.bolt;
      if (bolt) { const bb = W._boltBase; bolt.position.z = bb.z + 0.055 * Math.sin(seg(p, 0.9, 0.99) * PI); }
    } else if (bt >= 0 && W) {
      // AWP 拉栓：左手到枪栓处后拉再前推
      const b = W._boltBase;
      const u1 = io(seg(bt, 0.12, 0.3)), u2 = io(seg(bt, 0.72, 0.95));
      const pullB = Math.sin(seg(bt, 0.3, 0.72) * PI);
      t.b.set(lerp(gL.x, b.x + 0.035, u1 * (1 - u2)), lerp(gL.y, b.y - 0.012, u1 * (1 - u2)), lerp(gL.z, b.z + 0.05, u1 * (1 - u2)) + 0.075 * pullB);
      W.parts.bolt.position.z = b.z + 0.075 * pullB;
    } else if (W) {
      const o = LGRIP[kind] || LGRIP.rifle;
      t.b.set(gL.x + o[0], gL.y + o[1], gL.z + o[2]);
      const mag = W.parts.mag; if (mag) mag.visible = true;
      const bolt = W.parts.bolt; if (bolt) bolt.position.z = W._boltBase.z;
    } else t.b.set(gL.x, gL.y, gL.z);
    // 左手目标 → 世界
    if (hold.two) t.b.applyQuaternion(t.wq).add(t.a); else t.b.applyMatrix4(root.matrixWorld);
    this._solveArm('L', chestQ, t.b, t.c.set(-0.42, -0.85, 0.12).applyQuaternion(rootQ), t.q2);
    // 左手朝向：长枪掌心朝上托护木；手枪/手雷/C4 掌心朝右；换弹/拉栓时顺着手臂
    if (rl >= 0 || bt >= 0) t.q4.copy(t.q2).multiply(t.q5.setFromEuler(t.eu.set(0.2, 0, 0, 'YXZ')));
    else if (!hold.two) t.q4.copy(t.q2);
    else if (LGRIP[kind] && LGRIP[kind][3]) {
      t.q4.copy(t.wq).multiply(t.q5.setFromEuler(t.eu.set(PI / 2 + 0.1, -0.15, 0, 'YXZ'))).multiply(t.q5.setFromEuler(t.eu.set(0, -PI / 2, 0, 'YXZ')));
    } else t.q4.copy(t.wq).multiply(t.q5.setFromEuler(t.eu.set(PI / 2 + 0.2, -0.35, 0, 'YXZ')));
    this._handQuat('L', t.q4);

    root.updateMatrixWorld(true);

    // 名牌高度跟随下蹲
    const tag = this._tag;
    if (tag.visible) tag.position.y = 1.98 - 0.5 * c - landDip;
  }

  /** 解一条手臂：IK + 写入上臂/前臂的局部四元数。 */
  _solveArm(side, chestQ, targetW, poleW, outForeQ) {
    const t = this._t, J = this._j, T = this.T, s = this.look.height;
    J['upper' + side].getWorldPosition(t.d);
    solve2(t.d, targetW, UPPER * s, FORE * s, poleW, t.i, t.f);
    t.g.subVectors(t.i, t.d).normalize();
    t.h.subVectors(t.f, t.i).normalize();
    quatFromDown(T, t.q4, t.g, poleW);
    quatFromDown(T, outForeQ, t.h, poleW);
    J['upper' + side].quaternion.copy(t.q5.copy(chestQ).invert()).multiply(t.q4);
    J['fore' + side].quaternion.copy(t.q5.copy(t.q4).invert()).multiply(outForeQ);
  }
  /** 手腕世界朝向 → 局部。 */
  _handQuat(side, worldQ) {
    const t = this._t, J = this._j;
    J['fore' + side].updateWorldMatrix(true, false);
    J['fore' + side].getWorldQuaternion(t.q5);
    J['hand' + side].quaternion.copy(t.q5.invert()).multiply(worldQ);
  }

  // ───────────────────────────── 武器 ─────────────────────────────
  _mountWeapon(id) {
    const T = this.T, J = this._j;
    if (this._weapon) {
      J.handR.remove(this._weapon.group);
      this._weapon.group.position.set(0, 0, 0);
      this._weapon.group.quaternion.identity();
    }
    const W = instantiateWeapon(id, { lod: 1 });
    W._magBase = W.parts.mag ? W.parts.mag.position.clone() : null;
    W._boltBase = W.parts.bolt ? W.parts.bolt.position.clone() : null;
    W.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
    J.handR.add(W.group);
    this._weapon = W;
    this._weaponId = id;
  }

  // ───────────────────────────── 受击 ─────────────────────────────
  /** 受击反应：part 为 'head'|'chest'|'stomach'|'armL'|'armR'|'legL'|'legR'，dir 为子弹方向（世界）。 */
  hit(part, dir, strength = 1) {
    if (this._dead) return;
    const s = clamp(strength, 0.15, 2.5);
    const d = this._localDir(dir);
    const dz = Math.abs(d.z) < 0.25 ? (d.z >= 0 ? 0.6 : -0.6) : d.z;   // 纯横向时给一点前后分量
    const H = this._hit;
    switch (part) {
      case 'head':
        H.headX.kick(7.5 * s * dz); H.headY.kick(-5 * s * d.x); H.headZ.kick(-5 * s * d.x);
        H.chestX.kick(1.5 * s * dz);
        break;
      case 'chest':
        H.chestX.kick(5.5 * s * dz); H.chestY.kick(-6.5 * s * d.x); H.spineX.kick(1.5 * s * dz);
        H.headX.kick(3 * s * dz);
        break;
      case 'stomach':
        H.spineX.kick(-7 * s * dz); H.chestX.kick(-2.5 * s * dz); H.headX.kick(-3 * s * dz);
        break;
      case 'armL': case 'arm':
        H.armL.kick(d.x * 3 * s, 1.5 * s, dz * 3 * s); H.chestY.kick(5 * s); H.chestX.kick(1.5 * s * dz);
        break;
      case 'armR':
        H.armR.kick(d.x * 3 * s, 1.5 * s, dz * 3 * s); H.chestY.kick(-5 * s); H.chestX.kick(1.5 * s * dz);
        break;
      case 'legL': case 'leg':
        H.legL.kick(d.x * 3.5 * s, 0, dz * 3 * s); H.spineX.kick(-2 * s * dz);
        break;
      case 'legR':
        H.legR.kick(d.x * 3.5 * s, 0, dz * 3 * s); H.spineX.kick(-2 * s * dz);
        break;
      default:
        H.chestX.kick(3 * s * dz);
    }
  }
  _localDir(dir) {
    const yaw = this._root.rotation.y, c = Math.cos(yaw), s = Math.sin(yaw);
    if (!dir) return { x: 0, y: 0, z: 1 };
    const l = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const x = dir.x / l, z = dir.z / l;
    return { x: x * c - z * s, y: (dir.y || 0) / l, z: -x * s - z * c };
  }

  // ───────────────────────────── 死亡 ─────────────────────────────
  /** 死亡：启动程序化倒地。返回倒地总时长（秒）。之后 update 继续推进倒地动画直到静止。 */
  die(dir, part) {
    if (this._dead) return this._death ? this._death.dur : 1.4;
    const r = makeRng((this.seed ^ ((this._time * 1000) | 0)) >>> 0);
    const d = this._localDir(dir);
    // 倒地方向 = 子弹飞行方向；从背后打 → 向前倒
    let fx = d.x, fz = d.z;
    if (Math.hypot(fx, fz) < 0.2) { const a = r.range(0, TAU); fx = Math.sin(a); fz = Math.cos(a); }
    // 侧向为主时偏向侧倒
    const l = Math.hypot(fx, fz); fx /= l; fz /= l;
    const head = part === 'head';
    const dur = 1.2 + 0.6 * r();
    this._dead = true;
    this._tag.visible = false;
    // 武器脱手
    const root = this._root, W = this._weapon;
    this._dropped = null;
    if (W) {
      root.updateMatrixWorld(true);
      root.attach(W.group);
      this._dropped = {
        vx: fx * r.range(0.6, 1.4) + r.range(-0.4, 0.4), vy: r.range(1.2, 2.6), vz: fz * r.range(0.6, 1.4) + r.range(-0.4, 0.4),
        wx: r.range(-6, 6), wy: r.range(-4, 4), wz: r.range(-6, 6), rest: false, bounce: 0,
      };
      this._droppedWeapon = W;
      this._weapon = null;
    }
    this._death = {
      t: 0, dur,
      fx, fz,
      // 各阶段时长（归一化）
      tStagger: 0.14, tKnee0: 0.08, tKnee1: 0.46, tFall0: 0.26, tFall1: 0.8, tArm0: 0.3, tArm1: 0.86, tBounce: 0.93,
      twist: clamp(-d.x * 0.7, -0.6, 0.6) + r.range(-0.2, 0.2),
      roll: r.range(-0.4, 0.4),
      kneeL: r.range(0.05, 0.75), kneeR: r.range(0.05, 0.75),
      kneeMid: r.range(0.75, 1.0),
      legSpread: r.range(0.08, 0.3),
      armL: [r.range(-0.6, 1.3), r.range(0.4, 1.9), r.range(0.1, 1.1)],
      armR: [r.range(-0.6, 1.3), r.range(0.4, 1.9), r.range(0.1, 1.1)],
      foreL: r.range(0.1, 1.1), foreR: r.range(0.1, 1.1),
      headYaw: r.range(-0.9, 0.9), headPitch: r.range(-0.3, 0.3),
      spineBend: r.range(-0.12, 0.18),
      head: head ? 1 : 0,
      side: fx,
    };
    return dur;
  }

  _updateDeath(dt, actor) {
    const T = this.T, t = this._t, J = this._j, D = this._death, root = this._root;
    D.t += dt;
    const p = clamp01(D.t / D.dur);
    const rootQ = root.quaternion;
    // 阶段进度
    const stagger = ease.outCubic(seg(p, 0, D.tStagger));
    const knee = ease.inOutQuad(seg(p, D.tKnee0, D.tKnee1));
    const fall = seg(p, D.tFall0, D.tFall1);
    // 重力加速的倒下角：t^2.2，到 90° 触地
    let theta = (0.09 * stagger + 0.2 * knee + 0.71 * Math.pow(fall, 2.2)) * (PI / 2);
    // 落地震一下：回弹 5° 再落回
    if (p > D.tFall1) {
      const u = seg(p, D.tFall1, D.tBounce);
      theta -= Math.sin(u * PI) * 0.085 * (1 - u * 0.3);
    }
    const armT = ease.outCubic(seg(p, D.tArm0, D.tArm1));
    const settle = ease.inOutCubic(seg(p, 0.86, 1));

    // 身体整体绕脚（root 原点）沿倒地方向转
    const ax = D.fz, az = -D.fx;
    t.q.setFromAxisAngle(t.a.set(ax, 0, az), theta);
    // 落地后的侧滚 + 失衡期的扭转
    const roll = D.roll * (0.25 * stagger + 0.75 * ease.inOutCubic(seg(p, 0.5, 0.95)));
    const twist = D.twist * stagger * (1 - 0.6 * settle);
    const hipH = (BODY.hipY + HIP_J) * Math.cos(theta) * (1 - 0.42 * knee * (1 - seg(p, D.tFall0, D.tFall1) * 0.75));
    t.b.set(0, hipH, 0).applyQuaternion(t.q);
    J.hips.position.copy(t.b);
    t.eu.set(0, twist * 0.5, roll * 0.4, 'YXZ');
    J.hips.quaternion.copy(t.q).multiply(t.q2.setFromEuler(t.eu));

    // 脊柱：失衡时反向弓起，倒下过程中逐渐挺直
    const bend = (D.spineBend - 0.22 * (D.fz > 0 ? 1 : -1) * stagger) * (1 - settle) + D.spineBend * settle;
    t.eu.set(bend * 0.5 + 0.12 * knee * (1 - seg(p, 0.5, 0.9)), twist * 0.5, roll * 0.3, 'YXZ');
    J.spine.quaternion.setFromEuler(t.eu);
    t.eu.set(bend * 0.5, twist * 0.5 + D.headYaw * 0.2 * armT, roll * 0.3, 'YXZ');
    J.chest.quaternion.setFromEuler(t.eu);
    J.chest.position.y = 0.27;
    J.chest.scale.set(1, 1, 1);
    t.eu.set(D.headPitch * 0.4 + (D.head ? -0.35 : 0.15) * stagger * (1 - settle), D.headYaw * 0.5 * armT, 0, 'YXZ');
    J.neck.quaternion.setFromEuler(t.eu);
    t.eu.set(D.headPitch * 0.6, D.headYaw * 0.5 * armT, roll * 0.5, 'YXZ');
    J.head.quaternion.setFromEuler(t.eu);
    J.head.position.set(0, 0.1, 0);

    // 腿：FK。屈膝 → 落地后一腿伸直一腿蜷起
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? -1 : 1;
      const kEnd = s === 'L' ? D.kneeL : D.kneeR;
      const k = lerp(D.kneeMid * knee, kEnd, ease.inOutCubic(seg(p, D.tFall0 + 0.1, D.tFall1 + 0.08)));
      const spread = D.legSpread * armT * sg;
      // 大腿相对髋：屈膝时向前抬（倒地时朝上的方向），外展
      t.eu.set(0.95 * k, 0, spread, 'YXZ');
      J['thigh' + s].quaternion.setFromEuler(t.eu);
      t.eu.set(-1.5 * k, 0, 0, 'YXZ');
      J['shin' + s].quaternion.setFromEuler(t.eu);
      t.eu.set(0.5 * k - 0.3 * settle, sg * 0.35 * settle, 0, 'YXZ');
      J['foot' + s].quaternion.setFromEuler(t.eu);
    }
    // 手臂：惯性滞后 → 甩开
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? -1 : 1;
      const A = s === 'L' ? D.armL : D.armR;
      const fore = s === 'L' ? D.foreL : D.foreR;
      const lag = Math.sin(seg(p, 0, 0.55) * PI) * (D.fz > 0 ? 0.9 : -0.7);
      t.eu.set(lerp(lag, A[0], armT) + (D.fz > 0 ? 0 : -0.5) * (1 - armT), 0, sg * lerp(0.25, A[1], armT), 'YXZ');
      J['upper' + s].quaternion.setFromEuler(t.eu);
      t.eu.set(lerp(0.9, fore, armT), 0, 0, 'YXZ');
      J['fore' + s].quaternion.setFromEuler(t.eu);
      t.eu.set(0.3, 0, 0, 'YXZ');
      J['hand' + s].quaternion.setFromEuler(t.eu);
    }

    root.updateMatrixWorld(true);
    // 地面约束：把最低的关节顶到地面以上（不穿地）
    const ground = actor.pos.y;
    let minD = 0;
    const pe = root.matrixWorld.elements;
    for (const [b, r] of this._probes) {
      const d = b.matrixWorld.elements[13] - ground - r * this.look.height;
      if (d < minD) minD = d;
    }
    if (minD < 0) { root.position.y -= minD; pe[13] -= minD; root.updateMatrixWorld(true); }

    // 脱手的武器：抛物线 + 落地弹一下 + 静止（root 局部空间）
    const Dr = this._dropped;
    if (Dr && this._droppedWeapon) {
      const g = this._droppedWeapon.group;
      if (!Dr.rest) {
        Dr.vy -= 12 * dt;
        g.position.x += Dr.vx * dt; g.position.y += Dr.vy * dt; g.position.z += Dr.vz * dt;
        g.rotation.x += Dr.wx * dt; g.rotation.y += Dr.wy * dt; g.rotation.z += Dr.wz * dt;
        const floor = 0.045;
        if (g.position.y <= floor) {
          g.position.y = floor;
          Dr.bounce++;
          if (Dr.bounce >= 2 || Math.abs(Dr.vy) < 1.2) {
            Dr.rest = true;
            // 平躺：枪身绕 Z 转 90°
            t.eu.setFromQuaternion(g.quaternion, 'YXZ');
            g.rotation.set(0, t.eu.y, PI / 2 * (t.eu.y > 0 ? 1 : -1), 'YXZ');
          } else {
            Dr.vy = -Dr.vy * 0.32; Dr.vx *= 0.5; Dr.vz *= 0.5;
            Dr.wx *= 0.4; Dr.wy *= 0.4; Dr.wz *= 0.4;
          }
        }
      }
    }
  }

  // ───────────────────────────── 复位 / 释放 ─────────────────────────────
  /** 复活/回合重置：立刻回到站立姿态。 */
  reset() {
    const T = this.T, J = this._j;
    this._dead = false;
    this._death = null;
    this._tag.visible = false;
    this._root.position.y = 0;
    for (const k in this._hit) this._hit[k].set(0, 0, 0);
    for (const k in this._rec) this._rec[k].set(0);
    this._wpn.set(0, 0, 0);
    this._air.set(0);
    this._headYaw = 0; this._headPitch = 0;
    this._swapT = 1; this._swapDown = 0; this._pendingWeapon = null;
    this._lastFiringT = 10;
    // 武器回到右手
    if (this._droppedWeapon) { this._root.remove(this._droppedWeapon.group); this._droppedWeapon = null; this._dropped = null; }
    const id = this._pendingWeapon || this._weaponId;
    this._weapon = null;
    this._weaponId = null;
    this._pendingWeapon = null;
    this._swapT = 1;
    if (id) this._mountWeapon(id);
    J.chest.position.y = 0.27;
    J.chest.scale.set(1, 1, 1);
    J.head.position.set(0, 0.1, 0);
  }

  dispose() {
    const root = this._root;
    if (root.parent) root.parent.remove(root);
    root.traverse((o) => {
      if (o.isMesh && o.geometry && !o.geometry.userData.shared) {
        // 武器几何是共享缓存，不释放
        if (!(o.name && o.name.includes(':'))) o.geometry.dispose();
      }
    });
    for (const k in this._mats) this._mats[k].dispose();
    if (this._tag) { this._tag.material.map.dispose(); this._tag.material.dispose(); }
    this._weapon = null;
  }
}

function copyTo(out, v) {
  if (!out) return { x: v.x, y: v.y, z: v.z };
  if (typeof out.set === 'function') out.set(v.x, v.y, v.z);
  else { out.x = v.x; out.y = v.y; out.z = v.z; }
  return out;
}
function smoothDown(x) { const t = clamp01(x); return t * t * (3 - 2 * t); }
const _zero = { x: 0, y: 0, z: 0 };
