// 投掷物（高爆手雷 / 闪光弹 / 烟雾弹）与 C4 炸弹系统。
//
// 只依赖宿主注入的 deps（scene / THREE / col / bus / particles / decals / audio），
// 自身不 import three：物理与判定全部用内置的轻量向量，只有可见物才用传入的 THREE 命名空间。
//
// 事件（照 docs/CONTRACTS.md 第 3 节）：
//   grenadeThrow   {actor, kind}
//   grenadeBounce  {pos, surface}
//   grenadeExplode {kind, pos}
//   smokeStart / smokeEnd {pos, id}
//   bombPlanted / bombDefused / bombExploded {site, pos, actor?}
//   bombBeep {pos, urgency}
// 另外两个契约表之外的补充事件：
//   flashed      {actor, amount, duration}   —— 致盲通知（actor.flashBlind 由本模块独占写入）
//   explosionFx  {pos, radius}              —— C4 爆炸，宿主据此放特效 / 镜头冲击

// ───────────────────────────── 常量 ─────────────────────────────
const GRAVITY = 20;          // m/s²
const RADIUS = 0.06;         // 投掷物球半径
const SUBSTEP = 0.08;        // 扫掠子步上限（< 0.15m，高速不穿薄墙）
const REST = 0.45;           // 恢复系数
const REST_SAND = 0.3;       // 沙地恢复系数
const FRICTION = 0.72;       // 撞击时的切向摩擦
const AIR_DRAG = 0.04;       // 空气阻力（很小）
const ROLL_DRAG = 2.0;       // 贴地滚动衰减（1/s）
const REST_VN = 0.6;         // 落地法向速度低于此值 → 不再弹起，转入滚动
const BOUNCE_EVENT_VN = 1.2; // 撞击法向速度超过此值才发 grenadeBounce（避免滚动刷屏）
const STOP_SPEED = 0.08;     // 贴地且水平速度低于此值 → 停住
const MAX_SPEED = 100;       // 速度上限（防止异常输入导致子步爆炸）

const FUSE_HE = 1.6;
const FUSE_FLASH = 1.4;

const HE_RADIUS = 8;
const HE_DAMAGE = 98;
const WALL_MULT = 0.25;      // 被墙挡住时的伤害系数

const FLASH_RANGE = 30;
const COS_FRONT = Math.cos(70 * Math.PI / 180);   // ±70° 内算正前方
const COS_SIDE = Math.cos(110 * Math.PI / 180);   // 70°~110° 侧面，更大角度算背后

const SMOKE_DELAY = 1.0;     // 停稳后多久起烟
const SMOKE_LIFE = 14;
const SMOKE_FADE = 3;        // 最后 3 秒变稀
const SMOKE_R0 = 1.5;
const SMOKE_R1 = 4.5;
const SMOKE_GROW = 2;        // 2 秒涨满
const SMOKE_RISE = 1.2;      // 烟心在落点上方 1.2m
const SMOKE_BLOCK = 0.35;    // 浓度低于 35% 不再遮挡
const SMOKE_PUFF_DT = 0.08;
const SMOKE_FORCE = 5;       // 烟雾弹最多飞这么久就强制起烟（兜底）

const BOMB_TIME = 40;
const BOMB_RADIUS = 22;
const BOMB_DAMAGE = 500;
const BEEP_MAX = 1.0;
const BEEP_MIN = 0.12;
const DEFUSE_TIME = 7;
const DEFUSE_DIST = 1.3;

const MAX_STEP = 1 / 30;     // 单次内部步长上限（卡顿时 update 会拆成多步）
const MAX_FRAME = 1.0;       // 单帧最多推进的时间

// ───────────────────────────── 内部工具 ─────────────────────────────
/** 轻量向量：够 raycast / lineOfSight / particles / decals 用，不依赖 three。 */
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }
  clone() { return new V3(this.x, this.y, this.z); }
  add(o) { this.x += o.x; this.y += o.y; this.z += o.z; return this; }
  sub(o) { this.x -= o.x; this.y -= o.y; this.z -= o.z; return this; }
  addScaledVector(d, s) { this.x += d.x * s; this.y += d.y * s; this.z += d.z * s; return this; }
  subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() {
    const l = this.length();
    if (l > 1e-9) { this.x /= l; this.y /= l; this.z /= l; }
    return this;
  }
  dot(o) { return this.x * o.x + this.y * o.y + this.z * o.z; }
  distanceTo(o) { const dx = this.x - o.x, dy = this.y - o.y, dz = this.z - o.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
  fromArray(a, o = 0) { this.x = a[o]; this.y = a[o + 1]; this.z = a[o + 2]; return this; }
  toArray(a = [], o = 0) { a[o] = this.x; a[o + 1] = this.y; a[o + 2] = this.z; return a; }
}

const _o = new V3();          // 射线起点
const _d = new V3();          // 射线方向
const _hit = { t: 0, point: new V3(), normal: new V3(), box: null, surface: 'sand' };
const _v = new V3();          // 传给 particles / decals 的位置
const _up = new V3(0, 1, 0);
const _eye = new V3();
const _chest = new V3();
const _qi = [];
const _impactOpts = { surface: 'sand', strength: 1 };

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth01 = (t) => t * t * (3 - 2 * t);

export class GrenadeSystem {
  /**
   * @param {{ scene, THREE, col, bus, particles, decals, audio?, bounds? }} deps
   *   scene:     THREE.Scene（投掷物 / 烟雾 / 炸弹的可见物体会加进来）
   *   THREE:     three 命名空间（由宿主传入，避免本模块直接依赖 vendor 路径）
   *   col:       Collision 实例（col.raycast / col.move / col.lineOfSight / col.groundHeight / col.pointInside）
   *   bus:       事件总线
   *   particles: 粒子系统（impact / explosion / smokePuff / update）——没有就传 null
   *   decals:    贴花系统（bullet / bloodSplat）——没有就传 null
   *   audio:     音效系统（可选；只在传了它时才出声，否则由宿主监听总线事件发声）
   *   bounds:    可选 {minX,maxX,minZ,maxZ}；缺省取碰撞盒里 XZ 面积最大的地面盒
   */
  constructor(deps) {
    const d = deps || {};
    this.scene = d.scene || null;
    this.THREE = d.THREE || null;
    this.col = d.col || null;
    this.bus = d.bus || null;
    this.particles = d.particles || null;
    this.decals = d.decals || null;
    this.audio = d.audio || null;
    this.bounds = this._resolveBounds(d.bounds);

    this._grenades = [];
    this._smokes = [];
    this._bombs = [];
    this._bomb = null;          // 当前炸弹（dropped / planted / 终态），carried 时为 null
    this._nextId = 1;
    this._time = 0;
    this._lastDt = 0;
    this._defuseAt = -1e9;
    this._defuseRet = { progress01: 0, done: false };   // 复用，避免每帧分配
    this._meshPool = [];
    this._shared = null;
    this._errCount = 0;         // 被静默吞掉的内部异常次数（诊断用，正常应恒为 0）
    this._lastErr = null;
  }

  /** 当前烟雾体积列表 [{id, x,y,z, r, age, life, density}]（调试 / 渲染用）。 */
  get smokes() { return this._smokes; }
  /** 场上所有 C4 [{id, x,y,z, site, state, timeLeft, defuser, defuseProgress}]。 */
  get bombs() { return this._bombs; }
  /** 飞行中的投掷物（只读调试用）：[{id, kind, x,y,z, vx,vy,vz, age, bounces, grounded, stopped}]。 */
  get grenades() { return this._grenades; }
  /** 诊断：被静默降级吞掉的内部异常次数 / 最近一次异常。 */
  get errorCount() { return this._errCount; }
  get lastError() { return this._lastErr; }

  _resolveBounds(b) {
    if (b && isNum(b.minX) && isNum(b.maxX) && isNum(b.minZ) && isNum(b.maxZ)) {
      return { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
    }
    const col = this.col;
    if (!col || !Array.isArray(col.boxes)) return null;
    // XZ 面积最大的盒子就是整张地面，它的外沿即地图可活动范围
    let best = null, bestArea = 0;
    for (let i = 0; i < col.boxes.length; i++) {
      const bx = col.boxes[i];
      if (!bx || !bx.min || !bx.max) continue;
      const a = (bx.max[0] - bx.min[0]) * (bx.max[2] - bx.min[2]);
      if (a > bestArea) { bestArea = a; best = bx; }
    }
    return best ? { minX: best.min[0], maxX: best.max[0], minZ: best.min[2], maxZ: best.max[2] } : null;
  }

  // ───────────────────────────── 对外 API ─────────────────────────────

  /**
   * 投出一枚。velocity 为世界空间初速度（由宿主按 yaw/pitch + 力度算好）。
   * fuse 省略时按种类取默认：he 1.6s / flash 1.4s / smoke 无引信（落地停稳后 1s 起烟）。
   * 显式传入的 fuse 优先；但 flash 传签名默认值 1.6 视为未指定（契约里闪光弹是 1.4s）。
   * @returns {number} id；参数无效时返回 -1
   */
  throw(kind, actor, origin, velocity, fuse) {
    try {
      if (kind !== 'he' && kind !== 'flash' && kind !== 'smoke') return -1;
      if (!origin || !velocity) return -1;
      const explicit = isNum(fuse) && fuse > 0 && !(kind === 'flash' && Math.abs(fuse - FUSE_HE) < 1e-6);
      const g = {
        id: this._nextId++,
        kind,
        actor: actor || null,
        x: num(origin.x), y: num(origin.y), z: num(origin.z),
        vx: num(velocity.x), vy: num(velocity.y), vz: num(velocity.z),
        fuse: kind === 'smoke' ? Infinity : (explicit ? fuse : (kind === 'flash' ? FUSE_FLASH : FUSE_HE)),
        age: 0,
        restT: 0,
        bounces: 0,
        grounded: false,
        stopped: false,
        mesh: null,
      };
      g.mesh = this._acquireGrenadeMesh(kind);
      if (g.mesh) g.mesh.position.set(g.x, g.y, g.z);
      this._grenades.push(g);
      this._emit('grenadeThrow', { actor: actor || null, kind });
      this._sfx('grenadeThrow', { pos: { x: g.x, y: g.y, z: g.z } });
      return g.id;
    } catch (e) { this._fail(e); return -1; }
  }

  /** 场上是否有烟雾遮挡了 a→b 的视线（Bot 与玩家视野判定用）。 */
  smokeBlocks(a, b) {
    try {
      if (!a || !b) return false;
      const smokes = this._smokes;
      const abx = num(b.x) - num(a.x), aby = num(b.y) - num(a.y), abz = num(b.z) - num(a.z);
      const len2 = abx * abx + aby * aby + abz * abz;
      for (let i = 0; i < smokes.length; i++) {
        const s = smokes[i];
        if (s.density < SMOKE_BLOCK) continue;
        const rr = s.r * s.density;
        let t = 0;
        if (len2 > 1e-9) t = ((s.x - a.x) * abx + (s.y - a.y) * aby + (s.z - a.z) * abz) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = a.x + abx * t - s.x, dy = a.y + aby * t - s.y, dz = a.z + abz * t - s.z;
        if (dx * dx + dy * dy + dz * dz <= rr * rr) return true;
      }
      return false;
    } catch (e) { this._fail(e); return false; }
  }

  /** 某点是否在烟雾内。 */
  inSmoke(p) {
    try {
      if (!p) return false;
      const smokes = this._smokes;
      const x = num(p.x), y = num(p.y), z = num(p.z);
      for (let i = 0; i < smokes.length; i++) {
        const s = smokes[i];
        if (s.density < SMOKE_BLOCK) continue;
        const rr = s.r * s.density;
        const dx = x - s.x, dy = y - s.y, dz = z - s.z;
        if (dx * dx + dy * dy + dz * dz <= rr * rr) return true;
      }
      return false;
    } catch (e) { this._fail(e); return false; }
  }

  /** 在包点内安放成功时调用（由 Match 在读条完成后调用）。site: 'A'|'B' 或 {name}。 */
  plant(actor, site) {
    try {
      if (!actor) return false;
      const cur = this._bomb;
      if (cur && cur.state === 'planted') return false;
      const p = actor.pos || {};
      const x = num(p.x), z = num(p.z);
      let y = num(p.y);
      if (this.col) {
        const gy = this.col.groundHeight(x, z, 0.1, y + 0.3);
        if (isNum(gy)) y = gy;
      }
      const name = (site && typeof site === 'object' ? site.name : site) || 'A';
      const b = this._makeBomb(x, y, z, name, 'planted');
      b.planter = actor;
      this._bomb = b;
      this._bombs.push(b);
      actor.hasBomb = false;
      const pos = { x, y, z };
      this._emit('bombPlanted', { site: b.site, pos, actor });
      this._sfx('bombPlant', { pos });
      return true;
    } catch (e) { this._fail(e); return false; }
  }

  /** 持有者死亡：炸弹掉在原地。 */
  drop(actor) {
    try {
      if (!actor) return false;
      const p = actor.pos || {};
      const x = num(p.x), z = num(p.z);
      let y = num(p.y);
      if (this.col) {
        const gy = this.col.groundHeight(x, z, 0.1, y + 0.3);
        if (isNum(gy)) y = gy;
      }
      const cur = this._bomb;
      if (cur && cur.state === 'planted') return false;
      if (cur && cur.state === 'dropped') { cur.x = x; cur.y = y; cur.z = z; this._placeBombMesh(cur); }
      else {
        const b = this._makeBomb(x, y, z, null, 'dropped');
        this._bomb = b;
        this._bombs.push(b);
      }
      actor.hasBomb = false;
      return true;
    } catch (e) { this._fail(e); return false; }
  }

  /** T 捡起掉落的炸弹 → actor.hasBomb = true。 */
  pickup(actor) {
    try {
      const b = this._bomb;
      if (!actor || !b || b.state !== 'dropped') return false;
      if (actor.team && actor.team !== 'T') return false;
      b.state = 'carried';
      const i = this._bombs.indexOf(b);
      if (i >= 0) this._bombs.splice(i, 1);
      this._releaseBombMesh(b);
      this._bomb = null;
      actor.hasBomb = true;
      return true;
    } catch (e) { this._fail(e); return false; }
  }

  /**
   * Match 每帧在「有人按住 use 且在炸弹 1.3m 内」时调用。
   * 需要连续 7 秒；中断（不再调用 / cancelDefuse / 换人 / 走出范围 / 拆除者死亡）则 progress 归零。
   * @returns {{progress01:number, done:boolean}} 复用对象，不要长持
   */
  defuse(actor, dt) {
    const ret = this._defuseRet;
    ret.progress01 = 0; ret.done = false;
    try {
      const b = this._bomb;
      if (!actor || !b || b.state !== 'planted') return ret;
      if (actor.alive === false) { this.cancelDefuse(); return ret; }
      const p = actor.pos || {};
      const dx = num(p.x) - b.x, dy = num(p.y) - b.y, dz = num(p.z) - b.z;
      if (dx * dx + dy * dy + dz * dz > DEFUSE_DIST * DEFUSE_DIST) { this.cancelDefuse(); return ret; }
      if (b.defuser !== actor) { b.defuser = actor; b.defuseProgress = 0; }
      this._defuseAt = this._time;
      b.defuseProgress += num(dt) / DEFUSE_TIME;
      if (b.defuseProgress >= 1) {
        b.defuseProgress = 1;
        b.state = 'defused';
        b.defuser = null;
        this._defuseAt = -1e9;
        const pos = { x: b.x, y: b.y, z: b.z };
        this._emit('bombDefused', { site: b.site, pos, actor });
        this._sfx('bombDefused', { pos });
        this._paintBombLed(b);
        ret.progress01 = 1; ret.done = true;
        return ret;
      }
      ret.progress01 = b.defuseProgress;
      return ret;
    } catch (e) { this._fail(e); return ret; }
  }

  /** 拆除者松手 / 死亡 / 被击杀。 */
  cancelDefuse() {
    const b = this._bomb;
    if (b && b.state === 'planted') { b.defuseProgress = 0; b.defuser = null; }
    this._defuseAt = -1e9;
  }

  /** 每帧推进。actors：全部 Actor（爆炸伤害 / 闪光 / 拆除判定用）。 */
  update(dt, actors) {
    try {
      if (!isNum(dt) || dt <= 0) return;
      const total = dt > MAX_FRAME ? MAX_FRAME : dt;
      this._lastDt = total;
      // 卡顿时拆成多个 ≤1/30s 的小步，引信 / 滴答 / 扫掠都不受帧率影响
      const n = Math.max(1, Math.ceil(total / MAX_STEP));
      const h = total / n;
      for (let i = 0; i < n; i++) this._tick(h, actors);
    } catch (e) { this._fail(e); }
  }

  /** 回合重置：移除所有投掷物、烟雾、炸弹。 */
  clear() {
    try {
      const gs = this._grenades;
      for (let i = 0; i < gs.length; i++) this._releaseGrenadeMesh(gs[i]);
      gs.length = 0;
      const smokes = this._smokes;
      for (let i = 0; i < smokes.length; i++) this._endSmoke(smokes[i], true);
      smokes.length = 0;
      const bombs = this._bombs;
      for (let i = 0; i < bombs.length; i++) this._releaseBombMesh(bombs[i]);
      bombs.length = 0;
      this._bomb = null;
      this._defuseAt = -1e9;
    } catch (e) { this._fail(e); }
  }

  // ───────────────────────────── 每步推进 ─────────────────────────────

  _tick(h, actors) {
    this._time += h;

    // 1) 先衰减已有的致盲；本步新爆炸写入的值从下一步开始衰减
    if (actors) this._decayFlash(actors, h);

    // 2) 投掷物（数组 + swap-remove）
    const gs = this._grenades;
    for (let i = gs.length - 1; i >= 0; i--) {
      const g = gs[i];
      const wasStopped = g.stopped;
      g.age += h;
      if (!g.stopped) this._stepGrenade(g, h);
      if (g.mesh) g.mesh.position.set(g.x, g.y, g.z);
      let done = false;
      if (g.kind === 'smoke') {
        // 停稳的那一刻算 t=0，从下一步开始计 1.0s
        if (wasStopped || g.age > SMOKE_FORCE) g.restT += h;
        if (g.restT >= SMOKE_DELAY - 1e-9) { this._startSmoke(g); done = true; }
      } else if (g.age >= g.fuse) {
        if (g.kind === 'he') this._explodeHe(g, actors);
        else this._explodeFlash(g, actors);
        done = true;
      }
      if (done) {
        if (g.kind !== 'smoke') this._releaseGrenadeMesh(g);
        gs[i] = gs[gs.length - 1];
        gs.pop();
      }
    }

    // 3) 烟雾
    const smokes = this._smokes;
    for (let i = smokes.length - 1; i >= 0; i--) {
      const s = smokes[i];
      if (s.born) s.born = false; else s.age += h;      // 出生当步不计时，寿命正好 life
      if (s.age >= s.life) {
        this._endSmoke(s, false);
        smokes[i] = smokes[smokes.length - 1];
        smokes.pop();
        continue;
      }
      s.r = SMOKE_R0 + (SMOKE_R1 - SMOKE_R0) * smooth01(clamp01(s.age / SMOKE_GROW));
      let dens = clamp01((s.age + 0.05) / 0.5);
      if (s.age > s.life - SMOKE_FADE) dens *= clamp01((s.life - s.age) / SMOKE_FADE);
      s.density = dens;
      if (s.mesh) {
        s.mesh.scale.setScalar(s.r);
        s.mesh.material.opacity = (this.particles ? 0.18 : 0.42) * dens;
        s.mesh.visible = dens > 0.02;
      }
      s.puffT -= h;
      if (s.puffT <= 0) {
        s.puffT += SMOKE_PUFF_DT;
        if (s.puffT < 0) s.puffT = 0;
        const P = this.particles;
        if (P && typeof P.smokePuff === 'function') {
          try { P.smokePuff(_v.set(s.x, s.y - 0.6, s.z), s.r * 0.75, 1 + 2 * dens); } catch (e) { /* 静默 */ }
        }
      }
    }

    // 4) 炸弹
    const b = this._bomb;
    if (b && b.state === 'planted') {
      // 一段时间没人继续拆（或拆除者死了）→ 视为松手，进度归零
      const idle = this._time - this._defuseAt;
      if (b.defuser && (idle > Math.max(0.1, this._lastDt * 2.5) || b.defuser.alive === false)) this.cancelDefuse();
      b.timeLeft -= h;
      const urgency = clamp01(1 - b.timeLeft / BOMB_TIME);
      b.beepT -= h;
      if (b.beepT <= 0) {
        // 间隔从 1.0s 线性缩到 0.12s；量化到本帧步长，实际间隔随 urgency 单调不增
        const interval = BEEP_MAX - (BEEP_MAX - BEEP_MIN) * urgency;
        const q = h > 1e-6 ? h : 1e-6;
        const steps = Math.ceil(interval / q - 1e-9);
        b.beepT = steps * q;
        b.ledT = 0.07;
        const pos = { x: b.x, y: b.y, z: b.z };
        this._emit('bombBeep', { pos, urgency });
        this._sfx('bombBeep', { pos, urgency });
      }
      if (b.ledT > 0) b.ledT -= h;
      this._paintBombLed(b);
      if (b.timeLeft <= 0) this._explodeBomb(b, actors);
    } else if (b && b.ledT > 0) {
      b.ledT -= h;
      this._paintBombLed(b);
    }
  }

  // ───────────────────────────── 投掷物物理 ─────────────────────────────

  _stepGrenade(g, dt) {
    const col = this.col;
    if (!col) { g.stopped = true; return; }

    // 空气阻力 + 重力（贴地时不再受重力，避免缓慢下沉）
    const drag = 1 - AIR_DRAG * dt;
    g.vx *= drag; g.vz *= drag;
    if (g.grounded && g.vy <= 0) g.vy = 0;
    else g.vy = g.vy * drag - GRAVITY * dt;
    let sp = Math.hypot(g.vx, g.vy, g.vz);
    if (sp > MAX_SPEED) {
      const k = MAX_SPEED / sp;
      g.vx *= k; g.vy *= k; g.vz *= k;
      sp = MAX_SPEED;
    }

    if (sp > 1e-6) {
      // 位移拆成不超过 SUBSTEP 的子步，高速不穿墙
      const n = Math.max(1, Math.ceil((sp * dt) / SUBSTEP));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        const dx = g.vx * h, dy = g.vy * h, dz = g.vz * h;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-7) break;
        _o.set(g.x, g.y, g.z);
        _d.set(dx / len, dy / len, dz / len);
        // 球体扫掠：先让球心射线打到表面，再按法向夹角退 RADIUS/|n·d| 得到球面接触距离。
        const hit = col.raycast(_o, _d, len + RADIUS * 8, _hit);
        let adv = len, contact = false, graze = false;
        if (hit) {
          const cosN = -(_d.x * hit.normal.x + _d.y * hit.normal.y + _d.z * hit.normal.z);
          if (cosN > 0.12) {
            const tc = hit.t - RADIUS / cosN;
            if (tc < len) { adv = tc > 0 ? tc : 0; contact = true; }
          } else {
            // 掠射（夹角 > ~83°）：球心贴到表面就停，再沿法向推出一个半径，绝不进入盒内
            adv = hit.t > 0 ? (hit.t < len ? hit.t : len) : 0;
            contact = true;
            graze = true;
          }
        }
        g.x += _d.x * adv; g.y += _d.y * adv; g.z += _d.z * adv;
        if (graze) {
          g.x += hit.normal.x * RADIUS; g.y += hit.normal.y * RADIUS; g.z += hit.normal.z * RADIUS;
        }
        if (contact) {
          const nx = hit.normal.x, ny = hit.normal.y, nz = hit.normal.z;
          const vn = g.vx * nx + g.vy * ny + g.vz * nz;
          if (vn < 0) this._impact(g, vn, nx, ny, nz, hit.surface || 'sand');
        }
        this._unstick(g);
      }
    }

    // 落地探测：正下方一个半径多一点有地面 → 贴地 / 把压进地面的球提出来
    _o.set(g.x, g.y, g.z);
    _d.set(0, -1, 0);
    const down = col.raycast(_o, _d, RADIUS + 0.03, _hit);
    if (down && down.normal.y > 0.7) {
      const pen = down.t < RADIUS - 1e-3;
      if (pen) g.y = down.point.y + RADIUS;      // 浅角度扫掠没拦住的那一点陷入
      if (g.vy > 0.01) {
        g.grounded = false;                       // 弹起来了
      } else {
        if (pen && g.vy < 0) this._impact(g, g.vy, 0, 1, 0, down.surface || 'sand');
        if (g.vy > 0.01) {
          g.grounded = false;                     // 陷入后又被弹起
        } else {
          g.vy = 0;
          g.grounded = true;
          g.y = down.point.y + RADIUS;            // 贴到地面（滚到台阶边缘外才脱手）
          this._unstick(g);
          const k = Math.exp(-ROLL_DRAG * dt);
          g.vx *= k; g.vz *= k;
          if (Math.hypot(g.vx, g.vz) < STOP_SPEED) {
            g.vx = 0; g.vy = 0; g.vz = 0;
            g.stopped = true;
          }
        }
      }
    } else {
      g.grounded = false;
    }
  }

  /**
   * 一次撞击：v' = v - (1+e)(v·n)n，切向再乘摩擦。
   * 落地且法向速度很小 → 不弹起，转入贴地滚动。
   */
  _impact(g, vn, nx, ny, nz, surface) {
    const tx = g.vx - vn * nx, ty = g.vy - vn * ny, tz = g.vz - vn * nz;
    if (-vn < REST_VN && ny > 0.7) {
      g.vx = tx * FRICTION; g.vy = 0; g.vz = tz * FRICTION;
      g.grounded = true;
      return;
    }
    const e = surface === 'sand' ? REST_SAND : REST;
    g.vx = tx * FRICTION - e * vn * nx;
    g.vy = ty * FRICTION - e * vn * ny;
    g.vz = tz * FRICTION - e * vn * nz;
    g.bounces++;
    if (-vn > BOUNCE_EVENT_VN) {
      const pos = { x: g.x, y: g.y, z: g.z };
      this._emit('grenadeBounce', { pos, surface });
      this._sfx('grenadeBounce', { pos });
      const P = this.particles;
      if (P && typeof P.impact === 'function') {
        _impactOpts.surface = surface;
        _impactOpts.strength = clamp01(-vn / 8);
        try { P.impact(_v.set(g.x - nx * RADIUS, g.y - ny * RADIUS, g.z - nz * RADIUS), _hit.normal, _impactOpts); } catch (e) { /* 静默 */ }
      }
    }
  }

  /** 安全网：出界拉回、陷入盒内推出。保证不穿出地图、不卡进墙里。 */
  _unstick(g) {
    const col = this.col;
    const b = this.bounds;
    if (b) {
      const x0 = b.minX + RADIUS, x1 = b.maxX - RADIUS, z0 = b.minZ + RADIUS, z1 = b.maxZ - RADIUS;
      if (g.x < x0) { g.x = x0; if (g.vx < 0) g.vx = -g.vx * REST; }
      else if (g.x > x1) { g.x = x1; if (g.vx > 0) g.vx = -g.vx * REST; }
      if (g.z < z0) { g.z = z0; if (g.vz < 0) g.vz = -g.vz * REST; }
      else if (g.z > z1) { g.z = z1; if (g.vz > 0) g.vz = -g.vz * REST; }
    }
    if (g.y > 60) { g.y = 60; if (g.vy > 0) g.vy = 0; }
    // 最多推 4 次：叠放的盒子（箱子上面还有箱子）要一层层推出来
    for (let pass = 0; pass < 4; pass++) {
      if (!col.pointInside(g.x, g.y, g.z)) return;
      const idx = col.query(g.x, g.z, g.x, g.z, _qi);
      let moved = false;
      for (let k = 0; k < idx.length; k++) {
        const bx = col.boxes[idx[k]];
        if (!bx) continue;
        const mn = bx.min, mx = bx.max;
        if (!(g.x > mn[0] && g.x < mx[0] && g.y > mn[1] && g.y < mx[1] && g.z > mn[2] && g.z < mx[2])) continue;
        // 找最近的、且推出后仍在地图内的面（不往地下推、不往地图外推）
        const dx0 = g.x - mn[0], dx1 = mx[0] - g.x, dy1 = mx[1] - g.y, dz0 = g.z - mn[2], dz1 = mx[2] - g.z;
        let m = dy1, ax = 1, sgn = 1;
        const okX0 = !b || mn[0] - RADIUS >= b.minX, okX1 = !b || mx[0] + RADIUS <= b.maxX;
        const okZ0 = !b || mn[2] - RADIUS >= b.minZ, okZ1 = !b || mx[2] + RADIUS <= b.maxZ;
        if (okX0 && dx0 < m) { m = dx0; ax = 0; sgn = -1; }
        if (okX1 && dx1 < m) { m = dx1; ax = 0; sgn = 1; }
        if (okZ0 && dz0 < m) { m = dz0; ax = 2; sgn = -1; }
        if (okZ1 && dz1 < m) { m = dz1; ax = 2; sgn = 1; }
        if (ax === 0) { g.x = sgn < 0 ? mn[0] - RADIUS : mx[0] + RADIUS; if (g.vx * sgn < 0) g.vx = -g.vx * 0.3; }
        else if (ax === 1) { g.y = mx[1] + RADIUS; if (g.vy < 0) g.vy = -g.vy * 0.3; }
        else { g.z = sgn < 0 ? mn[2] - RADIUS : mx[2] + RADIUS; if (g.vz * sgn < 0) g.vz = -g.vz * 0.3; }
        moved = true;
        break;
      }
      if (!moved) return;
    }
  }

  // ───────────────────────────── 爆炸与效果 ─────────────────────────────

  _explodeHe(g, actors) {
    const pos = { x: g.x, y: g.y, z: g.z };
    this._emit('grenadeExplode', { kind: 'he', pos });
    this._sfx('explosion', { pos });

    const P = this.particles;
    if (P && typeof P.explosion === 'function') { try { P.explosion(pos, 6); } catch (e) { /* 静默 */ } }

    // 地面焦痕（拿弹坑贴花当焦痕用）
    const D = this.decals;
    if (D && typeof D.bullet === 'function') {
      try {
        let gy = g.y - RADIUS;
        if (this.col) {
          const h = this.col.groundHeight(g.x, g.z, 0.05, g.y + 0.1);
          if (isNum(h)) gy = h;
        }
        D.bullet(_v.set(g.x, gy, g.z), _up, 2.2);
      } catch (e) { /* 静默 */ }
    }

    if (!actors || !this.col) return;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!a || !a.alive || !a.pos) continue;
      const p = a.pos;
      _chest.set(num(p.x), num(p.y) + 1.2 - 0.4 * num(a.crouch), num(p.z));
      const dx = _chest.x - g.x, dy = _chest.y - g.y, dz = _chest.z - g.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d >= HE_RADIUS) continue;
      let dmg = HE_DAMAGE * (1 - d / HE_RADIUS);
      _o.set(g.x, g.y, g.z);
      if (!this.col.lineOfSight(_o, _chest)) dmg *= WALL_MULT;   // 墙后 ×0.25
      if (dmg < 0.01) continue;
      const inv = d > 1e-4 ? 1 / d : 0;
      const dir = inv > 0 ? { x: dx * inv, y: dy * inv, z: dz * inv } : { x: 0, y: 1, z: 0 };
      this._hurt(a, dmg, g.actor, dir, 'he');
    }
  }

  _explodeFlash(g, actors) {
    const pos = { x: g.x, y: g.y, z: g.z };
    this._emit('grenadeExplode', { kind: 'flash', pos });
    this._sfx('explosion', { pos });

    // 一次强闪光：优先用 particles 的强光方法，否则往它的 muzzle 池里补一个大光斑
    const P = this.particles;
    if (P) {
      try {
        if (typeof P.flashBurst === 'function') P.flashBurst(pos);
        else if (typeof P.flash === 'function') P.flash(pos, 1);
        else if (typeof P._emit === 'function') {
          P._emit('muzzle', { x: pos.x, y: pos.y + 0.2, z: pos.z, life: 0.22, size0: 16, size1: 5, r: 1, g: 1, b: 1, alpha: 1 });
        }
      } catch (e) { /* 静默 */ }
    }

    if (!actors || !this.col) return;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!a || !a.alive) continue;
      if (typeof a.eyePos === 'function') a.eyePos(_eye);
      else if (a.pos) _eye.set(num(a.pos.x), num(a.pos.y) + 1.62, num(a.pos.z));
      else continue;
      const dx = g.x - _eye.x, dy = g.y - _eye.y, dz = g.z - _eye.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > FLASH_RANGE) continue;
      _o.set(g.x, g.y, g.z);
      if (!this.col.lineOfSight(_o, _eye)) continue;      // 墙后不致盲
      let amount = clamp01(1.6 - (d / FLASH_RANGE) * 1.1);
      // 方向因子：爆心在正前方 ±70° ×1.0，侧面 ×0.6，背后 ×0.25
      let factor = 0.25;
      if (d > 1e-4) {
        const yaw = num(a.yaw), pitch = num(a.pitch);
        const cp = Math.cos(pitch);
        const ax = -Math.sin(yaw) * cp, ay = Math.sin(pitch), az = -Math.cos(yaw) * cp;
        const cosA = (dx * ax + dy * ay + dz * az) / d;
        if (cosA >= COS_FRONT) factor = 1;
        else if (cosA >= COS_SIDE) factor = 0.6;
      }
      amount *= factor;
      if (amount < 0.01) continue;
      const duration = 0.6 + amount * 3.6;
      const cur = a.flashBlind;
      if (!cur || amount >= num(cur.amount)) a.flashBlind = { amount, time: duration };
      this._emit('flashed', { actor: a, amount, duration });
    }
  }

  _hurt(actor, dmg, attacker, dir, weaponId) {
    if (typeof actor.applyDamage !== 'function') return;
    try {
      actor.applyDamage(dmg, { attacker: attacker || null, part: 'chest', dir, weaponId, headshot: false, wallbang: false });
    } catch (e) { /* 静默 */ }
  }

  /** 致盲衰减：amount 随剩余时间线性衰减到 0（只动契约里的 amount / time 两个字段）。 */
  _decayFlash(actors, dt) {
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!a) continue;
      const fb = a.flashBlind;
      if (!fb || !(fb.time > 0)) continue;
      const t1 = fb.time - dt;
      if (t1 <= 0) { fb.time = 0; fb.amount = 0; a.flashBlind = null; }
      else { fb.amount = num(fb.amount) * (t1 / fb.time); fb.time = t1; }   // 逐帧连乘恰好等于线性
    }
  }

  // ───────────────────────────── 烟雾 ─────────────────────────────

  _startSmoke(g) {
    const groundY = g.y - RADIUS;
    const s = {
      id: this._nextId++,
      x: g.x, y: groundY + SMOKE_RISE, z: g.z,
      r: SMOKE_R0,
      age: 0,
      life: SMOKE_LIFE,
      density: 0,
      puffT: 0,
      born: true,
      mesh: null,
      shell: g.mesh,          // 弹体留在地上，烟雾散尽时一起回收
    };
    g.mesh = null;
    if (this.THREE && this.scene) {
      try {
        const T = this.THREE;
        const sh = this._shared || this._initShared();
        const mat = new T.MeshBasicMaterial({ color: 0xd2d2d0, transparent: true, opacity: 0, depthWrite: false });
        const mesh = new T.Mesh(sh.smokeGeo, mat);
        mesh.position.set(s.x, s.y, s.z);
        mesh.scale.setScalar(s.r);
        mesh.renderOrder = 3;
        mesh.visible = false;
        this.scene.add(mesh);
        s.mesh = mesh;
      } catch (e) { s.mesh = null; }
    }
    this._smokes.push(s);
    this._emit('smokeStart', { pos: { x: s.x, y: s.y, z: s.z }, id: s.id });
    this._sfx('grenadeBounce', { pos: { x: s.x, y: groundY, z: s.z } });
    return s;
  }

  _endSmoke(s, silent) {
    if (s.mesh) {
      try { if (this.scene) this.scene.remove(s.mesh); s.mesh.material.dispose(); } catch (e) { /* 静默 */ }
      s.mesh = null;
    }
    if (s.shell) { this._releaseGrenadeMesh({ mesh: s.shell }); s.shell = null; }
    if (!silent) this._emit('smokeEnd', { pos: { x: s.x, y: s.y, z: s.z }, id: s.id });
  }

  // ───────────────────────────── 炸弹 ─────────────────────────────

  _makeBomb(x, y, z, site, state) {
    const b = {
      id: this._nextId++,
      x, y, z,
      site: site || null,
      state,
      timeLeft: BOMB_TIME,
      defuser: null,
      defuseProgress: 0,
      planter: null,
      beepT: 0,
      ledT: 0,
      mesh: null,
      led: null,
    };
    if (this.THREE && this.scene) {
      try {
        const T = this.THREE;
        const sh = this._shared || this._initShared();
        const grp = new T.Group();
        const body = new T.Mesh(sh.c4BodyGeo, sh.c4BodyMat);
        body.position.y = 0.045;
        const panel = new T.Mesh(sh.c4PanelGeo, sh.c4PanelMat);
        panel.position.set(0.05, 0.095, 0);
        const ledMat = new T.MeshStandardMaterial({ color: 0x220000, emissive: 0xff2a10, emissiveIntensity: 0.05 });
        const led = new T.Mesh(sh.c4LedGeo, ledMat);
        led.position.set(-0.1, 0.1, 0.04);
        grp.add(body, panel, led);
        grp.position.set(x, y, z);
        this.scene.add(grp);
        b.mesh = grp;
        b.led = led;
      } catch (e) { b.mesh = null; b.led = null; }
    }
    return b;
  }

  _placeBombMesh(b) {
    if (b.mesh) { try { b.mesh.position.set(b.x, b.y, b.z); } catch (e) { /* 静默 */ } }
  }

  _releaseBombMesh(b) {
    if (!b || !b.mesh) return;
    try {
      if (this.scene) this.scene.remove(b.mesh);
      if (b.led && b.led.material) b.led.material.dispose();
    } catch (e) { /* 静默 */ }
    b.mesh = null; b.led = null;
  }

  /** 指示灯随滴答闪烁（emissive 颜色 / 强度）。 */
  _paintBombLed(b) {
    const led = b.led;
    if (!led || !led.material) return;
    try {
      if (b.state === 'defused') { led.material.emissive.setHex(0x20ff40); led.material.emissiveIntensity = 1.6; }
      else if (b.state === 'exploded') { led.material.emissive.setHex(0x000000); led.material.emissiveIntensity = 0; }
      else { led.material.emissive.setHex(0xff2a10); led.material.emissiveIntensity = b.ledT > 0 ? 3.2 : 0.05; }
    } catch (e) { /* 静默 */ }
  }

  _explodeBomb(b, actors) {
    b.state = 'exploded';
    b.timeLeft = 0;
    b.defuser = null;
    b.defuseProgress = 0;
    this._defuseAt = -1e9;
    const pos = { x: b.x, y: b.y, z: b.z };
    this._emit('bombExploded', { site: b.site, pos, actor: b.planter || null });
    this._emit('explosionFx', { pos, radius: BOMB_RADIUS });
    this._sfx('bombExplode', { pos });
    const P = this.particles;
    if (P && typeof P.explosion === 'function') { try { P.explosion(pos, 12); } catch (e) { /* 静默 */ } }
    this._releaseBombMesh(b);          // 炸没了，可见物移除（记录仍在 bombs 里）

    if (!actors || !this.col) return;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!a || !a.alive || !a.pos) continue;
      const p = a.pos;
      _chest.set(num(p.x), num(p.y) + 1.2 - 0.4 * num(a.crouch), num(p.z));
      const dx = _chest.x - b.x, dy = _chest.y - (b.y + 0.1), dz = _chest.z - b.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d >= BOMB_RADIUS) continue;
      let dmg = BOMB_DAMAGE * (1 - d / BOMB_RADIUS);
      _o.set(b.x, b.y + 0.1, b.z);
      if (!this.col.lineOfSight(_o, _chest)) dmg *= WALL_MULT;
      if (dmg < 0.01) continue;
      const inv = d > 1e-4 ? 1 / d : 0;
      const dir = inv > 0 ? { x: dx * inv, y: dy * inv, z: dz * inv } : { x: 0, y: 1, z: 0 };
      this._hurt(a, dmg, b.planter, dir, 'c4');
    }
  }

  // ───────────────────────────── 可见物 ─────────────────────────────

  _initShared() {
    const T = this.THREE;
    const sh = {
      grenGeo: new T.SphereGeometry(RADIUS * 1.25, 12, 8),
      grenMat: {
        he: new T.MeshStandardMaterial({ color: 0x3f5a3a, roughness: 0.6, metalness: 0.3 }),
        flash: new T.MeshStandardMaterial({ color: 0xdcdcd2, roughness: 0.45, metalness: 0.4 }),
        smoke: new T.MeshStandardMaterial({ color: 0x6c7c8c, roughness: 0.5, metalness: 0.4 }),
      },
      smokeGeo: new T.SphereGeometry(1, 24, 16),
      c4BodyGeo: new T.BoxGeometry(0.34, 0.09, 0.22),
      c4BodyMat: new T.MeshStandardMaterial({ color: 0x4a4f45, roughness: 0.8, metalness: 0.1 }),
      c4PanelGeo: new T.BoxGeometry(0.14, 0.02, 0.12),
      c4PanelMat: new T.MeshStandardMaterial({ color: 0xb8b29a, roughness: 0.7, metalness: 0.1 }),
      c4LedGeo: new T.SphereGeometry(0.022, 10, 8),
    };
    this._shared = sh;
    return sh;
  }

  _acquireGrenadeMesh(kind) {
    if (!this.THREE || !this.scene) return null;
    try {
      const T = this.THREE;
      const sh = this._shared || this._initShared();
      let mesh = this._meshPool.pop();
      if (!mesh) mesh = new T.Mesh(sh.grenGeo, sh.grenMat.he);
      mesh.material = sh.grenMat[kind] || sh.grenMat.he;
      mesh.visible = true;
      this.scene.add(mesh);
      return mesh;
    } catch (e) { return null; }
  }

  _releaseGrenadeMesh(g) {
    const mesh = g && g.mesh;
    if (!mesh) return;
    try { if (this.scene) this.scene.remove(mesh); } catch (e) { /* 静默 */ }
    this._meshPool.push(mesh);
    g.mesh = null;
  }

  // ───────────────────────────── 静默降级 ─────────────────────────────

  _emit(name, payload) {
    const bus = this.bus;
    if (!bus || typeof bus.emit !== 'function') return;
    try { bus.emit(name, payload); } catch (e) { /* 静默 */ }
  }

  _sfx(method, opts) {
    const a = this.audio;
    if (!a || typeof a[method] !== 'function') return;
    try { a[method](opts); } catch (e) { /* 静默 */ }
  }

  _fail(e) {
    this._errCount++;
    this._lastErr = e;
  }
}

export default GrenadeSystem;
