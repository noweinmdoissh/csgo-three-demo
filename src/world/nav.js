// 导航：把地图烘成「多高度层」的网格图（cell 0.5m），供 Bot 寻路。
// 节点 = (格子, 站立高度)；边 = 走 / 跳上 / 落下 三类。带 A* 与路径拉直。
import { clamp } from '../core/util.js';

const SQRT2 = Math.SQRT2;
const DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
];
export const EDGE_WALK = 0, EDGE_JUMP = 1, EDGE_DROP = 2;

class Heap {
  constructor(n) { this.cap = n; this.idx = new Int32Array(n); this.key = new Float32Array(n); this.size = 0; }
  clear() { this.size = 0; }
  push(i, k) {
    let p = this.size++;
    const idx = this.idx, key = this.key;
    while (p > 0) {
      const q = (p - 1) >> 1;
      if (key[q] <= k) break;
      idx[p] = idx[q]; key[p] = key[q]; p = q;
    }
    idx[p] = i; key[p] = k;
  }
  pop() {
    const idx = this.idx, key = this.key;
    const top = idx[0];
    const n = --this.size;
    if (n > 0) {
      const li = idx[n], lk = key[n];
      let p = 0;
      for (;;) {
        let c = p * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && key[c + 1] < key[c]) c++;
        if (key[c] >= lk) break;
        idx[p] = idx[c]; key[p] = key[c]; p = c;
      }
      idx[p] = li; key[p] = lk;
    }
    return top;
  }
}

export class Nav {
  /**
   * @param {import('./collision.js').Collision} col
   * @param {{minX:number,maxX:number,minZ:number,maxZ:number}} bounds
   */
  constructor(col, bounds, opts = {}) {
    this.col = col;
    this.cell = opts.cell ?? 0.5;
    this.r = opts.radius ?? 0.36;
    this.h = opts.height ?? 1.75;
    this.step = opts.step ?? 0.45;
    this.jump = opts.jump ?? 1.42;
    this.maxDrop = opts.maxDrop ?? 3.2;
    this.minX = bounds.minX; this.minZ = bounds.minZ;
    this.w = Math.ceil((bounds.maxX - bounds.minX) / this.cell);
    this.d = Math.ceil((bounds.maxZ - bounds.minZ) / this.cell);
    this._tmp = [];
    this._build();
  }

  // ───────────────────────────── 构建 ─────────────────────────────
  _build() {
    const { col, cell, r, h, w, d } = this;
    const tops = [];
    const cells = new Int32Array(w * d + 1);
    const nodeList = [];
    const EPS = 1e-3;
    // 1) 每个格子找出所有可站立高度
    for (let j = 0; j < d; j++) {
      for (let i = 0; i < w; i++) {
        const x = this.minX + (i + 0.5) * cell, z = this.minZ + (j + 0.5) * cell;
        cells[j * w + i] = nodeList.length;
        col.query(x - r, z - r, x + r, z + r, this._tmp);
        tops.length = 0;
        for (const k of this._tmp) {
          const b = col.boxes[k];
          if (!this._circleHit(b, x, z, r)) continue;
          tops.push(b.max[1]);
        }
        if (!tops.length) continue;
        tops.sort((a, b) => a - b);
        let last = -Infinity;
        for (const y of tops) {
          if (y - last < 0.05) continue;
          last = y;
          if (!this._free(x, z, y, y + h)) continue;
          nodeList.push({ i, j, x, y, z });
        }
      }
    }
    cells[w * d] = nodeList.length;
    const n = (this.n = nodeList.length);
    this.cells = cells;
    this.px = new Float32Array(n); this.py = new Float32Array(n); this.pz = new Float32Array(n);
    this.ci = new Int32Array(n); this.cj = new Int32Array(n);
    nodeList.forEach((nd, k) => { this.px[k] = nd.x; this.py[k] = nd.y; this.pz[k] = nd.z; this.ci[k] = nd.i; this.cj[k] = nd.j; });

    // 2) 邻接（CSR）
    const adjStart = new Int32Array(n + 1);
    const to = [], cost = [], type = [];
    const has = (i, j, y, tol) => {
      if (i < 0 || j < 0 || i >= w || j >= d) return false;
      const a = cells[j * w + i], b = cells[j * w + i + 1];
      for (let k = a; k < b; k++) if (Math.abs(this.py[k] - y) <= tol) return true;
      return false;
    };
    for (let k = 0; k < n; k++) {
      adjStart[k] = to.length;
      const i = this.ci[k], j = this.cj[k], y = this.py[k];
      for (let q = 0; q < 8; q++) {
        const ni = i + DIRS[q][0], nj = j + DIRS[q][1];
        if (ni < 0 || nj < 0 || ni >= w || nj >= d) continue;
        const a = cells[nj * w + ni], b = cells[nj * w + ni + 1];
        const diag = q >= 4;
        for (let m = a; m < b; m++) {
          const dh = this.py[m] - y;
          const dist = DIRS[q][2] * cell;
          let t = -1;
          if (Math.abs(dh) <= this.step) t = EDGE_WALK;
          else if (dh > 0 && dh <= this.jump) t = EDGE_JUMP;
          else if (dh < 0 && -dh <= this.maxDrop) t = EDGE_DROP;
          if (t < 0) continue;
          const tx = this.px[m], tz = this.pz[m], ty = this.py[m];
          if (t === EDGE_WALK) {
            // 斜向移动不允许"切角"
            if (diag && !(has(ni, j, y, this.step) && has(i, nj, y, this.step) && has(ni, j, ty, this.step) && has(i, nj, ty, this.step))) continue;
          } else if (t === EDGE_JUMP) {
            // 起跳点上方到目标高度之间必须净空
            if (!this._free(this.px[k], this.pz[k], y + h - EPS, ty + h)) continue;
            if (diag) continue;
          } else {
            // 落下：落点上方到起跳高度之间必须净空
            if (!this._free(tx, tz, ty + EPS, y + h)) continue;
            if (diag) continue;
          }
          to.push(m);
          type.push(t);
          cost.push(dist + (t === EDGE_JUMP ? 2.5 + dh : t === EDGE_DROP ? 0.6 + -dh * 0.35 : Math.abs(dh) * 0.5));
        }
      }
    }
    adjStart[n] = to.length;
    this.adjStart = adjStart;
    this.adjTo = Int32Array.from(to);
    this.adjCost = Float32Array.from(cost);
    this.adjType = Uint8Array.from(type);

    // 3) A* 工作区
    this._g = new Float32Array(n);
    this._from = new Int32Array(n);
    this._fromType = new Uint8Array(n);
    this._state = new Uint8Array(n); // 0 未访问 1 open 2 closed
    this._stamp = new Int32Array(n);
    this._stampId = 0;
    this._heap = new Heap(n * 4 + 64);

    // 4) 连通性：从主出生点洪泛，标记主连通分量
    this.main = new Uint8Array(n);
    this.cover = []; // [{node, nx, nz}]
    this._markMain();
    this._buildCover();
  }

  _circleHit(b, x, z, r) {
    const cx = clamp(x, b.min[0], b.max[0]), cz = clamp(z, b.min[2], b.max[2]);
    const dx = x - cx, dz = z - cz;
    return dx * dx + dz * dz < r * r;
  }
  /** 圆柱 (x,z,r) 在 [y0,y1] 高度范围内是否无遮挡。 */
  _free(x, z, y0, y1) {
    const r = this.r;
    this.col.query(x - r, z - r, x + r, z + r, this._tmp);
    for (const k of this._tmp) {
      const b = this.col.boxes[k];
      if (b.max[1] <= y0 || b.min[1] >= y1) continue;
      if (this._circleHit(b, x, z, r)) return false;
    }
    return true;
  }

  /** 设定出生点后调用：洪泛出主连通区。 */
  setSeeds(points) {
    this._seeds = points;
    this._markMain();
    this._buildCover();
  }
  _markMain() {
    this.main.fill(0);
    const seeds = this._seeds || [];
    const stack = [];
    for (const s of seeds) {
      const k = this._nearestAny(s.x, s.y ?? 0, s.z, 3);
      if (k >= 0 && !this.main[k]) { this.main[k] = 1; stack.push(k); }
    }
    while (stack.length) {
      const k = stack.pop();
      for (let e = this.adjStart[k]; e < this.adjStart[k + 1]; e++) {
        const m = this.adjTo[e];
        if (!this.main[m]) { this.main[m] = 1; stack.push(m); }
      }
    }
  }

  /** 掩体点：主连通区里，紧贴"高于胸口"的障碍的节点。 */
  _buildCover() {
    const cover = (this.cover = []);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    // 第一步：每个主连通节点朝 4 个方向探测，收集"贴障碍"的候选
    const cand = [];
    for (let k = 0; k < this.n; k++) {
      if (!this.main[k]) continue;
      const x = this.px[k], y = this.py[k], z = this.pz[k];
      for (const [dx, dz] of dirs) {
        // 沿方向 0.9m 处是否有遮挡（障碍顶面高于胸口）
        const tx = x + dx * 0.9, tz = z + dz * 0.9;
        this.col.query(tx - 0.2, tz - 0.2, tx + 0.2, tz + 0.2, this._tmp);
        let blocked = false, top = 0;
        for (const bi of this._tmp) {
          const b = this.col.boxes[bi];
          if (b.min[1] < y + 1.1 && b.max[1] > y + 0.9 && this._circleHit(b, tx, tz, 0.2)) { blocked = true; top = b.max[1]; break; }
        }
        if (!blocked) continue;
        // 玩家背后（反方向 1.1m）要是空地 —— 能退、能绕；注意不是"掩体背后"，
        // 墙厚 2m 时掩体背后在墙里，会把所有掩体点都筛掉。
        const bx = x - dx * 1.1, bz = z - dz * 1.1;
        if (!this._free(bx, bz, y + 0.05, y + 1.7)) continue;
        // nx/nz 指向掩体（敌人可能来的方向）；low = 半高掩体，可以站着探头打
        cand.push({ node: k, x, y, z, nx: dx, nz: dz, low: top < y + 1.5 });
      }
    }
    // 第二步：同一节点只留一个方向（优先高掩体），再按 1.5m 网格稀疏化，避免成千上万个点
    const best = new Map();
    for (const c of cand) {
      const cur = best.get(c.node);
      if (!cur || (cur.low && !c.low)) best.set(c.node, c);
    }
    const seen = new Set();
    for (const c of best.values()) {
      const key = Math.round(c.x / 1.5) + ',' + Math.round(c.z / 1.5) + ',' + c.nx + ',' + c.nz;
      if (seen.has(key)) continue;
      seen.add(key);
      cover.push(c);
    }
  }

  // ───────────────────────────── 查询 ─────────────────────────────
  _nearestAny(x, y, z, maxDist = 2.5, mainOnly = false) {
    const { cell, w, d } = this;
    const ci = Math.floor((x - this.minX) / cell), cj = Math.floor((z - this.minZ) / cell);
    const R = Math.ceil(maxDist / cell);
    let best = -1, bd = Infinity;
    for (let ring = 0; ring <= R; ring++) {
      for (let j = cj - ring; j <= cj + ring; j++) {
        if (j < 0 || j >= d) continue;
        for (let i = ci - ring; i <= ci + ring; i++) {
          if (i < 0 || i >= w) continue;
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== ring) continue;
          const a = this.cells[j * w + i], b = this.cells[j * w + i + 1];
          for (let k = a; k < b; k++) {
            if (mainOnly && !this.main[k]) continue;
            const dy = Math.abs(this.py[k] - y);
            if (dy > maxDist + 1) continue;
            const dx = this.px[k] - x, dz = this.pz[k] - z;
            const dd = dx * dx + dz * dz + dy * dy * 4;
            if (dd < bd) { bd = dd; best = k; }
          }
        }
      }
      if (best >= 0 && ring * cell > Math.sqrt(bd) + cell) break;
    }
    return best;
  }

  /** 最近的可达节点（-1 = 没有）。 */
  nearest(x, y, z, maxDist = 2.5) { return this._nearestAny(x, y, z, maxDist, true); }

  nodePos(k, out = {}) { out.x = this.px[k]; out.y = this.py[k]; out.z = this.pz[k]; return out; }

  /**
   * A* 寻路。返回 [{x,y,z,jump}]（含起点），找不到返回 null。
   */
  path(from, to, opts = {}) {
    const s = this.nearest(from.x, from.y, from.z, 3);
    const t = this.nearest(to.x, to.y, to.z, opts.goalRadius ?? 3);
    if (s < 0 || t < 0) return null;
    if (s === t) return [{ x: from.x, y: this.py[s], z: from.z, jump: false }, { x: to.x, y: this.py[t], z: to.z, jump: false }];

    const id = ++this._stampId;
    const g = this._g, fromA = this._from, st = this._state, stamp = this._stamp, heap = this._heap;
    heap.clear();
    const tx = this.px[t], ty = this.py[t], tz = this.pz[t];
    const hfn = (k) => {
      const dx = Math.abs(this.px[k] - tx), dz = Math.abs(this.pz[k] - tz);
      return (Math.max(dx, dz) + (SQRT2 - 1) * Math.min(dx, dz)) + Math.abs(this.py[k] - ty) * 0.5;
    };
    const avoid = opts.avoid; // [{x,z,r,cost}]：让 Bot 绕开危险区域
    g[s] = 0; fromA[s] = -1; st[s] = 1; stamp[s] = id;
    heap.push(s, hfn(s));
    let found = false;
    const maxExpand = opts.maxExpand ?? 60000;
    let expanded = 0;
    while (heap.size > 0) {
      const k = heap.pop();
      // st 只在本轮（stamp === id）有意义，否则上一轮搜索关掉的节点会永久失效
      if (stamp[k] === id && st[k] === 2) continue;
      st[k] = 2;
      if (k === t) { found = true; break; }
      if (++expanded > maxExpand) break;
      const gk = g[k];
      for (let e = this.adjStart[k]; e < this.adjStart[k + 1]; e++) {
        const m = this.adjTo[e];
        if (stamp[m] === id && st[m] === 2) continue;
        let c = this.adjCost[e];
        if (avoid) {
          for (let a = 0; a < avoid.length; a++) {
            const av = avoid[a];
            const dx = this.px[m] - av.x, dz = this.pz[m] - av.z;
            if (dx * dx + dz * dz < av.r * av.r) c += av.cost;
          }
        }
        const ng = gk + c;
        if (stamp[m] !== id || ng < g[m]) {
          g[m] = ng; fromA[m] = k; st[m] = 1; stamp[m] = id;
          this._fromType[m] = this.adjType[e];
          if (heap.size < heap.cap) heap.push(m, ng + hfn(m));
        }
      }
    }
    if (!found) return null;
    // 回溯
    const raw = [];
    for (let k = t; k >= 0; k = fromA[k]) raw.push(k);
    raw.reverse();
    // 拉直：能直线走到的中间点全部跳过（跳/落 边保留）
    const out = [{ x: from.x, y: this.py[raw[0]], z: from.z, jump: false }];
    let anchor = 0;
    for (let i = 1; i < raw.length; i++) {
      const k = raw[i];
      const isLink = this._fromType[k] !== EDGE_WALK;
      const nextIsLink = i + 1 < raw.length && this._fromType[raw[i + 1]] !== EDGE_WALK;
      if (isLink || nextIsLink || i === raw.length - 1) {
        const a = raw[anchor];
        if (!isLink && anchor < i - 1 && this.lineWalkable(this.px[a], this.py[a], this.pz[a], this.px[k], this.py[k], this.pz[k])) {
          out.push({ x: this.px[k], y: this.py[k], z: this.pz[k], jump: false });
        } else {
          // 保留锚点到当前点之间的原始拐点
          for (let j = anchor + 1; j <= i; j++) {
            const q = raw[j];
            out.push({ x: this.px[q], y: this.py[q], z: this.pz[q], jump: this._fromType[q] === EDGE_JUMP });
          }
        }
        anchor = i;
      } else {
        // 尝试把 anchor 直接连到 i+1
        const a = raw[anchor], nx = raw[i + 1];
        if (this._fromType[nx] === EDGE_WALK && this.lineWalkable(this.px[a], this.py[a], this.pz[a], this.px[nx], this.py[nx], this.pz[nx])) continue;
        const q = raw[i];
        out.push({ x: this.px[q], y: this.py[q], z: this.pz[q], jump: false });
        anchor = i;
      }
    }
    out.push({ x: to.x, y: this.py[t], z: to.z, jump: false });
    out.cost = g[t];
    return out;
  }

  /** 高度差不超过 step 的直线是否可走（沿直线每 0.2m 采样）。 */
  lineWalkable(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dz = bz - az, dy = by - ay;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(len / 0.2));
    let y = ay;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = ax + dx * t, z = az + dz * t;
      const k = this._cellNode(x, z, y, this.step);
      if (k < 0) return false;
      y = this.py[k];
    }
    return Math.abs(y - by) <= this.step;
  }

  _cellNode(x, z, y, tol) {
    const i = Math.floor((x - this.minX) / this.cell), j = Math.floor((z - this.minZ) / this.cell);
    if (i < 0 || j < 0 || i >= this.w || j >= this.d) return -1;
    const a = this.cells[j * this.w + i], b = this.cells[j * this.w + i + 1];
    let best = -1, bd = tol;
    for (let k = a; k < b; k++) {
      const d = Math.abs(this.py[k] - y);
      if (d <= bd) { bd = d; best = k; }
    }
    return best;
  }

  /** 随机可达点（用传入的 rand 函数）。 */
  randomPoint(rand = Math.random, out = {}) {
    for (let tries = 0; tries < 64; tries++) {
      const k = (rand() * this.n) | 0;
      if (!this.main[k]) continue;
      out.x = this.px[k]; out.y = this.py[k]; out.z = this.pz[k];
      return out;
    }
    return null;
  }

  /** 在某点附近找一个可达点。 */
  randomNear(x, y, z, radius, rand = Math.random, out = {}) {
    for (let tries = 0; tries < 32; tries++) {
      const a = rand() * Math.PI * 2, rr = Math.sqrt(rand()) * radius;
      const k = this.nearest(x + Math.cos(a) * rr, y, z + Math.sin(a) * rr, 1.2);
      if (k >= 0) { out.x = this.px[k]; out.y = this.py[k]; out.z = this.pz[k]; return out; }
    }
    return null;
  }

  /** 路径长度（米）。 */
  static pathLength(p) {
    if (!p) return Infinity;
    let L = 0;
    for (let i = 1; i < p.length; i++) L += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y, p[i].z - p[i - 1].z);
    return L;
  }
}
