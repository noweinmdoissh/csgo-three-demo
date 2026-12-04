// 地图：程序化搭一张沙漠小镇风格的「三线」战术地图（原创布局）。
// 用 ASCII 网格定义（1 格 = 2 米），再转成盒体 → 渲染网格 + 碰撞盒 + 导航数据。
//
// 坐标：X 东西向（西 -X，东 +X），Z 南北向（北 -Z，南 +Z），Y 向上。单位米。
//
// 图例：
//   .  空地（沙地）        c  木箱(1.3m)        C  大货箱(2.2m)     b  油桶
//   w  矮墙(1.15m，可蹲)   p  水泥平台(0.9m)    K  砖砌矮墩(1.7m)
//   #  抹灰墙   W  深色抹灰墙   R  红土墙   S  石墙   （建筑，实体）
//   d  门洞（上方有过梁）   x  窗洞（1.05–2.35m 之间可射击）
//
//        0         1         2         3
//        0123456789012345678901234567890123
//   r0   ..................................   T 出生带
//   r4   dddWWWWWxWWWWWWWddddRRRRRxRRRRRddd   北墙线 / 中路拱门
//   r5   ...W.bb......WW.....RR.......b.R...   A 包点  | 中路 |  B 包点
//   r12  ...WWWWWWWddWWW.....RRRddRRRRRRRc..   南墙线（A 小道 / B 小道入口）
//   r13  ...######....WW.....RR....######...   A小道 | 中路 | B小道
//   r19  dddWWWWWWWddxWW.....RRRddxRRRRRRddd
//   r23  ddd#dd#####x####dd####x#####dd#ddd   CT 防线
//   r24  ..................................   CT 出生带

import * as THREE from '#three';
import { mergeGeometries } from '#three/addons/utils/BufferGeometryUtils.js';
import {
  makeMaterial, shadeSand, shadePlaster, shadeStoneWall, shadeWood,
  shadeMetal, shadeCorrugated, shadeConcrete, shadeCanvas, shadeBrick,
} from '../gfx/textures.js';
import { makeRng } from '../core/util.js';

export const GRID = { cols: 34, rows: 30, cell: 2, minX: -34, minZ: -30 };

const COLS = GRID.cols;
// 每一行按 7 个列段拼接（长度固定 3/9/3/4/3/9/3），拼接后断言总长 = 34：
//   列 0–2   A 大道        列 3–11  A 包点区      列 12–14 中路西墙
//   列 15–18 中路（地图正中）列 19–21 中路东墙      列 22–30 B 包点区     列 31–33 B 通道
const row = (...segs) => {
  const s = segs.join('');
  if (s.length !== COLS) throw new Error(`grid row length ${s.length} != ${COLS}: "${s}"`);
  return s;
};
const ROWS = [
  /*  0 */ row('...', '.........', '...', '....', '...', '.........', '...'),  // T 出生带
  /*  1 */ row('...', '..cc.....', '...', '....', '...', '.......b.', '...'),
  /*  2 */ row('...', '.........', '...', '..C.', '...', '.........', '...'),
  /*  3 */ row('...', '.........', '...', '....', '...', '.........', '...'),
  /*  4 */ row('ddd', 'WWWWWxWWW', 'WWW', 'dddd', 'RRR', 'RRRRRxRRR', 'ddd'),  // 北墙线：三个出口
  /*  5 */ row('...', 'W.bb.....', 'WWW', '....', 'RRR', 'RR......R', '...'),
  /*  6 */ row('...', 'W..ppp...', 'WWW', '....', 'RRR', 'R.c.....R', '...'),  // A 平台
  /*  7 */ row('...', 'd..c.....', 'WWW', '....', 'RRR', 'R...KKK.d', '...'),  // A/B 侧门
  /*  8 */ row('...', 'd........', 'WWW', '....', 'RRR', '........d', '...'),
  /*  9 */ row('...', 'W..C.....', 'WdW', '....', 'RdR', '...KKK..R', '...'),  // 中路连通门
  /* 10 */ row('c..', 'Wcc....c.', 'WxW', '.c..', 'RxR', '.....cc.R', '...'),
  /* 11 */ row('...', 'W..ww....', 'WWW', '.c..', 'RRR', '..www...R', '...'),
  /* 12 */ row('...', 'WWWWWWxdd', 'WWW', '....', 'RRR', 'ddRxRRRRR', '...'),  // 包点南墙线：A/B 小道
  /* 13 */ row('...', '#######..', 'WWW', '....', 'RRR', '..#######', '...'),
  /* 14 */ row('...', '#######..', 'WWW', '....', 'RRR', '..#######', '...'),
  /* 15 */ row('.b.', '#######c.', 'WWW', '....', 'RRR', '.c#######', '.b.'),
  /* 16 */ row('...', '#######..', 'WWW', 'ww..', 'RRR', '..#######', '...'),
  /* 17 */ row('...', '#######c.', 'WWW', '....', 'RRR', '.c#######', '...'),
  /* 18 */ row('c..', '#######..', 'WWW', '.c..', 'RRR', '..#######', '..c'),
  /* 19 */ row('ddd', '#######..', 'WWW', '....', 'RRR', '..#######', 'ddd'),
  /* 20 */ row('...', '..C......', '...', '....', '...', '......C..', '...'),  // CT 前沿
  /* 21 */ row('...', '....c..ww', '...', '.ww.', '...', 'ww..c....', '...'),
  /* 22 */ row('...', '.........', '...', '....', '...', '.........', '...'),
  /* 23 */ row('###', '#dd#####x', '###', '#dd#', '###', 'x#####dd#', '###'),  // CT 防线
  /* 24 */ row('...', '.........', '...', '....', '...', '.........', '...'),  // CT 出生带
  /* 25 */ row('...', '.........', '...', '....', '...', '.........', '...'),
  /* 26 */ row('...', '.........', '...', '....', '...', '....C....', '...'),
  /* 27 */ row('...', '..cc.....', '...', '....', '...', '.....b...', '...'),
  /* 28 */ row('...', '.........', '...', '....', '...', '.........', '...'),
  /* 29 */ row('...', '.........', '...', '....', '...', '.........', '...'),
];

const WALL_H = { '#': 5.6, W: 6.2, R: 5.8, S: 5.0, K: 1.7 };
const WALL_MAT = { '#': 'plaster', W: 'plasterDark', R: 'plasterRed', S: 'stone', K: 'brick' };
const SURFACE = {
  sand: 'sand', plaster: 'stone', plasterDark: 'stone', plasterRed: 'stone', stone: 'stone',
  wood: 'wood', woodDark: 'wood', metal: 'metal', metalDark: 'metal', corrugated: 'metal',
  concrete: 'stone', canvas: 'wood', brick: 'stone',
};

const isWallChar = (ch) => ch in WALL_H;
const gx = (c) => GRID.minX + c * GRID.cell;        // 格左边界 x
const gz = (r) => GRID.minZ + r * GRID.cell;        // 格上边界 z
const cx = (c) => gx(c) + GRID.cell / 2;            // 格中心
const cz = (r) => gz(r) + GRID.cell / 2;

export class MapBuilder {
  constructor() {
    /** @type {Map<string, THREE.BufferGeometry[]>} 每种材质一组几何 */
    this.batches = new Map();
    /** @type {Array<{min:number[],max:number[],surface:string}>} */
    this.boxes = [];
    this.mats = {};
    this.bounds = { minX: -34, maxX: 34, minZ: -30, maxZ: 30 };
    this.group = new THREE.Group();
  }

  // ───────────────────────────── 材质 ─────────────────────────────
  _mat(key) {
    if (this.mats[key]) return this.mats[key];
    const S = 256;
    const defs = {
      sand: () => makeMaterial('sand', 512, shadeSand(1), { normalScale: 1.1 }),
      plaster: () => makeMaterial('plaster', S, shadePlaster(2), { normalScale: 0.9 }),
      plasterDark: () => makeMaterial('plasterDark', S, shadePlaster(12, '#b9a07a'), { normalScale: 0.9 }),
      plasterRed: () => makeMaterial('plasterRed', S, shadePlaster(22, '#b8825f'), { normalScale: 0.9 }),
      stone: () => makeMaterial('stone', S, shadeStoneWall(3), { normalScale: 1.3 }),
      wood: () => makeMaterial('wood', S, shadeWood(4), { normalScale: 1.0 }),
      woodDark: () => makeMaterial('woodDark', S, shadeWood(14, { tone: '#6b4a2c' }), { normalScale: 1.0 }),
      metal: () => makeMaterial('metal', S, shadeMetal(5), { metalness: 0.75, normalScale: 0.8, envMapIntensity: 0.9 }),
      metalDark: () => makeMaterial('metalDark', S, shadeMetal(15, { tone: '#3f4548' }), { metalness: 0.8, normalScale: 0.8 }),
      corrugated: () => makeMaterial('corrugated', S, shadeCorrugated(6), { metalness: 0.55, normalScale: 1.4 }),
      concrete: () => makeMaterial('concrete', S, shadeConcrete(7), { normalScale: 0.8 }),
      canvas: () => makeMaterial('canvas', S, shadeCanvas(8), { normalScale: 0.7 }),
      canvasRed: () => makeMaterial('canvasRed', S, shadeCanvas(18, '#8a4a35'), { normalScale: 0.7 }),
      brick: () => makeMaterial('brick', S, shadeBrick(9), { normalScale: 1.2 }),
    };
    const m = defs[key]();
    m.name = key;
    this.mats[key] = m;
    return m;
  }

  // ───────────────────────────── 基础体素 ─────────────────────────────
  /** 加一个轴对齐盒：渲染几何 + 碰撞盒。uv：贴图每 uv 米重复一次。 */
  box(x0, y0, z0, x1, y1, z1, mat, opts = {}) {
    if (x1 < x0) [x0, x1] = [x1, x0];
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (z1 < z0) [z0, z1] = [z1, z0];
    const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
    if (sx < 1e-4 || sy < 1e-4 || sz < 1e-4) return;
    const uv = opts.uv ?? 3.0;
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    // 按世界尺寸重写 UV，使不同大小的盒子纹理密度一致
    const pos = geo.attributes.position, nor = geo.attributes.normal, uvA = geo.attributes.uv;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i) + mx, py = pos.getY(i) + my, pz = pos.getZ(i) + mz;
      if (Math.abs(nor.getX(i)) > 0.5) uvA.setXY(i, pz / uv, py / uv);
      else if (Math.abs(nor.getY(i)) > 0.5) uvA.setXY(i, px / uv, pz / uv);
      else uvA.setXY(i, px / uv, py / uv);
    }
    geo.translate(mx, my, mz);
    this._push(mat, geo);
    if (opts.collide !== false) {
      this.boxes.push({ min: [x0, y0, z0], max: [x1, y1, z1], surface: opts.surface || SURFACE[mat] || 'stone' });
    }
  }

  /** 圆柱（电线杆、油桶、柱子）。 */
  cylinder(x, z, r, h, mat, y = 0, seg = 12, collide = true) {
    const geo = new THREE.CylinderGeometry(r * 0.9, r, h, seg, 1);
    geo.translate(x, y + h / 2, z);
    this._push(mat, geo);
    if (collide) this.boxes.push({ min: [x - r, y, z - r], max: [x + r, y + h, z + r], surface: SURFACE[mat] || 'wood' });
  }

  _push(mat, geo) {
    if (!this.batches.has(mat)) this.batches.set(mat, []);
    this.batches.get(mat).push(geo);
  }

  /** 合并所有批次，返回 Group（每种材质一个 Mesh）。 */
  buildMeshes(R) {
    const g = this.group;
    for (const [key, geos] of this.batches) {
      const clean = geos.map((x) => {
        const n = x.index ? x.toNonIndexed() : x;
        for (const name of Object.keys(n.attributes)) {
          if (!['position', 'normal', 'uv'].includes(name)) n.deleteAttribute(name);
        }
        return n;
      });
      const merged = mergeGeometries(clean, false);
      if (!merged) { console.warn('merge failed for', key); continue; }
      merged.computeBoundingSphere();
      const mat = this._mat(key);
      R.setupMaterial(mat);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = `map:${key}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      g.add(mesh);
      for (const x of clean) x.dispose();
    }
    this.batches.clear();
    return g;
  }
}

// ═════════════════════════════════════════════════════════════════════
//  关卡构建
// ═════════════════════════════════════════════════════════════════════
export function buildLevel(R) {
  const b = new MapBuilder();
  const { cols, rows } = GRID;
  const B = { minX: -34, maxX: 34, minZ: -30, maxZ: 30 };
  b.bounds = B;

  // 网格自检：任何一行长度不对都直接报错，避免悄悄错位
  if (ROWS.length !== rows) throw new Error(`grid rows ${ROWS.length} != ${rows}`);
  ROWS.forEach((s, i) => { if (s.length !== cols) throw new Error(`grid row ${i} length ${s.length} != ${cols}`); });
  const at = (c, r) => (c < 0 || c >= cols || r < 0 || r >= rows ? null : ROWS[r][c]);
  const isWall = (c, r) => { const ch = at(c, r); return ch === null || isWallChar(ch) || ch === 'x'; };
  const hAt = (c, r) => { const ch = at(c, r); return ch === null ? 7 : isWallChar(ch) ? WALL_H[ch] : 6; };

  // ── 地面 ──
  b.box(B.minX, -1, B.minZ, B.maxX, 0, B.maxZ, 'sand', { uv: 5, surface: 'sand' });
  // 铺装（纯视觉，3cm 厚不参与碰撞）
  const pave = (c0, r0, c1, r1, mat, uv = 4) => b.box(gx(c0), 0, gz(r0), gx(c1), 0.03, gz(r1), mat, { uv, collide: false });
  pave(4, 5, 13, 12, 'concrete');           // A 包点地面
  pave(21, 5, 30, 12, 'concrete');          // B 包点地面
  pave(15, 4, 19, 23, 'stone');             // 中路石板
  pave(0, 4, 3, 23, 'stone');               // A 大道
  pave(31, 4, 34, 23, 'stone');             // B 通道
  pave(9, 12, 13, 19, 'stone');             // A 小道
  pave(21, 12, 25, 19, 'stone');            // B 小道
  pave(3, 20, 31, 23, 'stone');             // CT 前沿

  // ── 建筑：按材质字符贪心合并成矩形 ──
  const visited = new Uint8Array(cols * rows);
  const buildings = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ch = at(c, r);
      if (!isWallChar(ch) || visited[r * cols + c]) continue;
      let c1 = c;
      while (c1 + 1 < cols && at(c1 + 1, r) === ch && !visited[r * cols + c1 + 1]) c1++;
      let r1 = r;
      grow: while (r1 + 1 < rows) {
        for (let cc = c; cc <= c1; cc++) {
          if (at(cc, r1 + 1) !== ch || visited[(r1 + 1) * cols + cc]) break grow;
        }
        r1++;
      }
      for (let rr = r; rr <= r1; rr++) for (let cc = c; cc <= c1; cc++) visited[rr * cols + cc] = 1;
      const x0 = gx(c), x1 = gx(c1 + 1), z0 = gz(r), z1 = gz(r1 + 1), H = WALL_H[ch];
      const mat = WALL_MAT[ch];
      b.box(x0, 0, z0, x1, H, z1, mat, { uv: 3.2 });
      buildings.push({ x0, x1, z0, z1, H, mat, ch });
    }
  }
  // 屋顶 + 墙脚石基（让建筑有"落地感"）
  for (const bd of buildings) {
    if (bd.H < 3) continue;
    b.box(bd.x0, bd.H, bd.z0, bd.x1, bd.H + 0.16, bd.z1, bd.ch === 'R' ? 'corrugated' : 'woodDark', { uv: 2.4, collide: false });
    b.box(bd.x0 - 0.05, 0, bd.z0 - 0.05, bd.x1 + 0.05, 0.5, bd.z1 + 0.05, 'stone', { uv: 2.2, collide: false });
  }

  // ── 窗洞：下方窗台 + 上方过梁（洞口可射击） ──
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (at(c, r) !== 'x') continue;
      const nb = [at(c - 1, r), at(c + 1, r), at(c, r - 1), at(c, r + 1)].find((ch) => ch && isWallChar(ch)) || 'W';
      const H = WALL_H[nb], mat = WALL_MAT[nb];
      b.box(gx(c), 0, gz(r), gx(c + 1), 1.05, gz(r + 1), mat, { uv: 3.2 });
      b.box(gx(c), 2.35, gz(r), gx(c + 1), H, gz(r + 1), mat, { uv: 3.2 });
      // 窗台石板
      b.box(gx(c) - 0.06, 1.05, gz(r) - 0.06, gx(c + 1) + 0.06, 1.12, gz(r + 1) + 0.06, 'stone', { collide: false });
    }
  }

  // ── 门洞过梁 + 遮阳棚 ──
  const done = new Uint8Array(cols * rows);
  const doors = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (at(c, r) !== 'd' || done[r * cols + c]) continue;
      // 先按横向找这一段门洞
      let c0 = c, c1 = c;
      while (at(c0 - 1, r) === 'd') c0--;
      while (at(c1 + 1, r) === 'd') c1++;
      let axis = null, r0 = r, r1 = r, H = 0;
      if (isWall(c0 - 1, r) && isWall(c1 + 1, r)) {
        axis = 'x';
        H = Math.max(hAt(c0 - 1, r), hAt(c1 + 1, r));
        for (let cc = c0; cc <= c1; cc++) done[r * cols + cc] = 1;
      } else {
        r0 = r; r1 = r;
        while (at(c, r0 - 1) === 'd') r0--;
        while (at(c, r1 + 1) === 'd') r1++;
        if (isWall(c, r0 - 1) && isWall(c, r1 + 1)) {
          axis = 'z';
          H = Math.max(hAt(c, r0 - 1), hAt(c, r1 + 1));
          for (let rr = r0; rr <= r1; rr++) done[rr * cols + c] = 1;
        }
      }
      if (!axis) { done[r * cols + c] = 1; continue; }
      const len = axis === 'x' ? c1 - c0 + 1 : r1 - r0 + 1;
      const y0 = len >= 3 ? 3.6 : 2.7;
      const x0 = gx(c0), x1 = gx(axis === 'x' ? c1 + 1 : c + 1);
      const z0 = gz(axis === 'z' ? r0 : r), z1 = gz(axis === 'z' ? r1 + 1 : r + 1);
      b.box(x0, y0, z0, x1, H, z1, 'plaster', { uv: 3.2 });
      doors.push({ axis, x0, x1, z0, z1, y0, c0, c1, r0, r1 });
      // 遮阳棚：门洞两侧若为空地就挑一侧挂一块帆布
      if (len <= 2) {
        const side = (axis === 'x' ? at(Math.floor((c0 + c1) / 2), r - 1) : at(c - 1, Math.floor((r0 + r1) / 2))) === '.' ? -1 : 1;
        const aw = 'canvasRed';
        if (axis === 'x') {
          const zz = side < 0 ? z0 - 1.3 : z1 + 1.3;
          b.box(x0 - 0.1, y0 + 0.02, Math.min(zz, side < 0 ? z0 : z1), x1 + 0.1, y0 + 0.12, Math.max(zz, side < 0 ? z0 : z1), aw, { collide: false });
        } else {
          const xx = side < 0 ? x0 - 1.3 : x1 + 1.3;
          b.box(Math.min(xx, side < 0 ? x0 : x1), y0 + 0.02, z0 - 0.1, Math.max(xx, side < 0 ? x0 : x1), y0 + 0.12, z1 + 0.1, aw, { collide: false });
        }
      }
    }
  }

  // ── 道具 ──
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ch = at(c, r), x = cx(c), z = cz(r);
      if (ch === 'c') {
        b.box(x - 0.65, 0, z - 0.65, x + 0.65, 1.3, z + 0.65, 'wood', { uv: 1.3, surface: 'wood' });
      } else if (ch === 'C') {
        b.box(x - 1.0, 0, z - 1.0, x + 1.0, 2.2, z + 1.0, 'woodDark', { uv: 2.0, surface: 'wood' });
        b.box(x - 0.55, 2.2, z - 0.5, x + 0.45, 3.0, z + 0.5, 'wood', { uv: 1.1, surface: 'wood' });
      } else if (ch === 'w') {
        b.box(x - 1.0, 0, z - 1.0, x + 1.0, 1.15, z + 1.0, 'stone', { uv: 2.2 });
      } else if (ch === 'b') {
        b.cylinder(x, z, 0.33, 0.95, 'metal', 0, 14);
      } else if (ch === 'p') {
        // 平台格先铺一层（整体平台在下面统一生成，避免重复）
      }
    }
  }
  // A 平台（cols 6–8, row 6）+ 两级台阶（每级 0.3m，角色可直接走上去）
  {
    const x0 = gx(6), x1 = gx(9), z0 = gz(6), z1 = gz(7);
    b.box(x0, 0, z0, x1, 0.9, z1, 'concrete', { uv: 3 });
    b.box(x0 - 0.45, 0, z0, x0, 0.6, z1, 'concrete', { uv: 3 });
    b.box(x0 - 0.9, 0, z0, x0 - 0.45, 0.3, z1, 'concrete', { uv: 3 });
    b.box(x0, 0, z1, x1, 0.6, z1 + 0.45, 'concrete', { uv: 3 });
    b.box(x0, 0, z1 + 0.45, x1, 0.3, z1 + 0.9, 'concrete', { uv: 3 });
    b.box(x0 + 2.6, 0.9, z0 + 0.5, x0 + 3.8, 2.1, z0 + 1.7, 'wood', { uv: 1.2, surface: 'wood' });
    b.box(x0 + 1.0, 0.9, z0 + 0.4, x0 + 1.9, 1.7, z0 + 1.3, 'wood', { uv: 0.9, surface: 'wood' });
  }

  // ── B 通道：铁皮顶隧道 ──
  b.box(gx(31), 3.3, gz(10), gx(34), 3.46, gz(16), 'corrugated', { uv: 2.4, collide: false });

  // ── 电线杆 + 电线 ──
  const poles = [[-3.7, -18], [-3.7, -4], [-3.7, 8], [3.7, 8], [3.7, -4], [3.7, -18], [-29.2, 5], [-29.2, -19], [29.2, -19], [29.2, 5]];
  for (const [x, z] of poles) b.cylinder(x, z, 0.13, 6.2, 'woodDark', 0, 8);
  const wire = (a, b2) => {
    const dx = b2[0] - a[0], dz = b2[1] - a[1];
    const len = Math.hypot(dx, dz);
    const geo = new THREE.BoxGeometry(0.025, 0.025, len);
    geo.rotateY(Math.atan2(dx, dz));
    geo.translate((a[0] + b2[0]) / 2, 6.05, (a[1] + b2[1]) / 2);
    b._push('metalDark', geo);
  };
  wire(poles[0], poles[1]); wire(poles[1], poles[2]); wire(poles[2], poles[3]);
  wire(poles[3], poles[4]); wire(poles[4], poles[5]); wire(poles[6], poles[7]);
  wire(poles[8], poles[9]);

  // ── 外围边界 + 远景天际线 ──
  b.box(-35, 0, -31, 35, 7, -30, 'stone', { uv: 3.4 });
  b.box(-35, 0, 30, 35, 7, 31, 'stone', { uv: 3.4 });
  b.box(-35, 0, -30, -34, 7, 30, 'stone', { uv: 3.4 });
  b.box(34, 0, -30, 35, 7, 30, 'stone', { uv: 3.4 });
  const sky = [
    [-36, -33, -24, -31, 10.5, 'plasterDark'], [-22, -33, -8, -31, 8.5, 'plaster'], [-6, -34, 6, -31, 12, 'plasterRed'],
    [8, -33, 22, -31, 9, 'plaster'], [24, -33, 36, -31, 11.5, 'plasterDark'],
    [-38, -30, -35, -12, 9.5, 'plaster'], [-38, -10, -35, 8, 11, 'plasterRed'], [-38, 10, -35, 30, 8.5, 'plasterDark'],
    [35, -30, 38, -8, 10, 'plasterRed'], [35, -6, 38, 12, 8.5, 'plaster'], [35, 14, 38, 30, 11, 'plasterDark'],
    [-30, 31, -14, 34, 9.5, 'plaster'], [-12, 31, 4, 34, 12, 'plasterDark'], [6, 31, 20, 34, 9, 'plasterRed'],
    [22, 31, 36, 34, 10.5, 'plaster'],
  ];
  for (const [x0, z0, x1, z1, h, mat] of sky) b.box(x0, 0, z0, x1, h, z1, mat, { uv: 4, collide: false });

  // ── 战术点 ──
  const P = (c, r, y = 0) => ({ x: gx(c) + 1, y, z: gz(r) + 1 });
  const sites = [
    { name: 'A', x: -19, z: -13, r: 3.2 },
    { name: 'B', x: 19, z: -13, r: 3.2 },
  ];
  const spawns = {
    T: [[15, 2], [16, 2], [18, 2], [14, 2], [19, 2], [15, 1], [18, 1], [16, 3], [19, 3], [14, 3]].map(([c, r]) => ({ ...P(c, r), yaw: Math.PI })),
    CT: [[15, 26], [16, 26], [18, 26], [14, 26], [19, 26], [15, 25], [18, 25], [16, 27], [19, 27], [14, 27]].map(([c, r]) => ({ ...P(c, r), yaw: 0 })),
  };
  const named = {
    t_spawn: P(16.5, 2), ct_spawn: P(16.5, 26),
    mid_arch: P(16.5, 4.5), mid_north: P(16.5, 7), mid_doors: P(16.5, 9.5), mid_south: P(16.5, 16), mid_ct: P(16.5, 21),
    a_long_n: P(1, 6), a_long: P(1, 10), a_long_s: P(1, 17), a_long_door: P(3.5, 7.5),
    a_site: P(7, 8.5), a_site_w: P(5, 8.5), a_site_e: P(10, 9), a_platform: P(7, 6, 0.9), a_short: P(10.5, 15),
    b_tun_n: P(32, 6), b_tun: P(32, 12), b_tun_s: P(32, 17), b_tun_door: P(30.5, 7.5),
    b_site: P(26, 8.5), b_site_w: P(23, 8.5), b_site_e: P(28, 9), b_short: P(22.5, 15),
    ct_a: P(4.5, 21), ct_b: P(28.5, 21), ct_mid: P(16.5, 24),
  };

  return { builder: b, bounds: B, sites, spawns, named, doors, buildings, grid: GRID, rows: ROWS };
}

/** 包点地标字母贴花（画在地面和墙上）。 */
export function makeSiteMark(letter) {
  const N = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const g = cv.getContext('2d');
  g.strokeStyle = 'rgba(210,60,40,0.9)';
  g.lineWidth = 12;
  g.beginPath(); g.arc(N / 2, N / 2, 104, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(215,70,45,0.92)';
  g.font = '900 150px "Arial Black", Impact, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(letter, N / 2, N / 2 + 8);
  // 做旧：随机擦掉一些
  g.globalCompositeOperation = 'destination-out';
  const rng = makeRng(letter.charCodeAt(0));
  for (let i = 0; i < 260; i++) {
    g.globalAlpha = rng.range(0.2, 0.8);
    g.beginPath(); g.arc(rng() * N, rng() * N, rng.range(1, 7), 0, Math.PI * 2); g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false, opacity: 0.85,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.renderOrder = 1;
  return mesh;
}
