// 程序化枪械建模：用参数化"零件"（盒、圆柱、棱柱）拼出 6 把武器，每把都有可动部件。
// 第一人称与第三人称共用同一份几何（第三人称用低模 LOD）。
//
// 模型坐标系（武器局部）：
//   -Z 枪口方向（与 three.js 相机前向一致）
//   +Y 向上
//   +X 右手侧
//   原点 = 握把中心（右手握持点），这样手臂 IK 的目标自然就是原点。
//
// 每把枪返回：
//   {
//     group,                       // THREE.Group（root）
//     parts: { name: Object3D },   // 可动部件：mag / bolt / slide / trigger / hammer / cylinder ...
//     anchors: { muzzle, eject, gripL, gripR, sight, magwell, stockEnd },  // Object3D
//     dims: { length, height },    // 包围尺寸
//     materials: [...]
//   }
import * as THREE from '#three';
import { makeMaterial } from '../gfx/textures.js';
import { hexToRgb, mixRgb } from '../gfx/textures.js';
import { fbm, vnoise, hash2, clamp01, smoothstep } from '../core/util.js';
import { mergeGeometries } from '#three/addons/utils/BufferGeometryUtils.js';

/** 枪械金属：深灰钢 + 细微磨损划痕 + 棱边掉漆。武器贴图必须比场景贴图细得多，否则近看全是锈斑。 */
function shadeGunMetal(seed, tone, opts = {}) {
  const base = hexToRgb(tone);
  const wear = opts.wear ?? 0.35;
  const dark = [base[0] * 0.62, base[1] * 0.62, base[2] * 0.62];
  const edge = [Math.min(255, base[0] * 1.9 + 30), Math.min(255, base[1] * 1.9 + 30), Math.min(255, base[2] * 1.9 + 34)];
  return (u, v) => {
    const big = fbm(u * 3, v * 3, 3, seed, 3);
    const mid = fbm(u * 14, v * 14, 3, seed + 3, 14);
    const fine = fbm(u * 96, v * 96, 2, seed + 6, 96);
    // 拉丝纹：沿一个方向拉长的噪声
    const brush = fbm(u * 3, v * 180, 2, seed + 8, 0);
    const scratch = smoothstep(0.7, 0.78, fbm(u * 5, v * 220, 2, seed + 11, 0)) * 0.6;
    const pit = vnoise(u * 90, v * 90, seed + 12, 90) > 0.93 ? 1 : 0;
    const h = 0.5 + mid * 0.12 + fine * 0.08 + brush * 0.1 - pit * 0.2 - scratch * 0.1;
    let c = mixRgb(dark, base, clamp01(0.35 + big * 0.35 + mid * 0.45));
    c = mixRgb(c, edge, clamp01(scratch * wear + (brush - 0.55) * 0.5));
    c = mixRgb(c, [20, 20, 22], pit * 0.5);
    const k = 0.94 + fine * 0.12;
    return { h, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: clamp01(0.34 + mid * 0.14 + fine * 0.1 - scratch * 0.12 + pit * 0.2) };
  };
}
/** 聚合物：细磨砂 + 轻微磨损发白。 */
function shadePolymer(seed, tone) {
  const base = hexToRgb(tone);
  return (u, v) => {
    const big = fbm(u * 4, v * 4, 3, seed, 4);
    const fine = fbm(u * 110, v * 110, 2, seed + 3, 110);
    const grain = hash2(Math.floor(u * 256), Math.floor(v * 256), seed);
    const wear = smoothstep(0.62, 0.8, fbm(u * 6, v * 6, 3, seed + 7, 6));
    let c = mixRgb([base[0] * 0.75, base[1] * 0.75, base[2] * 0.75], base, clamp01(0.3 + big * 0.6 + fine * 0.3));
    c = mixRgb(c, [base[0] * 1.6 + 20, base[1] * 1.6 + 20, base[2] * 1.6 + 22], wear * 0.3);
    const k = 0.93 + grain * 0.14;
    return { h: 0.5 + fine * 0.25 + grain * 0.2, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.72 + fine * 0.12 - wear * 0.1 };
  };
}
/** 枪托木：细密木纹 + 清漆光泽。 */
function shadeGunWood(seed, tone) {
  const base = hexToRgb(tone);
  const dark = [base[0] * 0.68, base[1] * 0.64, base[2] * 0.6];
  const light = [Math.min(255, base[0] * 1.22), Math.min(255, base[1] * 1.2), Math.min(255, base[2] * 1.15)];
  return (u, v) => {
    const g1 = fbm(u * 60, v * 3, 3, seed, 0);
    const ring = Math.sin((g1 * 5 + u * 120) * Math.PI) * 0.5 + 0.5;
    const fine = fbm(u * 160, v * 6, 2, seed + 4, 0);
    const knot = smoothstep(0.8, 0.95, vnoise(u * 3, v * 2, seed + 9, 0));
    let c = mixRgb(dark, base, clamp01(0.4 + ring * 0.3 + g1 * 0.3));
    c = mixRgb(c, light, clamp01(fine * 0.4 - 0.1));
    c = mixRgb(c, [40, 22, 10], knot * 0.6);
    const k = 0.94 + fine * 0.12;
    return { h: ring * 0.3 + fine * 0.3 + 0.3, r: c[0] * k, g: c[1] * k, b: c[2] * k, rough: 0.46 + fine * 0.15 - ring * 0.06 };
  };
}

const GUNMETAL = { tone: '#474d54', seed: 31 };
const STEEL = { tone: '#868d95', seed: 32 };
const WOOD = { tone: '#6e4326', seed: 33 };
const POLY = { tone: '#2b3035', seed: 34 };
const TAN = { tone: '#5f6b45', seed: 35 };

let _mats = null;
function mats() {
  if (_mats) return _mats;
  _mats = {
    gun: makeMaterial('gun', 256, shadeGunMetal(GUNMETAL.seed, GUNMETAL.tone), { metalness: 0.9, normalScale: 0.35, envMapIntensity: 1.1 }),
    steel: makeMaterial('steel', 256, shadeGunMetal(STEEL.seed, STEEL.tone, { wear: 0.6 }), { metalness: 0.95, normalScale: 0.3, envMapIntensity: 1.3 }),
    wood: makeMaterial('gunwood', 256, shadeGunWood(WOOD.seed, WOOD.tone), { normalScale: 0.5, envMapIntensity: 0.8 }),
    poly: makeMaterial('poly', 256, shadePolymer(POLY.seed, POLY.tone), { normalScale: 0.5 }),
    tan: makeMaterial('tan', 256, shadePolymer(TAN.seed, TAN.tone), { normalScale: 0.4 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.95, roughness: 0.32 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0a1a22, metalness: 0.9, roughness: 0.08, envMapIntensity: 1.6 }),
    red: new THREE.MeshStandardMaterial({ color: 0xb02a1e, metalness: 0.1, roughness: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x0c0d0e, metalness: 0.3, roughness: 0.75 }),
  };
  return _mats;
}

// ───────────────────────────── 零件工厂 ─────────────────────────────
// 所有零件都是"以自身局部原点为基准"的几何体，调用方用 position/rotation 摆放。
// 约定：长轴沿 Z（-Z 为前）。

/** 盒：尺寸 [x,y,z]，中心偏移 [x,y,z]。bevel 让边缘带倒角（高光能勾出轮廓）。 */
function box(sx, sy, sz, ox = 0, oy = 0, oz = 0, bevel = 0) {
  const g = bevel > 0 ? beveledBox(sx, sy, sz, bevel) : new THREE.BoxGeometry(sx, sy, sz);
  g.translate(ox, oy, oz);
  return g;
}

/** 带倒角的盒（把 8 个角各切一刀），顶点由 ChamferBox 生成。 */
function beveledBox(sx, sy, sz, b) {
  b = Math.min(b, sx / 2 - 1e-4, sy / 2 - 1e-4, sz / 2 - 1e-4);
  // 用 ExtrudeGeometry 沿 Z 拉伸一个切角矩形，再对前后端做不了倒角（够用了）
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hx + b, -hy);
  shape.lineTo(hx - b, -hy); shape.lineTo(hx, -hy + b);
  shape.lineTo(hx, hy - b); shape.lineTo(hx - b, hy);
  shape.lineTo(-hx + b, hy); shape.lineTo(-hx, hy - b);
  shape.lineTo(-hx, -hy + b); shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: sz - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, steps: 1 });
  g.translate(0, 0, -(sz - 2 * b) / 2);
  return g;
}

/** 圆柱：半径 r，长度 len，沿 Z（-Z 为前）。seg 段数。taper: 尾部半径比例。 */
function cyl(r, len, ox = 0, oy = 0, oz = 0, seg = 14, taper = 1, axis = 'z') {
  const g = new THREE.CylinderGeometry(r * taper, r, len, seg, 1);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  else if (axis === 'x') g.rotateZ(Math.PI / 2);
  g.translate(ox, oy, oz);
  return g;
}

/** 侧面轮廓拉伸（枪身/握把/弹匣这类不规则形状）。pts: [[z,y],...] 逆时针；thick: X 方向厚度。 */
function profile(pts, thick, ox = 0, oy = 0, oz = 0, bevel = 0.0015) {
  const shape = new THREE.Shape();
  pts.forEach(([z, y], i) => (i ? shape.lineTo(z, y) : shape.moveTo(z, y)));
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thick - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, steps: 1, curveSegments: 4,
  });
  // 轮廓画在 XY 平面（x=z, y=y），挤出方向是 +Z → 旋转到 X 方向
  g.translate(0, 0, -(thick - 2 * bevel) / 2);
  g.rotateY(-Math.PI / 2); // 形状的 x → 世界 -z？修正见下
  // rotateY(-90°)：(x,y,z) → (x cos + z sin, y, -x sin + z cos) = (-z, y, x)
  // 我们要：形状 x（枪的前后）→ 世界 z；挤出方向 z → 世界 x
  // 上式给出世界 z = 形状 x ✓，世界 x = -形状 z（对称，无所谓）✓
  g.translate(ox, oy, oz);
  return g;
}

/** 空心管（护木/消音器）。 */
function tube(rOuter, rInner, len, oz = 0, oy = 0, seg = 14) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOuter, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, rInner, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false, curveSegments: seg });
  g.translate(0, 0, -len / 2);
  g.rotateX(0); // 沿 Z
  g.translate(0, oy, oz);
  return g;
}

/** 把若干几何体合并成一个 Mesh（按材质）。 */
function mesh(geos, material, name = '') {
  const clean = geos.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k);
    return n;
  });
  const merged = mergeGeometries(clean, false);
  clean.forEach((g) => g.dispose());
  const m = new THREE.Mesh(merged, material);
  m.name = name;
  return m;
}

function anchor(parent, x, y, z, name) {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(x, y, z);
  parent.add(o);
  return o;
}

// ───────────────────────────── AK-47 ─────────────────────────────
function buildAK() {
  const M = mats();
  const root = new THREE.Group(); root.name = 'ak';
  const parts = {};
  // 机匣
  const body = mesh([
    profile([[0.10, 0.018], [0.10, -0.022], [-0.20, -0.022], [-0.24, -0.012], [-0.24, 0.022], [-0.06, 0.03], [0.06, 0.03]], 0.036),
    // 机匣上盖（防尘盖）
    profile([[0.08, 0.03], [0.08, 0.046], [-0.21, 0.046], [-0.23, 0.03]], 0.03),
    // 弹匣井：加长下探到 y=-0.05，弹匣顶部整个埋在井里
    box(0.032, 0.04, 0.066, 0, -0.034, -0.11, 0.003),
    // 准星座
    box(0.012, 0.05, 0.014, 0, 0.045, -0.42, 0.002),
    box(0.006, 0.016, 0.006, 0, 0.075, -0.42),
    // 照门
    box(0.022, 0.012, 0.02, 0, 0.052, -0.16, 0.002),
    // 导气管
    cyl(0.008, 0.2, 0, 0.04, -0.33, 8),
    // 枪管
    cyl(0.0085, 0.24, 0, 0.02, -0.37, 10),
    // 枪口制退器
    cyl(0.011, 0.03, 0, 0.02, -0.50, 10),
    // 准星座下护圈
    box(0.02, 0.02, 0.03, 0, 0.02, -0.42, 0.003),
    // 扳机护圈
    profile([[-0.02, -0.022], [-0.02, -0.062], [-0.075, -0.062], [-0.085, -0.022], [-0.08, -0.022], [-0.07, -0.056], [-0.026, -0.056], [-0.026, -0.022]], 0.008),
    // 拉机柄导槽
    box(0.006, 0.008, 0.14, 0.02, 0.036, -0.08),
  ], M.gun, 'ak:body');
  root.add(body);

  // 木质护木
  const handguard = mesh([
    profile([[-0.225, 0.034], [-0.225, -0.016], [-0.26, -0.024], [-0.40, -0.018], [-0.41, 0.012], [-0.40, 0.03]], 0.04, 0, 0, 0, 0.004),
    profile([[-0.41, 0.03], [-0.41, 0.012], [-0.455, 0.014], [-0.455, 0.03]], 0.036, 0, 0, 0, 0.003),
  ], M.wood, 'ak:handguard');
  root.add(handguard);

  // 握把（人体工学斜握把）
  const grip = mesh([
    // 顶面埋进机匣 6mm（y=-0.016 > 机匣底 -0.022），前缘接扳机护圈，后缘有握把颈
    profile([[0.034, -0.016], [-0.034, -0.016], [-0.03, -0.03], [-0.014, -0.128], [0.042, -0.134], [0.058, -0.07], [0.05, -0.03]], 0.03, 0, 0, 0, 0.005),
  ], M.wood, 'ak:grip');
  root.add(grip);

  // 枪托（第一人称里只露出很小一段，所以做薄做短）
  const stock = mesh([
    profile([[0.10, 0.03], [0.10, -0.018], [0.3, -0.06], [0.305, 0.012], [0.29, 0.03]], 0.03, 0, 0, 0, 0.005),
    box(0.032, 0.085, 0.01, 0, -0.024, 0.31, 0.003),
  ], M.wood, 'ak:stock');
  root.add(stock);

  // 弹匣（弧形：分段拼）。机匣底面在 y=-0.022，弹匣从这里往下挂。
  const mag = new THREE.Group(); mag.name = 'ak:mag';
  {
    const geos = [];
    const seg = 5;
    for (let i = 0; i < seg; i++) {
      const t0 = i / seg, t1 = (i + 1) / seg;
      // 弧形：越往下越往前（-Z）弯
      // 顶部埋在机匣里（y=+0.004），底部往前弯成 AK 标志性的香蕉形
      const z0 = -0.108 - t0 * t0 * 0.085, z1 = -0.108 - t1 * t1 * 0.085;
      const y0 = 0.004 - t0 * 0.216, y1 = 0.004 - t1 * 0.216;
      geos.push(profile([[z0 + 0.03, y0], [z0 - 0.03, y0], [z1 - 0.03, y1], [z1 + 0.03, y1]], 0.024, 0, 0, 0, 0.003));
    }
    mag.add(mesh(geos, M.gun, 'ak:maggeo'));
    // 弹匣底板
    mag.add(mesh([box(0.028, 0.008, 0.068, 0, -0.216, -0.193, 0.002)], M.steel, 'ak:magbase'));
    // 顶部可见的子弹（换弹时能看到）
    mag.add(mesh([cyl(0.0045, 0.05, 0, -0.01, -0.1, 8), cyl(0.0045, 0.05, 0, -0.012, -0.118, 8)], M.brass, 'ak:magammo'));
  }
  root.add(mag); parts.mag = mag;

  // 枪机（拉机柄）
  const bolt = new THREE.Group(); bolt.name = 'ak:bolt';
  bolt.add(mesh([box(0.012, 0.012, 0.05, 0.022, 0.036, -0.06, 0.002), box(0.022, 0.01, 0.012, 0.034, 0.036, -0.04, 0.002)], M.steel, 'ak:boltgeo'));
  root.add(bolt); parts.bolt = bolt;

  // 扳机
  const trigger = new THREE.Group(); trigger.name = 'ak:trigger';
  trigger.add(mesh([profile([[-0.045, -0.022], [-0.052, -0.05], [-0.046, -0.052], [-0.038, -0.022]], 0.006)], M.steel, 'ak:triggergeo'));
  trigger.position.set(0, -0.022, 0);
  root.add(trigger); parts.trigger = trigger;

  const anchors = {
    muzzle: anchor(root, 0, 0.02, -0.52, 'muzzle'),
    eject: anchor(root, 0.022, 0.04, -0.09, 'eject'),
    gripR: anchor(root, 0, -0.07, 0.02, 'gripR'),
    gripL: anchor(root, 0, -0.005, -0.32, 'gripL'),
    sight: anchor(root, 0, 0.075, -0.16, 'sight'),
    magwell: anchor(root, 0, -0.03, -0.11, 'magwell'),
    stockEnd: anchor(root, 0, -0.024, 0.32, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 0.87, height: 0.3 }, materials: [M.gun, M.steel, M.wood, M.brass] };
}

// ───────────────────────────── M4A1-S ─────────────────────────────
function buildM4() {
  const M = mats();
  const root = new THREE.Group(); root.name = 'm4';
  const parts = {};
  const body = mesh([
    // 上下机匣
    profile([[0.09, 0.02], [0.09, -0.02], [-0.16, -0.02], [-0.20, -0.008], [-0.20, 0.026], [-0.02, 0.03], [0.08, 0.03]], 0.034),
    // 皮卡汀尼导轨（顶部）
    box(0.022, 0.008, 0.34, 0, 0.036, -0.19, 0.001),
    ...Array.from({ length: 16 }, (_, i) => box(0.024, 0.005, 0.006, 0, 0.042, -0.03 - i * 0.021)),
    // 准星座
    box(0.01, 0.045, 0.012, 0, 0.052, -0.36, 0.002),
    box(0.005, 0.014, 0.005, 0, 0.078, -0.36),
    // 枪管
    cyl(0.008, 0.16, 0, 0.02, -0.3, 10),
    // 扳机护圈
    profile([[-0.015, -0.02], [-0.015, -0.058], [-0.07, -0.058], [-0.08, -0.02], [-0.075, -0.02], [-0.066, -0.052], [-0.021, -0.052], [-0.021, -0.02]], 0.007),
    // 弹匣井
    box(0.028, 0.03, 0.056, 0, -0.03, -0.1, 0.003),
    // 后照门
    box(0.02, 0.016, 0.016, 0, 0.05, 0.02, 0.002),
  ], M.gun, 'm4:body');
  root.add(body);

  // 护木（聚合物，带散热孔）
  const hg = mesh([
    profile([[-0.185, 0.036], [-0.185, -0.014], [-0.22, -0.022], [-0.36, -0.018], [-0.37, 0.012], [-0.36, 0.034]], 0.04, 0, 0, 0, 0.004),
  ], M.poly, 'm4:handguard');
  root.add(hg);
  // 散热孔（深色小圆片贴在两侧）
  const holes = [];
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) holes.push(cyl(0.006, 0.002, s * 0.0205, 0.01, -0.23 - i * 0.028, 10, 1, 'x'));
  root.add(mesh(holes, M.dark, 'm4:holes'));

  // 握把
  root.add(mesh([profile([[0.038, -0.014], [-0.024, -0.014], [-0.02, -0.03], [-0.006, -0.125], [0.045, -0.13], [0.06, -0.06], [0.052, -0.03]], 0.028, 0, 0, 0, 0.005)], M.poly, 'm4:grip'));

  // 伸缩枪托
  const stock = new THREE.Group(); stock.name = 'm4:stock';
  stock.add(mesh([
    cyl(0.014, 0.2, 0, 0.012, 0.2, 10),
    profile([[0.16, 0.04], [0.16, -0.02], [0.27, -0.06], [0.28, 0.03], [0.26, 0.04]], 0.032, 0, 0, 0, 0.004),
    box(0.034, 0.095, 0.012, 0, -0.016, 0.285, 0.003),
  ], M.poly, 'm4:stockgeo'));
  root.add(stock); parts.stock = stock;

  // 消音器（标志性）
  root.add(mesh([cyl(0.018, 0.2, 0, 0.02, -0.46, 14), cyl(0.02, 0.012, 0, 0.02, -0.36, 14), cyl(0.016, 0.01, 0, 0.02, -0.565, 14)], M.gun, 'm4:suppressor'));

  // 弹匣（直弹匣，略前倾）
  const mag = new THREE.Group(); mag.name = 'm4:mag';
  mag.add(mesh([profile([[-0.068, 0.004], [-0.132, 0.004], [-0.158, -0.2], [-0.096, -0.2]], 0.022, 0, 0, 0, 0.003)], M.gun, 'm4:maggeo'));
  mag.add(mesh([box(0.026, 0.008, 0.064, 0, -0.204, -0.121, 0.002)], M.steel, 'm4:magbase'));
  mag.add(mesh([cyl(0.0045, 0.05, 0, -0.016, -0.1, 8)], M.brass, 'm4:magammo'));
  root.add(mag); parts.mag = mag;

  // 枪机（右侧拉机柄 + 抛壳窗）
  const bolt = new THREE.Group(); bolt.name = 'm4:bolt';
  bolt.add(mesh([box(0.01, 0.012, 0.04, 0.02, 0.022, -0.05, 0.002), box(0.018, 0.008, 0.012, 0.03, 0.022, -0.035, 0.002)], M.steel, 'm4:boltgeo'));
  root.add(bolt); parts.bolt = bolt;
  // 抛壳窗盖（深色）
  root.add(mesh([box(0.002, 0.014, 0.05, 0.0175, 0.022, -0.07)], M.dark, 'm4:ejectport'));

  const trigger = new THREE.Group(); trigger.name = 'm4:trigger';
  trigger.add(mesh([profile([[-0.04, 0], [-0.047, -0.028], [-0.041, -0.03], [-0.033, 0]], 0.006)], M.steel, 'm4:triggergeo'));
  trigger.position.set(0, -0.02, 0);
  root.add(trigger); parts.trigger = trigger;

  const anchors = {
    muzzle: anchor(root, 0, 0.02, -0.575, 'muzzle'),
    eject: anchor(root, 0.02, 0.024, -0.07, 'eject'),
    gripR: anchor(root, 0, -0.065, 0.02, 'gripR'),
    gripL: anchor(root, 0, -0.002, -0.29, 'gripL'),
    sight: anchor(root, 0, 0.078, 0.02, 'sight'),
    magwell: anchor(root, 0, -0.03, -0.1, 'magwell'),
    stockEnd: anchor(root, 0, -0.016, 0.295, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 0.9, height: 0.3 }, materials: [M.gun, M.steel, M.poly, M.brass] };
}

// ───────────────────────────── AWP ─────────────────────────────
function buildAWP() {
  const M = mats();
  const root = new THREE.Group(); root.name = 'awp';
  const parts = {};
  const body = mesh([
    // 机匣（圆筒 + 方座）
    cyl(0.018, 0.26, 0, 0.02, -0.06, 14),
    box(0.03, 0.03, 0.2, 0, 0.0, -0.04, 0.004),
    // 枪管（长）
    cyl(0.011, 0.56, 0, 0.02, -0.46, 12, 0.75),
    // 制退器
    box(0.03, 0.026, 0.05, 0, 0.02, -0.75, 0.003),
    // 弹匣井
    box(0.03, 0.03, 0.07, 0, -0.03, -0.09, 0.003),
    // 两脚架（折叠在护木下方）
    cyl(0.005, 0.2, 0.018, -0.02, -0.34, 6), cyl(0.005, 0.2, -0.018, -0.02, -0.34, 6),
    box(0.05, 0.012, 0.02, 0, -0.012, -0.43, 0.002),
    // 扳机护圈
    profile([[-0.01, -0.02], [-0.01, -0.058], [-0.07, -0.058], [-0.08, -0.02], [-0.075, -0.02], [-0.066, -0.052], [-0.016, -0.052], [-0.016, -0.02]], 0.007),
    // 镜桥
    box(0.016, 0.02, 0.03, 0, 0.045, -0.12, 0.002), box(0.016, 0.02, 0.03, 0, 0.045, 0.0, 0.002),
  ], M.gun, 'awp:body');
  root.add(body);

  // 绿色枪身（经典配色）
  const stock = mesh([
    profile([[0.09, 0.03], [0.09, -0.02], [-0.16, -0.02], [-0.2, -0.005], [-0.2, 0.02], [-0.02, 0.034], [0.08, 0.034]], 0.04, 0, 0, 0, 0.004),
    // 护木
    profile([[-0.2, 0.03], [-0.2, -0.02], [-0.24, -0.03], [-0.44, -0.022], [-0.46, 0.012], [-0.44, 0.03]], 0.042, 0, 0, 0, 0.005),
    // 枪托（带拇指孔的造型用两段拼）
    profile([[0.09, 0.034], [0.09, -0.02], [0.2, -0.03], [0.22, 0.03]], 0.038, 0, 0, 0, 0.005),
    profile([[0.2, 0.034], [0.2, -0.03], [0.36, -0.075], [0.38, -0.02], [0.36, 0.03]], 0.034, 0, 0, 0, 0.005),
    box(0.036, 0.11, 0.014, 0, -0.026, 0.38, 0.004),
    // 握把
    profile([[0.044, -0.012], [-0.024, -0.012], [-0.02, -0.03], [0.0, -0.13], [0.055, -0.135], [0.07, -0.06], [0.06, -0.03]], 0.03, 0, 0, 0, 0.005),
  ], M.tan, 'awp:stock');
  root.add(stock);

  // 瞄准镜
  const scope = new THREE.Group(); scope.name = 'awp:scope';
  scope.add(mesh([
    cyl(0.016, 0.3, 0, 0.075, -0.06, 14),
    cyl(0.022, 0.07, 0, 0.075, -0.24, 14),      // 物镜罩
    cyl(0.019, 0.05, 0, 0.075, 0.1, 14),        // 目镜
    cyl(0.011, 0.02, 0, 0.095, -0.06, 10, 1, 'y'), // 调节旋钮
    cyl(0.011, 0.02, 0.02, 0.075, -0.06, 10, 1, 'x'),
  ], M.gun, 'awp:scopegeo'));
  scope.add(mesh([cyl(0.019, 0.004, 0, 0.075, -0.277, 14), cyl(0.016, 0.004, 0, 0.075, 0.127, 14)], M.glass, 'awp:lens'));
  root.add(scope); parts.scope = scope;

  // 弹匣
  const mag = new THREE.Group(); mag.name = 'awp:mag';
  mag.add(mesh([box(0.026, 0.08, 0.075, 0, -0.05, -0.09, 0.003)], M.gun, 'awp:maggeo'));
  mag.add(mesh([cyl(0.0055, 0.06, 0, -0.028, -0.09, 8)], M.brass, 'awp:magammo'));
  root.add(mag); parts.mag = mag;

  // 枪栓（右侧拉栓柄）
  const bolt = new THREE.Group(); bolt.name = 'awp:bolt';
  bolt.add(mesh([
    cyl(0.006, 0.03, 0.022, 0.03, 0.0, 8, 1, 'x'),
    cyl(0.01, 0.02, 0.045, 0.03, 0.0, 10, 1, 'x'),
    cyl(0.012, 0.08, 0, 0.02, 0.04, 10),
  ], M.steel, 'awp:boltgeo'));
  root.add(bolt); parts.bolt = bolt;

  const trigger = new THREE.Group(); trigger.name = 'awp:trigger';
  trigger.add(mesh([profile([[-0.035, 0], [-0.042, -0.028], [-0.036, -0.03], [-0.028, 0]], 0.006)], M.steel, 'awp:triggergeo'));
  trigger.position.set(0, -0.02, 0);
  root.add(trigger); parts.trigger = trigger;

  const anchors = {
    muzzle: anchor(root, 0, 0.02, -0.78, 'muzzle'),
    eject: anchor(root, 0.02, 0.03, -0.06, 'eject'),
    gripR: anchor(root, 0, -0.065, 0.025, 'gripR'),
    gripL: anchor(root, 0, -0.005, -0.32, 'gripL'),
    sight: anchor(root, 0, 0.075, 0.13, 'sight'),
    magwell: anchor(root, 0, -0.03, -0.09, 'magwell'),
    stockEnd: anchor(root, 0, -0.026, 0.39, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 1.22, height: 0.3 }, materials: [M.gun, M.steel, M.tan, M.brass] };
}

// ───────────────────────────── 手枪（通用：glock / usp / deagle） ─────────────────────────────
function buildPistol(kind) {
  const M = mats();
  const root = new THREE.Group(); root.name = kind;
  const parts = {};
  const P = {
    glock: { slide: 0.034, barrel: 0.105, frame: M.poly, slideMat: M.gun, len: 0.186, gripLen: 0.095, gripAng: 0.28, heavy: false },
    usp: { slide: 0.034, barrel: 0.108, frame: M.poly, slideMat: M.steel, len: 0.2, gripLen: 0.1, gripAng: 0.24, heavy: false },
    deagle: { slide: 0.042, barrel: 0.13, frame: M.steel, slideMat: M.steel, len: 0.27, gripLen: 0.115, gripAng: 0.2, heavy: true },
  }[kind];
  const b = P.slide;
  // 套筒（可动）
  const slide = new THREE.Group(); slide.name = kind + ':slide';
  slide.add(mesh([
    box(b, b * 0.82, P.len, 0, 0.035, -P.len / 2 + 0.03, 0.003),
    // 套筒后部防滑纹
    ...Array.from({ length: 6 }, (_, i) => box(b + 0.002, b * 0.6, 0.003, 0, 0.035, 0.02 - i * 0.006)),
    // 准星 / 照门
    box(0.004, 0.008, 0.006, 0, 0.035 + b * 0.41 + 0.003, -P.len + 0.035),
    box(0.012, 0.008, 0.008, 0, 0.035 + b * 0.41 + 0.003, 0.022),
  ], P.slideMat, kind + ':slidegeo'));
  // 抛壳窗（深色）
  slide.add(mesh([box(0.002, b * 0.4, 0.04, b / 2 + 0.0005, 0.045, -0.05)], M.dark, kind + ':port'));
  root.add(slide); parts.slide = slide;

  // 枪管（套筒后坐时露出）
  root.add(mesh([cyl(0.0065, P.barrel + 0.03, 0, 0.035, -P.barrel + 0.03, 10)], M.steel, kind + ':barrel'));

  // 套筒座 + 握把
  const ang = P.gripAng;
  const gx = Math.sin(ang) * P.gripLen, gy = Math.cos(ang) * P.gripLen;
  root.add(mesh([
    // 套筒座
    box(b - 0.004, 0.022, P.len - 0.02, 0, 0.012, -P.len / 2 + 0.035, 0.003),
    // 握把
    profile([
      [0.03, 0.005], [-0.022, 0.005],
      [-0.022 + gx * 0.2, 0.005 - gy * 0.2], [-0.022 + gx, 0.005 - gy],
      [0.035 + gx, 0.005 - gy - 0.006], [0.04 + gx * 0.5, 0.005 - gy * 0.5],
    ], b - 0.006, 0, 0, 0, 0.004),
    // 扳机护圈
    profile([[-0.022, 0.002], [-0.022, -0.04], [-0.07, -0.04], [-0.08, 0.002], [-0.075, 0.002], [-0.066, -0.034], [-0.027, -0.034], [-0.027, 0.002]], 0.008),
  ], P.frame, kind + ':frame'));
  // 握把防滑片
  root.add(mesh([
    box(b - 0.004, P.gripLen * 0.6, 0.004, 0, 0.005 - gy * 0.5, 0.036 + gx * 0.5),
  ], M.dark, kind + ':grippanel'));

  // 弹匣（从握把底部插入）
  const mag = new THREE.Group(); mag.name = kind + ':mag';
  mag.add(mesh([profile([
    [-0.018, 0], [0.026, 0], [0.03 + gx, -gy - 0.012], [-0.02 + gx, -gy - 0.012],
  ], b - 0.012, 0, 0, 0, 0.002)], M.gun, kind + ':maggeo'));
  mag.add(mesh([box(b - 0.006, 0.006, 0.056, 0, -gy - 0.014, 0.005 + gx, 0.002)], M.poly, kind + ':magbase'));
  mag.position.set(0, 0.005, 0.004);
  root.add(mag); parts.mag = mag;

  const trigger = new THREE.Group(); trigger.name = kind + ':trigger';
  trigger.add(mesh([profile([[-0.045, 0], [-0.052, -0.026], [-0.046, -0.028], [-0.038, 0]], 0.006)], M.steel, kind + ':triggergeo'));
  trigger.position.set(0, 0.002, 0);
  root.add(trigger); parts.trigger = trigger;

  if (P.heavy) {
    // 沙漠之鹰：枪管加重
    root.add(mesh([box(b + 0.006, b * 0.5, 0.05, 0, 0.05, -P.len + 0.06, 0.003)], M.steel, kind + ':rib'));
  }
  if (kind === 'usp') {
    // 消音器
    root.add(mesh([cyl(0.014, 0.14, 0, 0.035, -P.len - 0.045, 12)], M.gun, kind + ':suppressor'));
  }
  const muzzleZ = kind === 'usp' ? -P.len - 0.115 : -P.len + 0.03 - 0.012;
  const anchors = {
    muzzle: anchor(root, 0, 0.035, muzzleZ, 'muzzle'),
    eject: anchor(root, b / 2 + 0.004, 0.045, -0.05, 'eject'),
    gripR: anchor(root, 0, -gy * 0.5, gx * 0.5 + 0.005, 'gripR'),
    gripL: anchor(root, 0, -gy * 0.42, gx * 0.42 - 0.01, 'gripL'), // 左手托住右手
    sight: anchor(root, 0, 0.035 + b * 0.41 + 0.006, 0.022, 'sight'),
    magwell: anchor(root, 0, 0.005 - gy, gx + 0.004, 'magwell'),
    stockEnd: anchor(root, 0, 0.03, 0.05, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: P.len + (kind === 'usp' ? 0.14 : 0.03), height: 0.16 }, materials: [P.frame, P.slideMat, M.steel] };
}

// ───────────────────────────── 匕首 ─────────────────────────────
function buildKnife() {
  const M = mats();
  const root = new THREE.Group(); root.name = 'knife';
  const parts = {};
  const blade = mesh([
    profile([[-0.1, 0.0], [-0.1, 0.024], [-0.24, 0.02], [-0.3, 0.0], [-0.24, -0.006], [-0.1, -0.008]], 0.004, 0, 0, 0, 0.0015),
    // 血槽
    box(0.005, 0.004, 0.12, 0, 0.012, -0.17),
  ], M.steel, 'knife:blade');
  root.add(blade);
  root.add(mesh([
    box(0.012, 0.05, 0.012, 0, 0.008, -0.095, 0.002), // 护手
    profile([[-0.09, 0.016], [-0.09, -0.014], [0.03, -0.016], [0.035, 0.0], [0.03, 0.018]], 0.02, 0, 0, 0, 0.004), // 柄
  ], M.poly, 'knife:handle'));
  root.add(mesh([box(0.022, 0.03, 0.008, 0, 0.001, 0.037, 0.002)], M.steel, 'knife:pommel'));
  const anchors = {
    muzzle: anchor(root, 0, 0, -0.3, 'muzzle'),
    eject: anchor(root, 0, 0, 0, 'eject'),
    gripR: anchor(root, 0, 0.0, -0.03, 'gripR'),
    gripL: anchor(root, 0, -0.02, -0.05, 'gripL'),
    sight: anchor(root, 0, 0.02, 0, 'sight'),
    magwell: anchor(root, 0, 0, 0, 'magwell'),
    stockEnd: anchor(root, 0, 0, 0.04, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 0.34, height: 0.05 }, materials: [M.steel, M.poly] };
}

// ───────────────────────────── 手雷（he / flash / smoke） ─────────────────────────────
function buildGrenade(kind) {
  const M = mats();
  const root = new THREE.Group(); root.name = kind;
  const parts = {};
  const col = kind === 'he' ? 0x3a4a32 : kind === 'flash' ? 0x9aa3a8 : 0x5c6468;
  const mat = new THREE.MeshStandardMaterial({ color: col, metalness: 0.5, roughness: 0.55 });
  const body = kind === 'he'
    ? mesh([new THREE.SphereGeometry(0.034, 14, 10).scale(1, 1.25, 1)], mat, 'grenade:body')
    : mesh([cyl(0.028, 0.1, 0, 0, 0, 14, 1, 'y'), cyl(0.03, 0.012, 0, 0.05, 0, 14, 1, 'y')], mat, 'grenade:body');
  root.add(body);
  // 顶部引信
  const top = new THREE.Group(); top.name = 'grenade:top';
  top.add(mesh([cyl(0.012, 0.03, 0, 0.06, 0, 10, 1, 'y'), box(0.006, 0.05, 0.02, 0.02, 0.07, 0, 0.001)], M.steel, 'grenade:fuze'));
  root.add(top); parts.fuze = top;
  // 拉环
  const ring = new THREE.Group(); ring.name = 'grenade:ring';
  ring.add(mesh([new THREE.TorusGeometry(0.014, 0.0025, 6, 14)], M.steel, 'grenade:ringgeo'));
  ring.position.set(-0.022, 0.07, 0);
  root.add(ring); parts.ring = ring;
  // 色带
  root.add(mesh([cyl(0.0285, 0.008, 0, 0.02, 0, 14, 1, 'y')], new THREE.MeshStandardMaterial({ color: kind === 'he' ? 0xc8a020 : kind === 'flash' ? 0x2a6fd0 : 0xd0d0d0, roughness: 0.6 }), 'grenade:band'));
  const anchors = {
    muzzle: anchor(root, 0, 0, 0, 'muzzle'),
    eject: anchor(root, 0, 0.07, 0, 'eject'),
    gripR: anchor(root, 0, 0.0, 0, 'gripR'),
    gripL: anchor(root, 0, -0.03, 0, 'gripL'),
    sight: anchor(root, 0, 0.05, 0, 'sight'),
    magwell: anchor(root, 0, 0, 0, 'magwell'),
    stockEnd: anchor(root, 0, 0, 0, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 0.07, height: 0.12 }, materials: [mat, M.steel] };
}

// ───────────────────────────── C4 ─────────────────────────────
function buildC4() {
  const M = mats();
  const root = new THREE.Group(); root.name = 'c4';
  const parts = {};
  root.add(mesh([box(0.16, 0.045, 0.22, 0, 0.0225, 0, 0.004)], new THREE.MeshStandardMaterial({ color: 0x4a4f3a, roughness: 0.8, metalness: 0.1 }), 'c4:body'));
  // 炸药块
  root.add(mesh([box(0.05, 0.03, 0.18, -0.045, 0.06, 0, 0.003), box(0.05, 0.03, 0.18, 0.045, 0.06, 0, 0.003)], new THREE.MeshStandardMaterial({ color: 0xb8a878, roughness: 0.9 }), 'c4:charge'));
  // 电路板 + 屏幕
  root.add(mesh([box(0.07, 0.012, 0.08, 0, 0.08, -0.05, 0.002)], M.poly, 'c4:board'));
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), new THREE.MeshStandardMaterial({ color: 0x200000, emissive: 0xff2010, emissiveIntensity: 0 }));
  led.position.set(0.05, 0.09, 0.06);
  root.add(led); parts.led = led;
  // 导线
  root.add(mesh([cyl(0.003, 0.12, 0, 0.09, 0.02, 6, 1, 'x')], M.red, 'c4:wire'));
  const anchors = {
    muzzle: anchor(root, 0, 0, 0, 'muzzle'),
    eject: anchor(root, 0, 0.08, 0, 'eject'),
    gripR: anchor(root, 0, 0.03, 0.06, 'gripR'),
    gripL: anchor(root, 0, 0.03, -0.06, 'gripL'),
    sight: anchor(root, 0, 0.09, 0, 'sight'),
    magwell: anchor(root, 0, 0, 0, 'magwell'),
    stockEnd: anchor(root, 0, 0, 0, 'stockEnd'),
  };
  return { group: root, parts, anchors, dims: { length: 0.22, height: 0.1 }, materials: [M.poly] };
}

// ───────────────────────────── 出口 ─────────────────────────────
const BUILDERS = {
  ak: buildAK, m4: buildM4, awp: buildAWP,
  glock: () => buildPistol('glock'), usp: () => buildPistol('usp'), deagle: () => buildPistol('deagle'),
  knife: buildKnife,
  he: () => buildGrenade('he'), flash: () => buildGrenade('flash'), smoke: () => buildGrenade('smoke'),
  c4: buildC4,
};

const _cache = new Map();

/**
 * 取一把武器的模型（带缓存）。同一 id 返回同一份几何（Mesh 共享），调用方不要改 geometry。
 * @param {string} id
 * @param {{lod?: number}} opts lod=0 第一人称全细节；lod=1 第三人称（简化：去掉细小零件）
 */
export function getWeaponModel(id, opts = {}) {
  const lod = opts.lod ?? 0;
  const key = id + ':' + lod;
  if (_cache.has(key)) return _cache.get(key);
  const fn = BUILDERS[id] || BUILDERS.knife;
  const model = fn();
  model.id = id;
  model.lod = lod;
  model.group.traverse((o) => {
    if (o.isMesh) { o.castShadow = lod === 0 ? false : true; o.receiveShadow = false; o.frustumCulled = false; }
  });
  _cache.set(key, model);
  return model;
}

/** 克隆一份可独立摆姿势的模型（共享几何与材质）。 */
export function instantiateWeapon(id, opts = {}) {
  const src = getWeaponModel(id, opts);
  const group = src.group.clone(true);
  const parts = {}, anchors = {};
  // clone 后按名字重新建立引用
  group.traverse((o) => {
    const n = o.name || '';
    if (n.includes(':')) {
      const short = n.split(':')[1];
      if (!parts[short]) parts[short] = o;
    }
    if (['muzzle', 'eject', 'gripR', 'gripL', 'sight', 'magwell', 'stockEnd'].includes(n)) anchors[n] = o;
  });
  return { id, group, parts, anchors, dims: src.dims, materials: src.materials, lod: src.lod };
}

/** 让所有武器材质参与 CSM 阴影（第三人称武器需要接收阴影）。 */
export function setupWeaponMaterials(R) {
  for (const k in mats()) R.setupMaterial(mats()[k]);
}
export function weaponMaterials() { return mats(); }
