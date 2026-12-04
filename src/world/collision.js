// 地图碰撞与射线检测。
// 碰撞体是轴对齐盒（AABB）集合；用均匀网格做宽相，射线用 3D-DDA 逐格遍历。
// 角色移动用「圆柱 vs AABB」的迭代推出解算，足够稳且便宜。
import * as THREE from '#three';
import { clamp } from '../core/util.js';

const EPS = 1e-4;

export class Collision {
  /**
   * @param {Array<{min:[number,number,number], max:[number,number,number], surface?:string}>} boxes
   */
  constructor(boxes) {
    this.boxes = boxes;
    // 均匀网格
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, maxY = -Infinity;
    for (const b of boxes) {
      minX = Math.min(minX, b.min[0]); minZ = Math.min(minZ, b.min[2]);
      maxX = Math.max(maxX, b.max[0]); maxZ = Math.max(maxZ, b.max[2]);
      maxY = Math.max(maxY, b.max[1]);
    }
    this.bounds = { minX, minZ, maxX, maxZ, maxY };
    this.cell = 4;
    this.nx = Math.max(1, Math.ceil((maxX - minX) / this.cell));
    this.nz = Math.max(1, Math.ceil((maxZ - minZ) / this.cell));
    this.grid = Array.from({ length: this.nx * this.nz }, () => []);
    boxes.forEach((b, i) => {
      const x0 = this._cx(b.min[0]), x1 = this._cx(b.max[0] - EPS);
      const z0 = this._cz(b.min[2]), z1 = this._cz(b.max[2] - EPS);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.grid[z * this.nx + x].push(i);
    });
    this._stamp = new Int32Array(boxes.length);
    this._stampId = 0;
  }

  _cx(x) { return clamp(Math.floor((x - this.bounds.minX) / this.cell), 0, this.nx - 1); }
  _cz(z) { return clamp(Math.floor((z - this.bounds.minZ) / this.cell), 0, this.nz - 1); }

  /** 收集与给定 AABB 范围可能相交的盒子索引（去重）。 */
  query(minX, minZ, maxX, maxZ, out) {
    out.length = 0;
    const id = ++this._stampId;
    const x0 = this._cx(minX), x1 = this._cx(maxX), z0 = this._cz(minZ), z1 = this._cz(maxZ);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const cell = this.grid[z * this.nx + x];
        for (let k = 0; k < cell.length; k++) {
          const i = cell[k];
          if (this._stamp[i] !== id) { this._stamp[i] = id; out.push(i); }
        }
      }
    }
    return out;
  }

  /**
   * 射线检测。返回最近命中。
   * @returns {null | {t:number, point:THREE.Vector3, normal:THREE.Vector3, box:object, surface:string}}
   */
  raycast(origin, dir, maxDist = 500, out = this._hit) {
    const b = this.bounds;
    const o = origin, d = dir;
    // 先把射线裁到网格包围盒内（网格只覆盖 XZ 范围）
    let t0 = 0, t1 = maxDist;
    // X slab
    if (Math.abs(d.x) < 1e-9) { if (o.x < b.minX || o.x > b.maxX) return null; }
    else {
      let a = (b.minX - o.x) / d.x, c = (b.maxX - o.x) / d.x;
      if (a > c) { const s = a; a = c; c = s; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
    }
    if (Math.abs(d.z) < 1e-9) { if (o.z < b.minZ || o.z > b.maxZ) return null; }
    else {
      let a = (b.minZ - o.z) / d.z, c = (b.maxZ - o.z) / d.z;
      if (a > c) { const s = a; a = c; c = s; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
    }
    if (t0 > t1) return null;

    // 3D-DDA 在 XZ 网格上步进
    const cell = this.cell;
    let cx = this._cx(o.x + d.x * t0), cz = this._cz(o.z + d.z * t0);
    const stepX = d.x > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    const tDeltaX = Math.abs(d.x) < 1e-9 ? Infinity : cell / Math.abs(d.x);
    const tDeltaZ = Math.abs(d.z) < 1e-9 ? Infinity : cell / Math.abs(d.z);
    const bx = b.minX + cx * cell, bz = b.minZ + cz * cell;
    let tMaxX = Math.abs(d.x) < 1e-9 ? Infinity : (d.x > 0 ? bx + cell - o.x : o.x - bx) / Math.abs(d.x);
    let tMaxZ = Math.abs(d.z) < 1e-9 ? Infinity : (d.z > 0 ? bz + cell - o.z : o.z - bz) / Math.abs(d.z);
    tMaxX = Math.max(tMaxX, t0); tMaxZ = Math.max(tMaxZ, t0);

    const id = ++this._stampId;
    let best = maxDist, bestBox = null, bestAxis = -1, bestSign = 0;
    let t = t0;
    for (let guard = 0; guard < 256; guard++) {
      const list = this.grid[cz * this.nx + cx];
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        if (this._stamp[i] === id) continue;
        this._stamp[i] = id;
        const box = this.boxes[i];
        // slab test
        let tn = 0, tf = best, axis = -1, sign = 0;
        const mn = box.min, mx = box.max;
        // X
        if (Math.abs(d.x) < 1e-9) { if (o.x < mn[0] || o.x > mx[0]) continue; }
        else {
          let a = (mn[0] - o.x) / d.x, c = (mx[0] - o.x) / d.x, s = -1;
          if (a > c) { const q = a; a = c; c = q; s = 1; }
          if (a > tn) { tn = a; axis = 0; sign = s; }
          if (c < tf) tf = c;
          if (tn > tf) continue;
        }
        // Y
        if (Math.abs(d.y) < 1e-9) { if (o.y < mn[1] || o.y > mx[1]) continue; }
        else {
          let a = (mn[1] - o.y) / d.y, c = (mx[1] - o.y) / d.y, s = -1;
          if (a > c) { const q = a; a = c; c = q; s = 1; }
          if (a > tn) { tn = a; axis = 1; sign = s; }
          if (c < tf) tf = c;
          if (tn > tf) continue;
        }
        // Z
        if (Math.abs(d.z) < 1e-9) { if (o.z < mn[2] || o.z > mx[2]) continue; }
        else {
          let a = (mn[2] - o.z) / d.z, c = (mx[2] - o.z) / d.z, s = -1;
          if (a > c) { const q = a; a = c; c = q; s = 1; }
          if (a > tn) { tn = a; axis = 2; sign = s; }
          if (c < tf) tf = c;
          if (tn > tf) continue;
        }
        if (axis < 0) continue; // 起点在盒内
        if (tn < best) { best = tn; bestBox = box; bestAxis = axis; bestSign = sign; }
      }
      // 当前格内最近的命中若在该格范围内 → 立即返回（否则继续走）
      if (bestBox && best <= Math.min(tMaxX, tMaxZ)) break;
      if (tMaxX < tMaxZ) { t = tMaxX; tMaxX += tDeltaX; cx += stepX; if (cx < 0 || cx >= this.nx) break; }
      else { t = tMaxZ; tMaxZ += tDeltaZ; cz += stepZ; if (cz < 0 || cz >= this.nz) break; }
      if (t > t1) break;
    }
    if (!bestBox) return null;
    const o2 = out || this._hit;
    o2.t = best;
    o2.point.copy(o).addScaledVector(d, best);
    o2.normal.set(0, 0, 0);
    if (bestAxis === 0) o2.normal.x = bestSign;
    else if (bestAxis === 1) o2.normal.y = bestSign;
    else o2.normal.z = bestSign;
    o2.box = bestBox;
    o2.surface = bestBox.surface || 'sand';
    return o2;
  }

  /** 两点之间是否无遮挡。 */
  lineOfSight(a, b) {
    _d.subVectors(b, a);
    const len = _d.length();
    if (len < 1e-6) return true;
    _d.multiplyScalar(1 / len);
    return this.raycast(a, _d, len, this._los) === null;
  }

  /** 某点是否在某个实心盒内。 */
  pointInside(x, y, z) {
    this.query(x, z, x, z, _q);
    for (const i of _q) {
      const b = this.boxes[i];
      if (x > b.min[0] && x < b.max[0] && y > b.min[1] && y < b.max[1] && z > b.min[2] && z < b.max[2]) return true;
    }
    return false;
  }

  /** 射线从 p 沿单位方向 d 穿出盒子还要走多远（p 在盒内）。 */
  exitDistance(box, px, py, pz, dx, dy, dz) {
    let t = Infinity;
    if (dx > 1e-9) t = Math.min(t, (box.max[0] - px) / dx); else if (dx < -1e-9) t = Math.min(t, (box.min[0] - px) / dx);
    if (dy > 1e-9) t = Math.min(t, (box.max[1] - py) / dy); else if (dy < -1e-9) t = Math.min(t, (box.min[1] - py) / dy);
    if (dz > 1e-9) t = Math.min(t, (box.max[2] - pz) / dz); else if (dz < -1e-9) t = Math.min(t, (box.min[2] - pz) / dz);
    return t === Infinity ? 0 : Math.max(0, t);
  }

  /**
   * 角色移动：圆柱（半径 r、脚底 y、高度 h）沿 delta 移动，迭代推出。
   * 台阶：可自动登上 stepHeight 以内的落差。
   * @param {{x:number,y:number,z:number}} pos 脚底位置（原地修改）
   * @param {{x:number,y:number,z:number}} delta 本帧位移
   * @returns {{grounded:boolean, hitWall:boolean, ceiling:boolean, groundBox:object|null, stepUp:number}}
   */
  move(pos, delta, r, h, stepHeight = 0.45) {
    const res = { grounded: false, hitWall: false, ceiling: false, groundBox: null, stepUp: 0 };
    const startY = pos.y;
    // 起始是否贴地（台阶逻辑只在贴地时生效，否则空中会被"吸"上台阶）
    const g0 = this.groundHeight(pos.x, pos.z, r, pos.y + 0.05);
    const wasGrounded = g0 !== null && pos.y - g0 < 0.03;
    // 水平：分步移动 + 推出。台阶是"被挡住时"才处理 —— 障碍顶面在可跨越高度内就抬脚跨上去。
    const hdist = Math.hypot(delta.x, delta.z);
    const steps = Math.max(1, Math.ceil(hdist / (r * 0.5)));
    const sx = delta.x / steps, sz = delta.z / steps;
    for (let s = 0; s < steps; s++) {
      pos.x += sx; pos.z += sz;
      // 空中时只允许很小的"抓沿"抬升（跳上箱子边缘时更宽容），贴地时用完整台阶高度
      const stepH = wasGrounded ? stepHeight : Math.min(stepHeight, 0.3);
      for (let it = 0; it < 4; it++) {
        this.query(pos.x - r, pos.z - r, pos.x + r, pos.z + r, _q);
        let pushed = false;
        for (const i of _q) {
          const b = this.boxes[i];
          const top = b.max[1];
          // 只和与身体高度范围重叠的盒子做水平碰撞
          if (top <= pos.y + EPS || b.min[1] >= pos.y + h - EPS) continue;
          const cx = clamp(pos.x, b.min[0], b.max[0]);
          const cz = clamp(pos.z, b.min[2], b.max[2]);
          const dx = pos.x - cx, dz = pos.z - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= r * r) continue;
          // 台阶：障碍顶面在可跨越高度内，且把脚抬到顶面后此处站得下
          if (top - pos.y <= stepH && this._canStand(pos.x, top, pos.z, r, h)) {
            pos.y = top;
            res.grounded = true;
            res.groundBox = b;
            continue;
          }
          if (d2 > 1e-10) {
            const dd = Math.sqrt(d2);
            const push = r - dd;
            pos.x += (dx / dd) * push; pos.z += (dz / dd) * push;
          } else {
            // 圆心在盒内：沿最近面推出
            const l = pos.x - b.min[0], rr = b.max[0] - pos.x, n = pos.z - b.min[2], f = b.max[2] - pos.z;
            const m = Math.min(l, rr, n, f);
            if (m === l) pos.x = b.min[0] - r;
            else if (m === rr) pos.x = b.max[0] + r;
            else if (m === n) pos.z = b.min[2] - r;
            else pos.z = b.max[2] + r;
          }
          pushed = true;
          res.hitWall = true;
        }
        if (!pushed) break;
      }
    }
    // 垂直
    pos.y += delta.y;
    this.query(pos.x - r, pos.z - r, pos.x + r, pos.z + r, _q);
    for (const i of _q) {
      const b = this.boxes[i];
      const cx = clamp(pos.x, b.min[0], b.max[0]);
      const cz = clamp(pos.z, b.min[2], b.max[2]);
      const dx = pos.x - cx, dz = pos.z - cz;
      if (dx * dx + dz * dz >= r * r * 0.999) continue;
      if (delta.y <= 0 && pos.y < b.max[1] && pos.y + h > b.max[1] - EPS && pos.y > b.min[1] - 0.5) {
        // 落地
        pos.y = b.max[1];
        res.grounded = true;
        res.groundBox = b;
      } else if (delta.y > 0 && pos.y + h > b.min[1] && pos.y < b.min[1]) {
        // 撞头
        pos.y = b.min[1] - h;
        res.ceiling = true;
      }
    }
    // 贴地探测 + 下台阶吸附（贴地时落差在 stepHeight 以内直接贴下去，下楼梯不"弹跳"）
    if (!res.grounded && delta.y <= 0) {
      const gy = this.groundHeight(pos.x, pos.z, r, pos.y + 0.05);
      if (gy !== null) {
        const gap = pos.y - gy;
        if (gap < 0.02 || (wasGrounded && gap <= stepHeight)) {
          pos.y = gy; res.grounded = true; res.groundBox = this._groundBox;
        }
      }
    }
    this._clampToBounds(pos, r);
    res.stepUp = pos.y - startY;
    return res;
  }

  _clampToBounds(pos, r) {
    const bd = this.bounds;
    pos.x = clamp(pos.x, bd.minX + r, bd.maxX - r);
    pos.z = clamp(pos.z, bd.minZ + r, bd.maxZ - r);
  }

  /** 脚下最高的可站立面高度（pos.y 以下）。没有则返回 null。 */
  groundHeight(x, z, r, maxY = Infinity) {
    this.query(x - r, z - r, x + r, z + r, _q);
    let best = null;
    this._groundBox = null;
    for (const i of _q) {
      const b = this.boxes[i];
      if (b.max[1] > maxY + EPS) continue;
      const cx = clamp(x, b.min[0], b.max[0]);
      const cz = clamp(z, b.min[2], b.max[2]);
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz >= r * r * 0.999) continue;
      if (best === null || b.max[1] > best) { best = b.max[1]; this._groundBox = b; }
    }
    return best;
  }

  _canStand(x, y, z, r, h) {
    this.query(x - r, z - r, x + r, z + r, _q2);
    for (const i of _q2) {
      const b = this.boxes[i];
      if (b.max[1] <= y + EPS || b.min[1] >= y + h - EPS) continue;
      const cx = clamp(x, b.min[0], b.max[0]);
      const cz = clamp(z, b.min[2], b.max[2]);
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  }
}

Collision.prototype._hit = { t: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), box: null, surface: 'sand' };
Collision.prototype._los = { t: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), box: null, surface: 'sand' };
const _d = new THREE.Vector3();
const _q = [];
const _q2 = [];
