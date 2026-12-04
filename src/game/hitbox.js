// 命中体：每个角色一组胶囊体（头/胸/腹/左臂/右臂/左腿/右腿），由 Actor 的状态解析算出。
// 逻辑层（Match 弹道结算）用它做射线命中；动画层（humanoid）用同一组胶囊来摆放骨骼，
// 这样"看到的"和"打到的"永远一致。
import { clamp, lerp } from '../core/util.js';

export const PARTS = ['head', 'chest', 'stomach', 'armL', 'armR', 'legL', 'legR'];
/** 部位 → 伤害分类（weapons.damageAt 用）。 */
export const PART_CLASS = { head: 'head', chest: 'chest', stomach: 'stomach', armL: 'arm', armR: 'arm', legL: 'leg', legR: 'leg' };

/** 站立姿态下的身体尺寸（米，脚底为 0）。 */
export const BODY = {
  height: 1.75,
  headY: 1.6, headR: 0.118,
  neckY: 1.47,
  chestTop: 1.44, chestBot: 1.16, chestR: 0.17,
  stomachBot: 0.9, stomachR: 0.155,
  hipY: 0.9, hipX: 0.095,
  kneeY: 0.5, footY: 0.07,
  shoulderY: 1.42, shoulderX: 0.2,
  armR: 0.052, legR: 0.078,
  upperArm: 0.29, foreArm: 0.27,
  thigh: 0.42, shin: 0.43,
};

/**
 * 计算一个 Actor 当前的命中体（世界坐标胶囊）。
 * 结果写入 out（长度 7 的数组，元素 {part, ax,ay,az, bx,by,bz, r}），并返回 out。
 *
 * 姿态来源：位置、朝向 yaw、俯仰 pitch（影响上身倾斜）、下蹲 crouch、步态相位 stepPhase、速度。
 * 手臂按"持枪"姿势摆放：右手握把在胸前偏右，左手托护木在前。
 */
export function computeHitboxes(actor, out = makeHitboxes()) {
  const p = actor.pos, yaw = actor.yaw;
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  // 局部 → 世界：前 = (-sy, 0, -cy)，右 = (cy, 0, -sy)
  const W = (lx, ly, lz, o) => { o.x = p.x + lx * cy - lz * sy; o.y = p.y + ly; o.z = p.z - lx * sy - lz * cy; return o; };

  const c = clamp(actor.crouch || 0, 0, 1);
  // 下蹲时：髋部下降、躯干前倾
  const hipDrop = 0.36 * c;
  const lean = 0.2 * c;                 // 躯干前倾（弧度）
  const hipY = BODY.hipY - hipDrop;
  const torsoLen = BODY.neckY - BODY.hipY;
  // 躯干轴线：从髋沿前倾方向向上
  const tx = -Math.sin(lean), ty = Math.cos(lean);   // 局部 (z 前为负) → 前倾 = 往前
  const P = (t, o) => { // 沿躯干 t(0=髋,1=颈)
    const ly = hipY + ty * torsoLen * t, lz = tx * torsoLen * t;
    return W(0, ly, lz, o);
  };

  // 步态：腿的前后摆动（与动画层同一个相位）
  const stride = (actor.speed2D > 0.3 ? 1 : 0) * lerp(0.12, 0.3, clamp(actor.moveBlend || 0, 0, 1)) * (1 - 0.5 * c);
  const ph = actor.stepPhase || 0;
  const swL = Math.sin(ph) * stride, swR = -Math.sin(ph) * stride;
  const lift = (s) => Math.max(0, Math.cos(ph) * (s > 0 ? 1 : -1)) * 0.1 * (stride > 0 ? 1 : 0);

  const set = (i, part, a, b, r) => {
    const h = out[i];
    h.part = part; h.ax = a.x; h.ay = a.y; h.az = a.z; h.bx = b.x; h.by = b.y; h.bz = b.z; h.r = r;
  };
  const A = _a, B = _b, C = _c, D = _d;

  // 头
  P(1.0, A); W(0, A.y - p.y + 0.13 * ty, tx * 0.13, B);
  set(0, 'head', A, B, BODY.headR);

  // 胸
  P(0.97, A); P(0.66, B);
  set(1, 'chest', A, B, BODY.chestR);

  // 腹
  P(0.6, A); P(0.08, B);
  set(2, 'stomach', A, B, BODY.stomachR);

  // 肩
  P(0.94, A);
  const shY = A.y - p.y, shZ = A.z - p.z;
  // 持枪姿势：右手握把在右肩前下方，左手托护木在更前方
  const aim = 0.35 + 0.65 * clamp(1 - (actor.active?.zoom || 0), 0, 1);
  const pitch = clamp(actor.pitch || 0, -1.2, 1.2);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // 右手：握把
  const gx = 0.1, gy = shY - 0.3 + sp * 0.22, gz = shZ - 0.26 * cp * aim;
  // 左手：护木（更靠前）
  const hx = 0.02, hy = shY - 0.24 + sp * 0.4, hz = shZ - 0.56 * cp * aim;
  // 右臂
  W(BODY.shoulderX, shY, shZ, A); W(gx, gy, gz, B);
  set(3, 'armR', A, B, BODY.armR);
  // 左臂
  W(-BODY.shoulderX, shY, shZ, A); W(hx, hy, hz, B);
  set(4, 'armL', A, B, BODY.armR);

  // 腿：髋 → 脚（单段胶囊，脚的位置带步态摆动）
  const legLen = BODY.hipY - BODY.footY;
  const kneeBend = c; // 下蹲时膝盖前顶
  W(BODY.hipX, hipY, 0, A); W(BODY.hipX * 1.05, BODY.footY + lift(swL) + hipDrop * 0.25, -swL - kneeBend * 0.18, B);
  set(5, 'legL', A, B, BODY.legR);
  W(-BODY.hipX, hipY, 0, A); W(-BODY.hipX * 1.05, BODY.footY + lift(swR) + hipDrop * 0.25, -swR - kneeBend * 0.18, B);
  set(6, 'legR', A, B, BODY.legR);

  // 记录关键点（动画层用）
  out.hipY = hipY; out.lean = lean;
  return out;
}

export function makeHitboxes() {
  const arr = PARTS.map((part) => ({ part, ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, r: 0 }));
  arr.hipY = BODY.hipY; arr.lean = 0;
  return arr;
}

const _a = { x: 0, y: 0, z: 0 }, _b = { x: 0, y: 0, z: 0 }, _c = { x: 0, y: 0, z: 0 }, _d = { x: 0, y: 0, z: 0 };

/**
 * 射线 vs 胶囊组。返回最近命中 {t, part, index, point}，没有则 null。
 * @param {Array} boxes computeHitboxes 的结果
 * @param {{x,y,z}} o 射线起点
 * @param {{x,y,z}} d 单位方向
 * @param {number} maxT
 * @param {object} [out]
 */
export function rayHitboxes(boxes, o, d, maxT, out = _hit) {
  let best = maxT, bi = -1;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const t = rayCapsule(o, d, b.ax, b.ay, b.az, b.bx, b.by, b.bz, b.r);
    if (t >= 0 && t < best) { best = t; bi = i; }
  }
  if (bi < 0) return null;
  out.t = best; out.index = bi; out.part = PART_CLASS[boxes[bi].part]; out.rawPart = boxes[bi].part;
  out.point.x = o.x + d.x * best; out.point.y = o.y + d.y * best; out.point.z = o.z + d.z * best;
  return out;
}
const _hit = { t: 0, index: -1, part: 'chest', rawPart: 'chest', point: { x: 0, y: 0, z: 0 } };

/** 射线 vs 胶囊（Inigo Quilez 的解析解）。返回 t 或 -1。 */
export function rayCapsule(ro, rd, ax, ay, az, bx, by, bz, r) {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const oax = ro.x - ax, oay = ro.y - ay, oaz = ro.z - az;
  const baba = bax * bax + bay * bay + baz * baz;
  const bard = bax * rd.x + bay * rd.y + baz * rd.z;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = rd.x * oax + rd.y * oay + rd.z * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  let a = baba - bard * bard;
  let b = baba * rdoa - baoa * bard;
  let c = baba * oaoa - baoa * baoa - r * r * baba;
  let h = b * b - a * c;
  if (h >= 0 && a > 1e-12) {
    const t = (-b - Math.sqrt(h)) / a;
    const y = baoa + t * bard;
    if (y > 0 && y < baba) return t;             // 命中圆柱段
    // 端球
    const ocx = y <= 0 ? oax : ro.x - bx, ocy = y <= 0 ? oay : ro.y - by, ocz = y <= 0 ? oaz : ro.z - bz;
    b = rd.x * ocx + rd.y * ocy + rd.z * ocz;
    c = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
    h = b * b - c;
    if (h > 0) return -b - Math.sqrt(h);
    return -1;
  }
  // 射线与轴线平行：只测两个端球
  const s1 = raySphere(ro, rd, ax, ay, az, r), s2 = raySphere(ro, rd, bx, by, bz, r);
  if (s1 < 0) return s2;
  if (s2 < 0) return s1;
  return Math.min(s1, s2);
}
function raySphere(ro, rd, cx, cy, cz, r) {
  const ox = ro.x - cx, oy = ro.y - cy, oz = ro.z - cz;
  const b = ox * rd.x + oy * rd.y + oz * rd.z;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const h = b * b - c;
  if (h < 0) return -1;
  return -b - Math.sqrt(h);
}
