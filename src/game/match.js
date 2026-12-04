// 回合制对局逻辑（Match）：经济、购买、回合流程、炸弹目标、弹道结算、胜负判定。
//
// 纯逻辑模块：不碰渲染、不碰 DOM、不碰音频（只通过事件总线发事件），不 import three。
// 依赖全部由宿主注入：bus / col（Collision）/ lvl（buildLevel 返回值）/ grenades（GrenadeSystem 或同签名对象）/
// actors（Actor[]）/ player。
//
// 事件名与 payload 严格照 docs/CONTRACTS.md 第 3 节；另外补了三个契约表之外的事件（宿主可忽略）：
//   swapSides   {round, scoreT, scoreCT}
//   matchEnd    {winner, scoreT, scoreCT}
//   knifeMiss   {actor, origin, dir}
//   pickup      {actor, weapon}        —— 捡起掉落的武器 / 炸弹（音效 pickup 用）
//
// 另：Actor 发出的 grenadeRelease / drop / bombDropped 由本模块接手（真正投掷 / 生成掉落物 / 掉炸弹）。
import { WEAPONS, GEAR, damageAt } from './weapons.js';
import { computeHitboxes, rayHitboxes, makeHitboxes } from './hitbox.js';

// ───────────────────────────── 规则常量 ─────────────────────────────
const MAX_MONEY = 16000;
const START_MONEY = 800;
const WIN_REWARD = 3250;
const LOSS_BASE = 900;          // 连败 1 → 1400（900 + 500×1）
const LOSS_STEP = 500;          // 连败 2 → 1900 … 5 → 3400
const LOSS_MAX_STREAK = 5;
const PLANT_BONUS = 300;
const DEFUSE_BONUS = 300;
const OVER_TIME = 5;            // 结算停留秒数
const BUY_ZONE_R = 12;          // 购买区：以己方出生点为圆心
const BOMB_PICKUP_R = 1.5;
const WEAPON_PICKUP_R = 1.2;
const DEFUSE_R = 1.3;
const WALLBANG_RANGE = 3;       // 穿墙后最多再找 3m
// 可穿厚度（米）：穿透力 0.5 刚好能打穿 1.3m 木箱，穿透力 1.0 能打穿 1.8m（2m 大货箱打不穿）
const woodLimit = (pen) => 1.3 + (pen - 0.5);
const metalLimit = (pen) => 0.6 + 0.6 * pen;   // 薄铁皮 / 油桶（0.66m）
const WHIZ_R = 0.8;
const KNIFE_TOL = 0.35;
const GRENADE_MAX = 4;
const MAX_DT = 0.1;
const DEFAULT_PISTOL = { T: 'glock', CT: 'usp' };
/** 轻量向量：col.raycast 的 out 需要 point.copy()/addScaledVector()、normal.set()。 */
class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }
  addScaledVector(d, s) { this.x += d.x * s; this.y += d.y * s; this.z += d.z * s; return this; }
}
const NOOP_BUS = { on() { return () => {}; }, off() {}, emit() {} };

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pos = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const v3 = (x, y, z) => ({ x, y, z });
const otherTeam = (t) => (t === 'T' ? 'CT' : 'T');

export class Match {
  /**
   * @param {{ bus, col, lvl, grenades, nav?, actors: object[], player?: object,
   *           maxRounds?: number, roundTime?: number, freezeTime?: number, buyTime?: number,
   *           bombTime?: number, plantTime?: number, defuseTime?: number,
   *           throwGrenades?: boolean, tSurviveLossBonus?: boolean, resetMoneyOnSwap?: boolean }} o
   */
  constructor(o) {
    o = o && typeof o === 'object' ? o : {};
    this.bus = o.bus && typeof o.bus.on === 'function' ? o.bus : NOOP_BUS;
    this.col = o.col || null;
    this.lvl = o.lvl || null;
    this.grenades = o.grenades || null;
    this.nav = o.nav || null;
    /** 是否由本模块监听 grenadeRelease 并调用 grenades.throw（宿主若自己投掷就传 false）。 */
    this.throwGrenades = o.throwGrenades !== false;
    this.actors = Array.isArray(o.actors) ? o.actors.filter(Boolean) : [];
    this.player = o.player || this.actors.find((a) => a.isPlayer) || null;

    this.maxRounds = Math.max(1, Math.floor(pos(o.maxRounds, 15)));
    this.roundTime = pos(o.roundTime, 115);
    this.freezeTime = pos(o.freezeTime, 7);
    this.buyTime = pos(o.buyTime, 20);
    this.bombTime = pos(o.bombTime, 40);
    this.plantTime = Math.max(0.05, pos(o.plantTime, 3.2));
    this.defuseTime = Math.max(0.05, pos(o.defuseTime, 7));
    /** T 存活却输掉回合（时间耗尽 / 被全灭）时是否仍发连败补偿（默认 false：照规则 +$0）。 */
    this.tSurviveLossBonus = !!o.tSurviveLossBonus;
    /** 半场换边时是否把每个人的钱重置为 $800（默认 false：个人金钱不动）。 */
    this.resetMoneyOnSwap = !!o.resetMoneyOnSwap;
    /** 先赢这么多回合获胜（默认 8）；同时是半场换边的回合号（默认第 8 回合）。 */
    this.winTarget = Math.floor(this.maxRounds / 2) + 1;
    this.swapRound = this.winTarget;

    // ── 对外只读状态（Bot / HUD / 宿主读取） ──
    this.phase = 'freeze';
    this.round = 0;
    this.timeLeft = this.freezeTime;
    this.liveElapsed = 0;                    // live 阶段已过秒数（购买窗口用）
    this.scoreT = 0;
    this.scoreCT = 0;
    this.bomb = { state: 'none', site: null, pos: null, carrier: null, timeLeft: this.bombTime };
    this.defusing = null;                    // {actor, progress01} | null
    this.planting = null;                    // {actor, progress01, site} | null
    this.droppedWeapons = [];                // [{x,y,z, weapon, ownerTeam, by, t}]
    this.paused = false;
    this.lastResult = null;                  // {winner, reason, round}
    this.lossStreak = { T: 0, CT: 0 };
    this.matchEnded = false;
    this.winner = null;
    this.swapped = false;
    this.started = false;
    this.lastError = null;
    this.errorCount = 0;
    this._clock = 0;

    // Actor.step 会读 active.def.recoil / spread，而投掷物与 C4 的定义没有这两个字段 → 补默认值（只补缺的，不覆盖）
    for (const id in WEAPONS) {
      const d = WEAPONS[id];
      if (!d.recoil) d.recoil = { pitch: 0, yaw: 0, recover: 1, viewKick: 0, pattern: [[0, 0]] };
      if (!d.spread) d.spread = { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 };
    }

    // 临时对象（避免每帧分配）
    this._ray = { t: 0, point: new Vec3(), normal: new Vec3(), box: null, surface: 'sand' };
    this._ray2 = { t: 0, point: new Vec3(), normal: new Vec3(), box: null, surface: 'sand' };
    this._useSet = new Set();
    this._dir = { x: 0, y: 0, z: -1 };
    this._initialTeam = new Map();
    for (const a of this.actors) this._initialTeam.set(a, a.team);
    this._hb = this.actors.map(() => makeHitboxes());
    this._cmd = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, crouch: false, walk: false, fire: false, fire2: false,
      reload: false, use: false, switchSlot: 0, drop: false, throwKind: null, buy: null };
    this._chest = { x: 0, y: 0, z: 0 };
    this._tmp = { x: 0, y: 0, z: 0 };
    this._died = new Set();
    this._diedLastRound = new Set();
    this._defuseOwn = 0;
    this._plantEventSeen = false;
    this._defuseEventSeen = false;
    this._explodeEventSeen = false;
    this._pendingEnd = null;
    this._frame = 0;
    this._hbFrame = new Int32Array(Math.max(1, this.actors.length)).fill(-1);

    this._h = {
      shot: (p) => this._onShot(p),
      kill: (p) => this._onKill(p),
      bombDropped: (p) => this._onBombDropped(p),
      bombPlanted: (p) => this._onBombPlanted(p),
      bombDefused: (p) => this._onBombDefused(p),
      bombExploded: (p) => this._onBombExploded(p),
      grenadeRelease: (p) => this._onGrenadeRelease(p),
      drop: (p) => this._onDrop(p),
    };
    for (const name in this._h) { try { this.bus.on(name, this._h[name]); } catch (e) { /* 忽略 */ } }
  }

  /** 取消所有事件订阅（宿主销毁对局时调用）。 */
  dispose() {
    for (const name in this._h) { try { this.bus.off(name, this._h[name]); } catch (e) { /* 忽略 */ } }
  }

  // ───────────────────────────── 查询 ─────────────────────────────
  teamAlive(team) {
    let n = 0;
    for (const a of this.actors) if (a && a.team === team && a.alive) n++;
    return n;
  }

  /** 是否在购买时间内且在己方出生区 12m 内。 */
  canBuy(actor) {
    try {
      if (!actor || !actor.alive || !actor.pos) return false;
      const inTime = this.phase === 'freeze' || (this.phase === 'live' && this.liveElapsed < this.buyTime);
      if (!inTime) return false;
      return this._inBuyZone(actor);
    } catch (e) { return false; }
  }

  /** 买装备。itemId ∈ WEAPONS 的 id 或 'kevlar'。 */
  buy(actor, itemId) {
    let ok = false;
    try { ok = this._buy(actor, itemId); } catch (e) { ok = false; }
    this._emit('buy', { actor, itemId, ok });
    return ok;
  }

  // ───────────────────────────── 开局 / 流程 ─────────────────────────────
  /** 开局 / 换边重开：比分、经济、装备全部归零。 */
  startMatch() {
    try {
      this.scoreT = 0; this.scoreCT = 0;
      this.round = 1;
      this.lossStreak.T = 0; this.lossStreak.CT = 0;
      this.matchEnded = false; this.winner = null; this.swapped = false;
      this.lastResult = null;
      this.paused = false;
      this._died.clear(); this._diedLastRound.clear();
      for (const a of this.actors) {
        if (this._initialTeam.has(a)) a.team = this._initialTeam.get(a);
        a.money = START_MONEY;
        a.kills = 0; a.deaths = 0; a.assists = 0;
        this._stripLoadout(a);
        this._giveDefaultPistol(a);
      }
      this.started = true;
      this._startRound();
    } catch (e) { this._fail(e); }
  }

  /**
   * 推进一帧：阶段计时 → 各 Actor.step（冻结期禁火）→ 安放/拆除 → grenades.update → 拾取 → 胜负判定。
   * @param {number} dt
   * @param {Map<object, object>|((actor:object)=>object)} [getCmd]
   */
  update(dt, getCmd) {
    if (this.paused) return;
    if (!(dt > 0)) return;
    if (dt > MAX_DT) dt = MAX_DT;
    try {
      this._clock += dt;
      this._frame++;
      this._updatePhase(dt);
      this._stepActors(dt, getCmd);
      this._updateBombActions(dt);
      if (this.grenades && typeof this.grenades.update === 'function') {
        try { this.grenades.update(dt, this.actors); } catch (e) { /* 投掷物系统异常不影响对局 */ }
      }
      this._syncBomb();
      this._updatePickups();
      this._checkWin();
    } catch (e) { this._fail(e); }
  }

  // ───────────────────────────── 阶段 ─────────────────────────────
  _updatePhase(dt) {
    switch (this.phase) {
      case 'freeze':
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) {
          this.phase = 'live';
          this.timeLeft = this.roundTime;
          this.liveElapsed = 0;
          this._emit('roundPhase', { phase: 'live', round: this.round });
        }
        break;
      case 'live':
        this.timeLeft -= dt;
        this.liveElapsed += dt;
        break;
      case 'planted': {
        const gb = this._grenadeBomb();
        if (gb && typeof gb.timeLeft === 'number') this.bomb.timeLeft = gb.timeLeft;
        else this.bomb.timeLeft -= dt;
        this.timeLeft = this.bomb.timeLeft;
        break;
      }
      case 'over':
        if (!this.matchEnded) {
          this.timeLeft -= dt;
          if (this.timeLeft <= 0) this._nextRound();
        }
        break;
      default: break;
    }
  }

  _nextRound() {
    if (this.round >= this.maxRounds) {
      // 回合打满仍无人达标（偶数 maxRounds 时可能）：按比分决胜
      this.matchEnded = true;
      this.timeLeft = 0;
      this.winner = this.scoreT > this.scoreCT ? 'T' : this.scoreCT > this.scoreT ? 'CT' : null;
      this._emit('matchEnd', { winner: this.winner, scoreT: this.scoreT, scoreCT: this.scoreCT });
      return;
    }
    this.round++;
    if (!this.swapped && this.round === this.swapRound) this._swapSides();
    this._startRound();
  }

  _startRound() {
    this.droppedWeapons.length = 0;
    if (this.grenades && typeof this.grenades.clear === 'function') {
      try { this.grenades.clear(); } catch (e) { /* 忽略 */ }
    }
    this.planting = null;
    this.defusing = null;
    this._defuseOwn = 0;
    this._diedLastRound = this._died;
    this._died = new Set();

    const pick = { T: this._spawnPicker('T'), CT: this._spawnPicker('CT') };
    const n = { T: 0, CT: 0 };
    for (const a of this.actors) {
      const team = a.team === 'CT' ? 'CT' : 'T';
      const sp = pick[team](n[team]++);
      a.weapons[5] = null;
      a.hasBomb = false;
      if (this._diedLastRound.has(a)) { a.armor = 0; a.helmet = false; }   // 上回合阵亡 → 护甲不保留
      a.resetForRound(sp);
      for (const s of [1, 2]) if (a.weapons[s]) a.weapons[s].refill();
      for (const g of a.weapons[4]) g.refill();
    }

    // 炸弹交给随机一个 T
    const ts = this.actors.filter((a) => a.team === 'T');
    this.bomb = { state: 'none', site: null, pos: null, carrier: null, timeLeft: this.bombTime };
    if (ts.length) {
      const c = ts[(Math.random() * ts.length) | 0];
      try { c.give('c4'); } catch (e) { /* 忽略 */ }
      c.hasBomb = true;
      if (c.weapons[5]) c.weapons[5].refill();
      // give('c4') 手里是刀时会自动切到炸弹：切回主/副武器
      if (c.active && c.active.def.slot === 5) c.active = c.weapons[1] || c.weapons[2] || c.weapons[3];
      this.bomb.state = 'carried';
      this.bomb.carrier = c;
    }

    this.phase = 'freeze';
    this.timeLeft = this.freezeTime;
    this.liveElapsed = 0;
    this._emit('roundPhase', { phase: 'freeze', round: this.round });
  }

  /** 半场换边：队伍字段、初始手枪、出生点、比分（与连败计数）互换；个人金钱不动。 */
  _swapSides() {
    this.swapped = true;
    for (const a of this.actors) {
      a.team = otherTeam(a.team);
      this._stripLoadout(a);
      this._giveDefaultPistol(a);
      if (this.resetMoneyOnSwap) a.money = START_MONEY;
    }
    const t = this.scoreT; this.scoreT = this.scoreCT; this.scoreCT = t;
    const ls = this.lossStreak.T; this.lossStreak.T = this.lossStreak.CT; this.lossStreak.CT = ls;
    this._emit('swapSides', { round: this.round, scoreT: this.scoreT, scoreCT: this.scoreCT });
  }

  _stripLoadout(a) {
    a.weapons[1] = null;
    a.weapons[2] = null;
    a.weapons[4] = [];
    a.weapons[5] = null;
    a.hasBomb = false;
    a.armor = 0; a.helmet = false;
    a.active = a.weapons[3];
    if (a.active) a.active.drawT = 0;
  }

  _giveDefaultPistol(a) {
    const id = DEFAULT_PISTOL[a.team === 'CT' ? 'CT' : 'T'];
    try { a.give(id); } catch (e) { /* 忽略 */ }
    if (a.active && a.active.def.slot !== 2 && a.active.def.slot !== 1) {
      a.active = a.weapons[1] || a.weapons[2] || a.weapons[3];
      if (a.active) a.active.drawT = 0;
    }
  }

  _spawnPicker(team) {
    const list = (this.lvl && this.lvl.spawns && this.lvl.spawns[team]) || [];
    const idx = list.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    return (i) => (list.length ? list[idx[i % idx.length]] : { x: 0, y: 0, z: 0, yaw: 0 });
  }

  // ───────────────────────────── 每帧：Actor ─────────────────────────────
  _stepActors(dt, getCmd) {
    const c = this._cmd;
    const freeze = this.phase === 'freeze';
    this._useSet.clear();
    const isFn = typeof getCmd === 'function';
    for (const a of this.actors) {
      if (!a || !a.alive) continue;
      let src = null;
      try {
        if (isFn) src = getCmd(a);
        else if (getCmd && typeof getCmd.get === 'function') src = getCmd.get(a);
      } catch (e) { src = null; }
      if (!src || typeof src !== 'object') src = null;

      c.moveX = clamp(num(src && src.moveX), -1, 1);
      c.moveZ = clamp(num(src && src.moveZ), -1, 1);
      c.yaw = src && typeof src.yaw === 'number' ? src.yaw : a.yaw;
      c.pitch = src && typeof src.pitch === 'number' ? src.pitch : a.pitch;
      c.jump = !!(src && src.jump);
      c.crouch = !!(src && src.crouch);
      c.walk = !!(src && src.walk);
      c.fire = !!(src && src.fire);
      c.fire2 = !!(src && src.fire2);
      c.reload = !!(src && src.reload);
      c.use = !!(src && src.use);
      // 5 号槽（C4）不能切到手上：Actor 的武器状态机不支持它（CS 里炸弹也只是"携带"）
      const ss = num(src && src.switchSlot);
      c.switchSlot = ss === 5 ? 0 : ss;
      c.drop = !!(src && src.drop);
      c.throwKind = src && src.throwKind ? src.throwKind : null;
      c.buy = src && src.buy ? src.buy : null;
      // 冻结期：开火请求直接忽略（可走动、可购买、可换弹）
      if (freeze) { c.fire = false; c.fire2 = false; }
      if (c.use) this._useSet.add(a);

      try {
        if (c.buy) this.buy(a, c.buy);
        a.step(dt, c);
      } catch (e) { this._fail(e); }
      const act = a.active;
      if (act && act.def && act.def.slot === 5) a.active = a.weapons[1] || a.weapons[2] || a.weapons[3];
    }
  }

  // ───────────────────────────── 每帧：安放 / 拆除 ─────────────────────────────
  _updateBombActions(dt) {
    // ── 安放 ──
    if (this.phase === 'live') {
      let planter = null, site = null;
      for (const a of this.actors) {
        if (!a || !a.alive || a.team !== 'T' || !a.hasBomb || !this._uses(a)) continue;
        const s = this._siteAt(a.pos);
        if (!s) continue;
        planter = a; site = s;
        break;
      }
      if (planter) {
        const cur = this.planting && this.planting.actor === planter ? this.planting : null;
        const p = cur ? cur.progress01 + dt / this.plantTime : dt / this.plantTime;
        this.planting = { actor: planter, progress01: Math.min(1, p), site: site.name };
        planter.busy = Math.max(planter.busy, 0.12);
        planter.busyKind = 'plant';
        if (p >= 1) {
          this.planting = null;
          planter.busy = 0; planter.busyKind = null;
          this._plantEventSeen = false;
          let ok = false;
          try { ok = this.grenades && this.grenades.plant(planter, site.name) !== false; } catch (e) { ok = false; }
          // grenades.plant 自己会发 bombPlanted；它没发（Mock / 失败）时由本模块补发
          if (!this._plantEventSeen) {
            if (ok) this._onBombPlanted({ site: site.name, pos: v3(planter.pos.x, planter.pos.y, planter.pos.z), actor: planter });
            else this.bomb.timeLeft = this.bombTime;
          }
        }
      } else if (this.planting) {
        this.planting = null;                    // 中断 → 进度归零
      }
    } else if (this.planting) this.planting = null;

    // ── 拆除 ──
    if (this.phase === 'planted' && this.bomb.pos) {
      const bp = this.bomb.pos;
      let defuser = this.defusing && this.defusing.actor && this.defusing.actor.alive ? this.defusing.actor : null;
      if (defuser && !this._uses(defuser)) defuser = null;
      if (!defuser) {
        for (const a of this.actors) {
          if (!a || !a.alive || a.team !== 'CT' || !this._uses(a)) continue;
          const dx = a.pos.x - bp.x, dy = a.pos.y - bp.y, dz = a.pos.z - bp.z;
          if (dx * dx + dy * dy + dz * dz > DEFUSE_R * DEFUSE_R) continue;
          defuser = a;
          break;
        }
      }
      if (defuser) {
        if (!this.defusing || this.defusing.actor !== defuser) this._defuseOwn = 0;
        this._defuseEventSeen = false;
        // grenades 内部按 7s 计；defuseTime 与之不同时按比例缩放推进量
        const scale = this.defuseTime > 0 ? 7 / this.defuseTime : 1;
        let r = null;
        try { r = this.grenades && typeof this.grenades.defuse === 'function' ? this.grenades.defuse(defuser, dt * scale) : null; } catch (e) { r = null; }
        this._defuseOwn += dt / this.defuseTime;
        const p01 = r && typeof r.progress01 === 'number' ? clamp(r.progress01, 0, 1) : clamp(this._defuseOwn, 0, 1);
        const done = !!(r && r.done) || this._defuseOwn >= 1 - 1e-9;
        if (done) {
          this.defusing = null;
          this._defuseOwn = 0;
          if (!this._defuseEventSeen) this._emit('bombDefused', { site: this.bomb.site, pos: { x: bp.x, y: bp.y, z: bp.z }, actor: defuser });
        } else {
          this.defusing = { actor: defuser, progress01: p01 };
          defuser.busy = Math.max(defuser.busy, 0.12);
          defuser.busyKind = 'defuse';
        }
      } else if (this.defusing) {
        try { if (this.grenades && this.grenades.cancelDefuse) this.grenades.cancelDefuse(); } catch (e) { /* 忽略 */ }
        this.defusing = null;
        this._defuseOwn = 0;
      }
    } else if (this.defusing) {
      try { if (this.grenades && this.grenades.cancelDefuse) this.grenades.cancelDefuse(); } catch (e) { /* 忽略 */ }
      this.defusing = null;
      this._defuseOwn = 0;
    }
  }

  /** 读回 grenades 里的炸弹计时 / 位置（若它提供了）。 */
  _syncBomb() {
    const gb = this._grenadeBomb();
    if (gb && this.bomb.state === 'planted') {
      if (typeof gb.timeLeft === 'number') this.bomb.timeLeft = gb.timeLeft;
      this.timeLeft = this.bomb.timeLeft;
    }
    // 炸弹倒计时走完但没收到 bombExploded（Mock / 被吞）→ 兜底判 T 胜
    if (this.phase === 'planted' && this.bomb.state === 'planted' && this.bomb.timeLeft <= 0) {
      this._emit('bombExploded', { site: this.bomb.site, pos: this.bomb.pos, actor: null });
    }
  }

  _grenadeBomb() {
    const g = this.grenades;
    if (!g || !g.bombs || !g.bombs.length) return null;
    for (let i = g.bombs.length - 1; i >= 0; i--) {
      const b = g.bombs[i];
      if (b && (b.state === 'planted' || b.state === 'defused' || b.state === 'exploded')) return b;
    }
    return null;
  }

  /** grenades 里状态为 dropped 的炸弹（拿它的坐标）。 */
  _droppedBomb() {
    const g = this.grenades;
    if (!g || !g.bombs || !g.bombs.length) return null;
    for (let i = g.bombs.length - 1; i >= 0; i--) {
      const b = g.bombs[i];
      if (b && b.state === 'dropped') return b;
    }
    return null;
  }

  _uses(a) { return this._useSet.has(a); }

  _siteAt(p) {
    const sites = this.lvl && this.lvl.sites;
    if (!sites || !p) return null;
    for (const s of sites) {
      const dx = p.x - s.x, dz = p.z - s.z;
      if (dx * dx + dz * dz <= s.r * s.r) return s;
    }
    return null;
  }

  // ───────────────────────────── 每帧：拾取 ─────────────────────────────
  _updatePickups() {
    if (this.phase !== 'live' && this.phase !== 'planted') return;
    // 掉落的炸弹：T 走近 1.5m 自动捡起（CT 不能捡）
    if (this.bomb.state === 'dropped' && this.bomb.pos) {
      const bp = this.bomb.pos;
      let best = null, bd = BOMB_PICKUP_R * BOMB_PICKUP_R;
      for (const a of this.actors) {
        if (!a || !a.alive || a.team !== 'T') continue;
        const dx = a.pos.x - bp.x, dy = a.pos.y - bp.y, dz = a.pos.z - bp.z;
        const d = dx * dx + dz * dz + dy * dy;
        if (d <= bd) { bd = d; best = a; }
      }
      if (best) {
        let ok = true;
        try { ok = this.grenades && typeof this.grenades.pickup === 'function' ? this.grenades.pickup(best) !== false : true; } catch (e) { ok = false; }
        if (ok) {
          best.hasBomb = true;
          this._giveC4Inst(best);
          this._emit('pickup', { actor: best, weapon: best.weapons[5] || null });
          this.bomb.state = 'carried';
          this.bomb.carrier = best;
          this.bomb.pos = null;
        }
      }
    }
    // 掉落的武器：任何存活角色走近 1.2m，槽位为空或想换更好的 → 自动拾取
    const list = this.droppedWeapons;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      if (!d || !d.weapon || !d.weapon.def) { list.splice(i, 1); continue; }
      const slot = d.weapon.def.slot;
      if (slot !== 1 && slot !== 2) continue;
      let best = null, bd = WEAPON_PICKUP_R * WEAPON_PICKUP_R;
      for (const a of this.actors) {
        if (!a || !a.alive) continue;
        const dx = a.pos.x - d.x, dz = a.pos.z - d.z, dy = a.pos.y - d.y;
        if (Math.abs(dy) > 1.6) continue;
        const dd = dx * dx + dz * dz;
        if (d.by === a && !d.armed) {                                 // 刚丢的人：走开之后才能再捡回来
          if (dd > 1.5 * 1.5) d.armed = true;
          continue;
        }
        if (dd > bd) continue;
        const cur = a.weapons[slot];
        if (cur && !(cur.def.price < d.weapon.def.price)) continue;
        bd = dd; best = a;
      }
      if (!best) continue;
      const old = best.weapons[slot];
      list.splice(i, 1);
      if (old) list.push({ x: best.pos.x, y: best.pos.y, z: best.pos.z, weapon: old, ownerTeam: best.team, by: best, t: this._clock });
      best.weapons[slot] = d.weapon;
      this._emit('pickup', { actor: best, weapon: d.weapon });
      d.weapon.drawT = d.weapon.def.drawTime || 0;
      d.weapon.reloadT = 0;
      if (old && best.active === old) best.active = d.weapon;
      else if (best.active.def.slot === 3 || best.active.def.slot === 4) best.active = d.weapon;
      else if (old) { try { best.switchTo(slot); } catch (e) { best.active = d.weapon; } }
    }
  }

  _giveC4Inst(a) {
    try { a.give('c4'); } catch (e) { /* 忽略 */ }
    if (a.active && a.active.def && a.active.def.slot === 5) a.active = a.weapons[1] || a.weapons[2] || a.weapons[3];
  }

  // ───────────────────────────── 胜负 ─────────────────────────────
  _checkWin() {
    if (this._pendingEnd) {
      const pe = this._pendingEnd;
      this._pendingEnd = null;
      this._endRound(pe.winner, pe.reason);
      return;
    }
    if (this.phase === 'live') {
      const t = this.teamAlive('T'), ct = this.teamAlive('CT');
      if (ct === 0) this._endRound('T', 'elim');
      else if (t === 0) this._endRound('CT', 'elim');
      else if (this.timeLeft <= 0) this._endRound('CT', 'time');
    } else if (this.phase === 'planted') {
      // 炸弹已安放：CT 全灭 → T 直接胜；T 全灭也救不了 CT（等爆炸）
      if (this.teamAlive('CT') === 0) this._endRound('T', 'elim');
    }
  }

  _endRound(winner, reason) {
    if (this.phase !== 'live' && this.phase !== 'planted') return;
    const loser = otherTeam(winner);
    if (winner === 'T') this.scoreT++; else this.scoreCT++;
    this.lossStreak[winner] = 0;
    this.lossStreak[loser] = Math.min(LOSS_MAX_STREAK, this.lossStreak[loser] + 1);
    const winMoney = WIN_REWARD;
    const lossMoney = LOSS_BASE + LOSS_STEP * this.lossStreak[loser];
    // 阵亡者本回合不再获得任何金钱；T 存活但输掉回合（时间耗尽 / 被全灭）→ +$0
    // （连败计数照记：被拆除而输、或换边之后按连败发）
    const tNoBonus = !this.tSurviveLossBonus && (reason === 'time' || reason === 'elim');
    for (const a of this.actors) {
      if (!a || !a.alive) continue;
      if (a.team === winner) a.money = Math.min(MAX_MONEY, a.money + winMoney);
      else if (!(tNoBonus && a.team === 'T')) a.money = Math.min(MAX_MONEY, a.money + lossMoney);
    }
    this.lastResult = { winner, reason, round: this.round };
    this.phase = 'over';
    this.timeLeft = OVER_TIME;
    this.planting = null;
    if (this.defusing) {
      try { if (this.grenades && this.grenades.cancelDefuse) this.grenades.cancelDefuse(); } catch (e) { /* 忽略 */ }
      this.defusing = null;
    }
    this._emit('roundEnd', { winner, reason, scoreT: this.scoreT, scoreCT: this.scoreCT });
    this._emit('roundPhase', { phase: 'over', round: this.round });
    if (this.scoreT >= this.winTarget || this.scoreCT >= this.winTarget) {
      this.matchEnded = true;
      this.timeLeft = 0;
      this.winner = this.scoreT >= this.winTarget ? 'T' : 'CT';
      this._emit('matchEnd', { winner: this.winner, scoreT: this.scoreT, scoreCT: this.scoreCT });
    }
  }

  // ───────────────────────────── 购买 ─────────────────────────────
  _inBuyZone(actor) {
    const list = this.lvl && this.lvl.spawns && this.lvl.spawns[actor.team];
    if (!list || !list.length) return true;
    for (const s of list) {
      const dx = actor.pos.x - s.x, dz = actor.pos.z - s.z;
      if (dx * dx + dz * dz <= BUY_ZONE_R * BUY_ZONE_R) return true;
    }
    return false;
  }

  _buy(actor, itemId) {
    if (!actor || !actor.alive || !this.canBuy(actor)) return false;
    if (itemId === 'kevlar') {
      const g = GEAR.kevlar;
      if (!g) return false;
      if (actor.armor >= 100 && actor.helmet) return false;
      if (actor.money < g.price) return false;
      if (typeof actor.giveArmor !== 'function') return false;
      actor.giveArmor();
      actor.money -= g.price;
      return true;
    }
    const def = WEAPONS[itemId];
    if (!def || !(def.price > 0) || def.kind === 'c4' || def.kind === 'knife') return false;
    if (actor.money < def.price) return false;
    if (def.kind === 'grenade') {
      const list = actor.weapons[4];
      let n = 0;
      for (const x of list) if (x.def.id === def.id) n++;
      if (n >= (def.max ?? 1) || list.length >= GRENADE_MAX) return false;
      if (actor.give(def.id) === false) return false;
      actor.money -= def.price;
      return true;
    }
    const cur = actor.weapons[def.slot];
    if (cur && (cur.def.id === def.id || cur.def.price >= def.price)) return false;   // 已拥有同款或更贵的
    if (actor.give(def.id) === false) return false;
    actor.money -= def.price;
    return true;
  }

  // ───────────────────────────── 弹道结算 ─────────────────────────────
  _onShot(p) {
    try {
      if (!p || !p.actor) return;
      const hits = Array.isArray(p.hits) ? p.hits : (p.hits = []);
      // 冻结期 / 结算期：不做任何结算
      if (this.phase === 'freeze' || this.phase === 'over' || !this.col) return;
      const actor = p.actor;
      const def = (p.weapon && p.weapon.def) || WEAPONS.knife;
      const origin = p.origin;
      if (!origin || typeof origin.x !== 'number' || !p.dir || typeof p.dir.x !== 'number') return;
      // 射线必须用单位方向（发射方一般已归一化，这里兜底）
      const dl = Math.hypot(p.dir.x, p.dir.y, p.dir.z);
      if (!(dl > 1e-9)) return;
      const dir = this._dir;
      dir.x = p.dir.x / dl; dir.y = p.dir.y / dl; dir.z = p.dir.z / dl;
      if (p.melee) { this._resolveMelee(p, actor, def, hits, dir); return; }
      this._resolveBullet(p, actor, def, hits, dir);
    } catch (e) { this._fail(e); }
  }

  _resolveBullet(p, actor, def, hits, dir) {
    const origin = p.origin;
    const range = def.range > 0 ? def.range : 300;
    const wall = this.col.raycast(origin, dir, range, this._ray);
    const tWall = wall ? wall.t : range;
    const wPoint = wall ? v3(wall.point.x, wall.point.y, wall.point.z) : null;
    const wNormal = wall ? v3(wall.normal.x, wall.normal.y, wall.normal.z) : null;
    const wSurface = wall ? (wall.surface || (wall.box && wall.box.surface) || 'stone') : null;

    // 1) 角色命中（最近的、且未被烟雾遮住的）
    const target = this._nearestActor(origin, dir, tWall, actor);
    if (target) {
      const point = v3(origin.x + dir.x * target.t, origin.y + dir.y * target.t, origin.z + dir.z * target.t);
      this._applyHit(target.actor, actor, def, target.t, target.part, dir, false, point);
      hits.push({ point, normal: v3(-dir.x, -dir.y, -dir.z), surface: 'flesh', actor: target.actor, part: target.part });
      return;
    }

    // 2) 穿墙：木箱 / 薄铁皮 + 穿透力足够
    if (wall) {
      const pen = this._penetration(wall, dir, def);
      if (pen) {
        const ex = pen.exit;
        const ray2 = this.col.raycast(ex, dir, WALLBANG_RANGE, this._ray2);
        const t2max = ray2 ? ray2.t : WALLBANG_RANGE;
        const behind = this._nearestActor(ex, dir, t2max, actor);
        if (behind) {
          const point = v3(ex.x + dir.x * behind.t, ex.y + dir.y * behind.t, ex.z + dir.z * behind.t);
          const dist = tWall + pen.thick + behind.t;
          hits.push({ point: wPoint, normal: wNormal, surface: wSurface });
          this._applyHit(behind.actor, actor, def, dist, behind.part, dir, true, point);
          hits.push({ point, normal: v3(-dir.x, -dir.y, -dir.z), surface: 'flesh', actor: behind.actor, part: behind.part });
          return;
        }
      }
      // 3) 打在墙上
      this._emit('impact', { point: wPoint, normal: wNormal, surface: wSurface, by: actor });
      hits.push({ point: wPoint, normal: wNormal, surface: wSurface });
    }

    // 4) 掠过敌人耳边 / 穿过烟雾
    this._whiz(origin, dir, tWall, actor);
  }

  /** 取第 i 个 Actor 本帧的命中体（每帧最多算一次）。 */
  _boxes(i) {
    if (this._hbFrame[i] !== this._frame) {
      computeHitboxes(this.actors[i], this._hb[i]);
      this._hbFrame[i] = this._frame;
    }
    return this._hb[i];
  }

  /** 沿射线找最近的、没被烟雾挡住的存活角色。 */
  _nearestActor(origin, dir, maxT, shooter) {
    let best = null, bestT = maxT;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a || a === shooter || !a.alive) continue;
      const hb = this._boxes(i);
      const h = rayHitboxes(hb, origin, dir, bestT);
      if (!h || h.t >= bestT) continue;
      if (this._smokeBlocks(origin, a)) continue;
      bestT = h.t;
      best = { actor: a, t: h.t, part: h.part };
    }
    return best;
  }

  _smokeBlocks(origin, a) {
    const g = this.grenades;
    if (!g || typeof g.smokeBlocks !== 'function') return false;
    const c = this._chest;
    c.x = a.pos.x; c.y = a.pos.y + a.eyeHeight * 0.78; c.z = a.pos.z;
    try { return !!g.smokeBlocks(origin, c); } catch (e) { return false; }
  }

  /** 墙体是否可穿；可穿时返回 {thick, exit}。 */
  _penetration(wall, dir, def) {
    const pen = def.penetration;
    if (!(pen >= 0.5)) return null;
    const box = wall.box;
    if (!box) return null;
    const surf = wall.surface || box.surface;
    if (surf !== 'wood' && surf !== 'metal') return null;
    const px = wall.point.x + dir.x * 1e-4, py = wall.point.y + dir.y * 1e-4, pz = wall.point.z + dir.z * 1e-4;
    const thick = this.col.exitDistance(box, px, py, pz, dir.x, dir.y, dir.z);
    if (!(thick >= 0) || !Number.isFinite(thick)) return null;
    const lim = surf === 'wood' ? woodLimit(pen) : metalLimit(pen);
    if (thick > lim + 1e-6) return null;
    const ex = v3(wall.point.x + dir.x * (thick + 1e-3), wall.point.y + dir.y * (thick + 1e-3), wall.point.z + dir.z * (thick + 1e-3));
    if (this.col.pointInside(ex.x, ex.y, ex.z)) return null;
    return { thick, exit: ex };
  }

  _applyHit(victim, attacker, def, dist, part, dir, wallbang, point, weaponId, overrideDmg) {
    const res = damageAt(def, dist, part, victim.armor, victim.helmet, wallbang);
    const dmg = typeof overrideDmg === 'number' ? overrideDmg : Math.max(0, num(res && res.damage));
    const armorDamage = typeof overrideDmg === 'number' ? 0 : Math.max(0, num(res && res.armorDamage));
    const headshot = part === 'head';
    if (armorDamage > 0 && victim.armor > 0) victim.armor = Math.max(0, victim.armor - armorDamage);
    if (headshot && victim.helmet) victim.helmet = false;
    const d = v3(dir.x, dir.y, dir.z);
    const wid = weaponId || def.id;
    this._emit('hit', { victim, attacker, part, damage: dmg, headshot, wallbang: !!wallbang, point, dir: d, weaponId: wid });
    victim.applyDamage(dmg, { attacker, part, dir: d, weaponId: wid, headshot, wallbang: !!wallbang });
  }

  /** 掠过敌人耳边（头部距离 < 0.8m）或穿过烟雾 → bulletWhiz。 */
  _whiz(origin, dir, tEnd, shooter) {
    let bestD = WHIZ_R * WHIZ_R, found = null;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a || a === shooter || !a.alive || a.team === shooter.team) continue;
      const hb = this._boxes(i);
      const h0 = hb[0];
      const hx = (h0.ax + h0.bx) * 0.5, hy = (h0.ay + h0.by) * 0.5, hz = (h0.az + h0.bz) * 0.5;
      const t = clamp((hx - origin.x) * dir.x + (hy - origin.y) * dir.y + (hz - origin.z) * dir.z, 0, tEnd);
      const px = origin.x + dir.x * t, py = origin.y + dir.y * t, pz = origin.z + dir.z * t;
      const d2 = (px - hx) * (px - hx) + (py - hy) * (py - hy) + (pz - hz) * (pz - hz);
      if (d2 < bestD) { bestD = d2; found = v3(px, py, pz); }
    }
    if (!found) {
      const g = this.grenades;
      const smokes = g && g.smokes;
      if (smokes && smokes.length && typeof g.inSmoke === 'function') {
        const p = this._tmp;
        for (let i = 0; i < smokes.length; i++) {
          const sm = smokes[i];
          const t = clamp((sm.x - origin.x) * dir.x + (sm.y - origin.y) * dir.y + (sm.z - origin.z) * dir.z, 0, tEnd);
          p.x = origin.x + dir.x * t; p.y = origin.y + dir.y * t; p.z = origin.z + dir.z * t;
          const d2 = (p.x - sm.x) * (p.x - sm.x) + (p.y - sm.y) * (p.y - sm.y) + (p.z - sm.z) * (p.z - sm.z);
          const r = (sm.r || 0) + 0.01;
          if (d2 > r * r) continue;                       // 包围球预筛
          let inside = false;
          try { inside = !!g.inSmoke(p); } catch (e) { inside = false; }
          if (inside) { found = v3(p.x, p.y, p.z); break; }
        }
      }
    }
    if (found) this._emit('bulletWhiz', { pos: found });
  }

  // ───────────────────────────── 刀 ─────────────────────────────
  _resolveMelee(p, actor, def, hits, dir) {
    const origin = p.origin;
    const range = def.range > 0 ? def.range : 1.7;
    let best = null, bestT = Infinity;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a || a === actor || !a.alive || a.team === actor.team) continue;
      const hb = this._boxes(i);
      let t = -1, part = 'chest';
      const h = rayHitboxes(hb, origin, dir, range);
      if (h) { t = h.t; part = h.part; }
      else {
        // 宽容锥：准星射线到身体中轴（头 / 胸 / 腿三点）的垂距 ≤ 0.35m，且投影在 range 内
        const top = a.pos.y + (a.crouch > 0.5 ? 1.05 : 1.6);
        for (let k = 0; k < 3 && t < 0; k++) {
          const hy = k === 0 ? top : k === 1 ? a.pos.y + (a.crouch > 0.5 ? 0.8 : 1.2) : a.pos.y + 0.5;
          const vx = a.pos.x - origin.x, vy = hy - origin.y, vz = a.pos.z - origin.z;
          const tt = vx * dir.x + vy * dir.y + vz * dir.z;
          if (tt < 0 || tt > range) continue;
          const qx = vx - dir.x * tt, qy = vy - dir.y * tt, qz = vz - dir.z * tt;
          if (qx * qx + qy * qy + qz * qz <= KNIFE_TOL * KNIFE_TOL) t = tt;
        }
        if (t < 0) continue;
      }
      if (t > range || t >= bestT) continue;
      const c = this._chest;
      c.x = a.pos.x; c.y = a.pos.y + 1.2; c.z = a.pos.z;
      if (!this.col.lineOfSight(origin, c)) continue;
      bestT = t; best = { actor: a, part };
    }
    if (!best) {
      this._emit('knifeMiss', { actor, origin: v3(origin.x, origin.y, origin.z), dir: v3(dir.x, dir.y, dir.z) });
      return;
    }
    const v = best.actor;
    // 重击 damage2 / 轻击 damage
    const kd = p.heavy && def.damage2 ? Object.assign({}, def, { damage: def.damage2 }) : def;
    // 背后命中：dir 与目标朝向点积 > 0.5 → ×backstab（一击必杀）
    const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
    let override = null;
    if (dir.x * fx + dir.z * fz > 0.5) {
      const base = damageAt(kd, bestT, best.part, v.armor, v.helmet, false).damage;
      override = Math.max(base * (def.backstab || 1), v.hp + 1);
    }
    const point = v3(origin.x + dir.x * bestT, origin.y + dir.y * bestT, origin.z + dir.z * bestT);
    hits.push({ point, normal: v3(-dir.x, -dir.y, -dir.z), surface: 'flesh', actor: v, part: best.part });
    this._applyHit(v, actor, kd, bestT, best.part, dir, false, point, 'knife', override);
  }

  // ───────────────────────────── 事件处理 ─────────────────────────────
  _onKill(p) {
    try {
      if (!p || !p.victim) return;
      const v = p.victim;
      this._died.add(v);
      const att = p.attacker;
      // 击杀奖励
      if (att && att !== v && att.alive && att.team !== v.team) {
        const def = WEAPONS[p.weaponId];
        const reward = def && def.killReward > 0 ? def.killReward : 0;
        if (reward > 0) att.money = Math.min(MAX_MONEY, att.money + reward);
      }
      // 死亡时掉落主武器（若不是刀）
      const w = v.weapons && v.weapons[1];
      if (w && w.def && w.def.kind !== 'knife' && (this.phase === 'live' || this.phase === 'planted')) {
        v.weapons[1] = null;
        if (v.active === w) v.active = v.weapons[2] || v.weapons[3];
        this.droppedWeapons.push({ x: v.pos.x, y: v.pos.y, z: v.pos.z, weapon: w, ownerTeam: v.team, by: v, t: this._clock });
      }
      if (this.planting && this.planting.actor === v) this.planting = null;
      if (this.defusing && this.defusing.actor === v) {
        try { if (this.grenades && this.grenades.cancelDefuse) this.grenades.cancelDefuse(); } catch (e) { /* 忽略 */ }
        this.defusing = null;
        this._defuseOwn = 0;
      }
    } catch (e) { this._fail(e); }
  }

  _onBombDropped(p) {
    try {
      const a = p && p.actor;
      if (!a || !a.hasBomb) return;
      if (this.bomb.state !== 'carried') return;
      if (this.phase !== 'live' && this.phase !== 'planted') return;
      // 只有"带包的那个"死亡才掉包（Actor 的 hasBomb 可能被 grenades 重复置位）
      if (this.bomb.carrier && this.bomb.carrier !== a) { a.hasBomb = false; a.weapons[5] = null; return; }
      a.hasBomb = false;
      try { if (this.grenades && typeof this.grenades.drop === 'function') this.grenades.drop(a); } catch (e) { /* 忽略 */ }
      a.weapons[5] = null;
      if (a.active && a.active.def.slot === 5) a.active = a.weapons[1] || a.weapons[2] || a.weapons[3];
      this.bomb.state = 'dropped';
      this.bomb.carrier = null;
      this.bomb.site = null;
      this.bomb.pos = v3(a.pos.x, a.pos.y, a.pos.z);
      const db = this._droppedBomb();
      if (db && typeof db.x === 'number') this.bomb.pos = v3(db.x, db.y, db.z);
    } catch (e) { this._fail(e); }
  }

  _onBombPlanted(p) {
    try {
      if (!p) return;
      this._plantEventSeen = true;
      if (this.phase !== 'live') return;
      const actor = p.actor || null;
      if (actor) actor.hasBomb = false;
      if (actor && actor.weapons) {
        actor.weapons[5] = null;
        if (actor.active && actor.active.def.slot === 5) actor.active = actor.weapons[1] || actor.weapons[2] || actor.weapons[3];
      }
      const pos = p.pos ? v3(p.pos.x, p.pos.y, p.pos.z) : null;
      this.bomb.state = 'planted';
      this.bomb.site = p.site || null;
      this.bomb.pos = pos;
      this.bomb.carrier = null;
      this.bomb.timeLeft = this.bombTime;
      this.timeLeft = this.bombTime;
      const gb = this._grenadeBomb();
      if (gb && typeof gb.timeLeft === 'number') gb.timeLeft = this.bombTime;
      this.planting = null;
      // T 全员 +$300（阵亡者本回合不再获得任何金钱）
      for (const a of this.actors) {
        if (a && a.alive && a.team === 'T') a.money = Math.min(MAX_MONEY, a.money + PLANT_BONUS);
      }
      this.phase = 'planted';
      this._emit('roundPhase', { phase: 'planted', round: this.round });
    } catch (e) { this._fail(e); }
  }

  _onBombDefused(p) {
    try {
      if (!p) return;
      this._defuseEventSeen = true;
      if (this.phase !== 'planted') return;
      this.bomb.state = 'defused';
      if (p.pos) this.bomb.pos = v3(p.pos.x, p.pos.y, p.pos.z);
      const actor = p.actor || null;
      if (actor && actor.alive) actor.money = Math.min(MAX_MONEY, actor.money + DEFUSE_BONUS);
      this._endRound('CT', 'defuse');
    } catch (e) { this._fail(e); }
  }

  _onBombExploded(p) {
    try {
      if (p) this._explodeEventSeen = true;
      if (this.phase !== 'planted' || this.bomb.state === 'exploded') return;
      this.bomb.state = 'exploded';
      this.bomb.timeLeft = 0;
      if (p && p.pos) this.bomb.pos = v3(p.pos.x, p.pos.y, p.pos.z);
      this.timeLeft = 0;
      // 延后到本帧 grenades.update 跑完（爆炸伤害结算完）再判胜负
      this._pendingEnd = { winner: 'T', reason: 'bomb' };
    } catch (e) { this._fail(e); }
  }

  /** Actor 出手瞬间 → 真正投出。 */
  _onGrenadeRelease(p) {
    try {
      const a = p && p.actor;
      if (!this.throwGrenades) return;
      if (!a || !a.alive || !this.grenades || typeof this.grenades.throw !== 'function') return;
      const o = a.eyePos({ x: 0, y: 0, z: 0 });
      const d = a.aimDir({ x: 0, y: 0, z: -1 });
      const sp = 15;
      const origin = v3(o.x + d.x * 0.35, o.y - 0.08 + d.y * 0.35, o.z + d.z * 0.35);
      const vel = v3(d.x * sp + a.vel.x * 0.6, d.y * sp + 1.6, d.z * sp + a.vel.z * 0.6);
      this.grenades.throw(p.kind, a, origin, vel);
    } catch (e) { /* 忽略 */ }
  }

  /** Actor 主动丢弃当前武器 → 落到原地。 */
  _onDrop(p) {
    try {
      const a = p && p.actor;
      const w = p && p.weapon;
      if (!a || !w || !w.def) return;
      this.droppedWeapons.push({ x: a.pos.x, y: a.pos.y, z: a.pos.z, weapon: w, ownerTeam: a.team, by: a, t: this._clock });
    } catch (e) { /* 忽略 */ }
  }

  // ───────────────────────────── 内部工具 ─────────────────────────────
  _emit(name, payload) {
    try { this.bus.emit(name, payload); } catch (e) { /* 监听者异常不影响对局 */ }
  }

  _fail(e) {
    this.errorCount++;
    this.lastError = e;
  }
}

export default Match;
