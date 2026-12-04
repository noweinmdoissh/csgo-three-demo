// Bot AI：纯逻辑决策模块。输入 = Actor / Match / Nav / lvl / Collision / Bus，输出 = 每帧 cmd。
// 不 import three，不 import 任何项目模块，不碰渲染 / DOM / 音频。
//
// 约定见 docs/CONTRACTS.md 第 3 节。
//
// 结构：
//   TeamBoard —— 同一 match 内所有 Bot 共享的"团队黑板"（战术方案、角色分配、队友共享的敌人已知位置）
//   Bot       —— 状态机 + 感知 + 瞄准 + 走位 + 寻路 + 道具 + 经济
//
// 不作弊：敌人的真实坐标只在「自己 canSee 且在视野内」「听到枪声 / 脚步」「被其击中」「队友共享」之后
// 才会进入 board.mem；此后的一切行为（追击 / 搜索 / 架枪 / 扔雷）都只读这份带误差、会衰减的记忆。

// ───────────────────────────── 数学小工具（不依赖任何模块） ─────────────────────────────
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
/** 角度差 b - a，归一到 [-PI, PI]。 */
function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}
/** 世界方向 (dx,dz) → yaw（yaw=0 朝 -Z，正值向左）。 */
const yawOf = (dx, dz) => Math.atan2(-dx, -dz);

// ───────────────────────────── 常量 ─────────────────────────────
export const BOT_STATES = ['idle', 'move', 'engage', 'chase', 'search', 'plant', 'defuse', 'guard', 'retreat', 'follow'];

const FOV_COS = Math.cos((55 * Math.PI) / 180);     // 视野 110°
const ALERT_COS = Math.cos((84 * Math.PI) / 180);   // 被击中 / 听到枪声后的一小段时间里视野放宽
const NEAR_SENSE = 2.4;       // 近身余光：这么近不看朝向也算看见
const HEAR_RANGE = 40;        // 枪声可闻距离
const FOOT_RANGE = 13;        // 脚步声可闻距离
const MAX_SEES = 5;           // 每帧最多做 5 次 canSee
const REPLAN_MIN = 0.4;       // 两次寻路之间的最短间隔（秒）
const WALK_STIFF = 30;        // 走路时转视角的"弹簧刚度"
const PLANT_HOLD = 3.2;       // 只用于自估进度（真实判定在 Match）
const DEFUSE_HOLD = 7;
const FAR_DIST = 28;         // 超过这个距离看到敌人：边执行任务边压制射击，不进入站桩交战
const STALL_DIST = 30;       // 中距离（FAR_DIST 以内）被"钉住"超过 STALL_TIME 秒 → 边打边推进/换位
const STALL_TIME = 2.6;      // 同一目标持续交战多久后认为陷入僵持
const STALL_MIN = 9;         // 僵持时推进的最小距离（米）；太近就没有"推进"的意义
const IDLE_CHECK = 5;        // 防挂机检查周期（秒）
const GRAB_DIST = 18;          // 愿意走多远去捡一把更好的枪
const IDLE_MIN = 0.8;        // 周期内位移低于这个值就主动挪一步

// T 路线（lvl.named 的键）
const ROUTES = {
  long: ['a_long_n', 'a_long', 'a_long_door'],
  short: ['mid_arch', 'mid_doors', 'mid_south', 'a_short'],
  tun: ['b_tun_n', 'b_tun', 'b_tun_door'],
  bshort: ['mid_arch', 'mid_doors', 'mid_south', 'b_short'],
  mid: ['mid_arch', 'mid_doors', 'mid_south'],
};
// CT 防守站位与各自盯防的入口
const CT_POSTS = {
  A: { at: ['a_site_w', 'a_platform', 'a_site'], watch: ['a_long_door', 'a_short', 'a_long'] },
  mid: { at: ['mid_doors', 'mid_ct'], watch: ['mid_doors', 'mid_north'] },
  B: { at: ['b_site_e', 'b_site', 'b_site_w'], watch: ['b_tun_door', 'b_short', 'b_tun'] },
};
const SITE_WATCH = { A: ['a_long_door', 'a_short'], B: ['b_tun_door', 'b_short'] };
const NO_ACTORS = [];

// ───────────────────────────── 团队黑板 ─────────────────────────────
const boards = new WeakMap();
function getBoard(match) {
  let b = boards.get(match);
  if (!b) { b = new TeamBoard(); boards.set(match, b); }
  return b;
}

class TeamBoard {
  constructor() {
    this.round = -1;
    this.match = null;
    this.plan = { T: 'rushA', CT: '2-1-2' };
    this.siteT = null;        // T 当前要打的包点（default 方案在转点前为 null）
    this.flipAt = 12;         // default 方案的转点时刻（live 阶段计时）
    this.flipped = false;
    this.live = false;
    this.liveT0 = 0;
    this.role = new Map();    // actor → { idx, kind }
    this.mem = new Map();     // actor → { o, known, x, y, z, t, src }
    this.memRecs = [];
    this.defuser = null;
    this.defuserT = -99;
    this.picker = null;
    this.pickerT = -99;
    this.count = { T: 0, CT: 0 };
  }

  /** 每帧调用：回合变化时重新发牌。t = 该 Bot 的内部时钟。 */
  sync(match, lvl, rand, t, skill) {
    const round = match && typeof match.round === 'number' ? match.round : 0;
    if (round !== this.round || match !== this.match) this._reset(match, lvl, rand, round, skill);
    const phase = match && match.phase;
    if (phase === 'live' && !this.live) { this.live = true; this.liveT0 = t; }
    else if (phase === 'freeze' && this.live) this.live = false;
    if (this.plan.T === 'default' && !this.flipped && this.live && t - this.liveT0 > this.flipAt) {
      this.flipped = true;
      this.siteT = this.flipSite;
      for (const [a, r] of this.role) {
        if (a.team !== 'T' || r.kind === 'escort') continue;
        r.kind = r.idx % 2 === 0 ? (this.siteT === 'A' ? 'long' : 'tun') : (this.siteT === 'A' ? 'short' : 'bshort');
      }
    }
  }

  _reset(match, lvl, rand, round, skill) {
    this.round = round;
    this.match = match;
    this.live = false;
    this.flipped = false;
    this.defuser = null; this.defuserT = -99;
    this.picker = null; this.pickerT = -99;
    this.mem.clear();
    this.memRecs.length = 0;
    this.role.clear();
    const T = [], CT = [];
    const list = (match && match.actors) || [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a) continue;
      const rec = { o: a, known: false, x: 0, y: 0, z: 0, t: -99, src: 0 };
      this.mem.set(a, rec);
      this.memRecs.push(rec);
      if (a.team === 'T') T.push(a); else CT.push(a);
    }
    this.count.T = T.length; this.count.CT = CT.length;
    const s = clamp(skill ?? 0.6, 0, 1);

    // ── T：按 skill 加权随机方案 ──
    const w = [
      ['rushA', 0.95 - 0.55 * s], ['rushB', 0.95 - 0.55 * s],
      ['splitA', 0.2 + 0.5 * s], ['splitB', 0.2 + 0.5 * s],
      ['default', 0.1 + 0.75 * s],
    ];
    let sum = 0;
    for (const e of w) sum += e[1];
    let r = rand() * sum, plan = w[0][0];
    for (const e of w) { r -= e[1]; if (r <= 0) { plan = e[0]; break; } }
    this.plan.T = plan;
    this.flipSite = rand() < 0.5 ? 'A' : 'B';
    this.flipAt = 7 + rand() * 8;
    this.siteT = plan === 'rushA' || plan === 'splitA' ? 'A' : plan === 'rushB' || plan === 'splitB' ? 'B' : null;
    for (let i = 0; i < T.length; i++) {
      let kind;
      if (plan === 'rushA') kind = 'long';
      else if (plan === 'rushB') kind = 'tun';
      else if (plan === 'splitA') kind = i % 2 === 0 ? 'long' : 'short';
      else if (plan === 'splitB') kind = i % 2 === 0 ? 'tun' : 'bshort';
      else kind = 'mid';
      // 第二个人给带包者当护卫
      if (i === 1 && T.length >= 3) kind = 'escort';
      this.role.set(T[i], { idx: i, kind });
    }

    // ── CT：2-1-2（高手偶尔 3-1-1 赌点）──
    const ct = [['2-1-2', 1]];
    if (s >= 0.7) { ct.push(['3-1-1A', 0.22], ['3-1-1B', 0.22]); }
    sum = 0;
    for (const e of ct) sum += e[1];
    r = rand() * sum;
    let cp = '2-1-2';
    for (const e of ct) { r -= e[1]; if (r <= 0) { cp = e[0]; break; } }
    this.plan.CT = cp;
    const slots = cp === '3-1-1A' ? ['A', 'A', 'mid', 'A', 'B'] : cp === '3-1-1B' ? ['A', 'B', 'mid', 'B', 'B'] : ['A', 'A', 'mid', 'B', 'B'];
    for (let i = 0; i < CT.length; i++) this.role.set(CT[i], { idx: i, kind: slots[i % slots.length] });
    void lvl;
  }

  /** 炸弹安放后：选离炸弹最近的 CT 拆除（带一点粘性，避免来回换人）。 */
  electDefuser(match, t) {
    if (t - this.defuserT < 0.5 && this.defuser && this.defuser.alive) return;
    this.defuserT = t;
    const bomb = match.bomb;
    if (!bomb || !bomb.pos) { this.defuser = null; return; }
    const list = match.actors || [];
    let best = null, bd = Infinity, cur = null;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a || !a.alive || a.team !== 'CT') continue;
      const d = Math.hypot(a.pos.x - bomb.pos.x, a.pos.z - bomb.pos.z);
      if (a === this.defuser) cur = d;
      // 已经在拆的人给 6m 的粘性优势
      const score = d - (a === this.defuser ? 6 : 0);
      if (score < bd) { bd = score; best = a; }
    }
    if (best) this.defuser = best;
    void cur;
  }

  /** 炸弹掉在地上：选最近的 T 去捡。 */
  electPicker(match, t) {
    if (t - this.pickerT < 0.5 && this.picker && this.picker.alive) return;
    this.pickerT = t;
    const bomb = match.bomb;
    if (!bomb || bomb.state !== 'dropped' || !bomb.pos) { this.picker = null; return; }
    const list = match.actors || [];
    let best = null, bd = Infinity;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a || !a.alive || a.team !== 'T') continue;
      const d = Math.hypot(a.pos.x - bomb.pos.x, a.pos.z - bomb.pos.z);
      if (d < bd) { bd = d; best = a; }
    }
    this.picker = best;
  }
}

// ───────────────────────────── Bot ─────────────────────────────
export class Bot {
  /**
   * @param {{actor:object, match:object, nav:object, lvl:object, col:object, bus?:object, rand?:Function, skill?:number}} o
   */
  constructor(o = {}) {
    this.actor = o.actor || null;
    this.match = o.match || null;
    this.nav = o.nav || null;
    this.lvl = o.lvl || null;
    this.col = o.col || null;
    this.bus = o.bus || null;
    this.rand = typeof o.rand === 'function' ? o.rand : Math.random;
    const s = (this.skill = clamp(o.skill ?? 0.6, 0, 1));

    // —— skill 派生参数 ——
    this.react = lerp(0.45, 0.18, s);            // 反应时间（秒）
    this.aimStiff = lerp(55, 150, s);            // 瞄准弹簧刚度
    this.aimZeta = lerp(0.62, 0.82, s);          // 阻尼比：<1 会过冲
    this.maxTurn = lerp(5.2, 10.5, s);           // 最大转向角速度（rad/s）
    this.aimNoise = lerp(0.05, 0.009, s);        // 瞄准抖动幅度（弧度）
    this.headPref = lerp(0.03, 0.3, s);          // 瞄头的概率
    this.recoilComp = lerp(0.35, 0.92, s);       // 压枪补偿比例
    this.memTime = lerp(4.5, 8.5, s);            // 记忆保持（秒）
    this.useUtil = this.rand() < lerp(0.12, 0.95, clamp((s - 0.3) / 0.5, 0, 1)); // 是否用道具
    this.flank = s >= 0.7;                       // 是否绕后
    this.retreatHp = 28 + Math.round(s * 12);

    this.cmd = {
      moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, crouch: false, walk: false,
      fire: false, fire2: false, reload: false, use: false, switchSlot: 0, drop: false, throwKind: null, buy: null,
    };
    this.yaw = 0; this.pitch = 0; this.yawVel = 0; this.pitchVel = 0;
    this.t = 0;
    this.state = 'idle';
    this.stats = { pathFail: 0, stuck: 0, errors: 0, replans: 0, sees: 0, seeCalls: 0, throws: 0, shots: 0, skips: 0, nudges: 0 };

    // 复用缓冲
    this.vis = new Map();        // actor → { o, v, last, react }
    this.visRecs = [];
    this._cand = new Array(MAX_SEES).fill(null);
    this._candD = new Float64Array(MAX_SEES);
    this._eye = { x: 0, y: 0, z: 0 };
    this._v1 = { x: 0, y: 0, z: 0 };
    this._v2 = { x: 0, y: 0, z: 0 };
    this._tmp = { x: 0, y: 0, z: 0 };
    this._cover = { x: 0, y: 0, z: 0 };
    this._avoid = [];
    this._pathOpts = { avoid: this._avoid, goalRadius: 3 };
    this.goal = { x: 0, y: 0, z: 0 };
    this.post = { x: 0, y: 0, z: 0 };
    this.post2 = { x: 0, y: 0, z: 0 };
    this.lk = { x: 0, y: 0, z: 0, age: 0, d: 0, actor: null };
    this.board = null;
    this._errLogged = false;
    this._round = -1;
    this._resetRound(-1);
  }

  // ───────────────────────────── 回合重置 ─────────────────────────────
  _resetRound(round) {
    const a = this.actor;
    this._round = round;
    this.state = 'idle';
    this.path = null; this.pi = 0; this.route = null; this.ri = 0;
    this.planT = -99; this.forceReplan = false; this.failN = 0;
    this.goal.x = NaN; this.goal.y = 0; this.goal.z = NaN;
    this.buyPlan = null; this.buyIdx = 0; this.buyT = 0;
    this.hasPost = false; this.postIsBomb = false; this.arrived = false;
    this.idleMoveT = 0; this.moving = false;
    this.guardYaw = 0; this.lookPhase = this.rand() * TAU;
    this.target = null; this.lastAttacker = null; this.farT = null;
    this.engCover = false;
    this.idleT = 0; this.idleX = 0; this.idleZ = 0; this.nudgeT = 0;
    this.nudge = { x: 0, y: 0, z: 0 };
    this.reactT = 0; this.alertT = 0; this.hurtT = 0; this.turnAwayT = 0; this.turnAwayYaw = 0;
    this.fleeT = 0; this.fleeX = 0; this.fleeZ = 0;
    this.lastSeenT = -99;
    this.searchLeft = 0; this.searchT = 0; this.hasSearchPt = false;
    this.retreatT = 0; this.hasCover = false;
    this.plantT = 0; this.defuseT = 0;
    this.throwCd = 0; this.utilDone = 0;
    this.burstLeft = 0; this.burstT = 0; this.pauseT = 0; this.semiT = 0;
    this.engPhase = 0; this.engT = 0; this.strafeDir = 0; this.crouchNow = false;
    this._engT = null; this._roleKind = null; this._kind = 'long';
    this.aimHead = false; this.nT = 0; this.nY = 0; this.nP = 0;
    this.stuckT = 0; this.stuckN = 0; this.unstickT = 0; this.unstickDir = 1; this.jumpOnce = false;
    this.wpnT = 0;
    if (a) {
      this.yaw = a.yaw || 0; this.pitch = 0; this.yawVel = 0; this.pitchVel = 0;
      this.stuckX = a.pos.x; this.stuckZ = a.pos.z; this.idleX = a.pos.x; this.idleZ = a.pos.z;
    }
    this.vis.clear();
    this.visRecs.length = 0;
    const list = this._actors();
    for (let i = 0; i < list.length; i++) {
      if (!list[i]) continue;
      const r = { o: list[i], v: false, last: -99, react: 0 };
      this.vis.set(list[i], r);
      this.visRecs.push(r);
    }
  }

  // ───────────────────────────── 事件 ─────────────────────────────
  onEvent(name, p) {
    try {
      if (!p) return;
      const a = this.actor;
      if (name === 'roundPhase') {
        if (typeof p.round === 'number' && p.round !== this._round) this._resetRound(p.round);
        return;
      }
      if (!a || !a.alive) return;
      const board = getBoard(this.match);
      switch (name) {
        case 'shot': {
          const s = p.actor;
          if (!s || s === a || s.team === a.team) return;
          const o = p.origin || s.pos;
          if (!o) return;
          const dx = o.x - a.pos.x, dz = o.z - a.pos.z, d = Math.hypot(dx, dz);
          if (d > HEAR_RANGE) return;
          // 大致朝向（±100°）听得更准
          const dot = d > 0.01 ? (dx * -Math.sin(this.yaw) + dz * -Math.cos(this.yaw)) / d : 1;
          const err = d * (dot > -0.17 ? 0.07 : 0.17) * (1.25 - this.skill * 0.7) + 0.4;
          this._remember(board, s, o.x + (this.rand() * 2 - 1) * err, o.y, o.z + (this.rand() * 2 - 1) * err, 1);
          this.alertT = Math.max(this.alertT, 1.6);
          break;
        }
        case 'hit': {
          const v = p.victim, at = p.attacker;
          if (!at || at.team === a.team) return;
          if (v === a) {
            this._remember(board, at, at.pos.x + (this.rand() * 2 - 1) * 1.5, at.pos.y, at.pos.z + (this.rand() * 2 - 1) * 1.5, 1);
            this.hurtT = 1.6; this.alertT = Math.max(this.alertT, 2.6);
            this.lastAttacker = at;
          } else if (v && v.team === a.team) {
            // 队友被打：无线电里能知道大概方向
            this._remember(board, at, at.pos.x + (this.rand() * 2 - 1) * 2.5, at.pos.y, at.pos.z + (this.rand() * 2 - 1) * 2.5, 1);
          }
          break;
        }
        case 'kill': {
          const v = p.victim, at = p.attacker;
          if (v && v.team !== a.team) { const s = board.mem.get(v); if (s) s.known = false; }
          if (at && at.team !== a.team && at !== a) {
            this._remember(board, at, at.pos.x + (this.rand() * 2 - 1) * 2.5, at.pos.y, at.pos.z + (this.rand() * 2 - 1) * 2.5, 1);
          }
          break;
        }
        case 'footstep': {
          const s = p.actor;
          if (!s || s === a || s.team === a.team || p.run === false) return;
          const d = Math.hypot(s.pos.x - a.pos.x, s.pos.z - a.pos.z);
          if (d > FOOT_RANGE) return;
          this._remember(board, s, s.pos.x + (this.rand() * 2 - 1) * 1.2, s.pos.y, s.pos.z + (this.rand() * 2 - 1) * 1.2, 1);
          break;
        }
        case 'grenadeExplode': {
          const q = p.pos;
          if (!q) return;
          const dx = q.x - a.pos.x, dz = q.z - a.pos.z, d = Math.hypot(dx, dz);
          if (p.kind === 'he' && d < 9 && d > 0.1) {
            this.fleeT = 0.8; this.fleeX = dx / d; this.fleeZ = dz / d;
          } else if (p.kind === 'flash' && d < 20) {
            const dot = (dx * -Math.sin(this.yaw) + dz * -Math.cos(this.yaw)) / (d || 1);
            if (dot > 0.25) { this.turnAwayT = 1.0; this.turnAwayYaw = yawOf(dx, dz) + Math.PI; }
          }
          break;
        }
        case 'bombPlanted':
          this.hasPost = false; this.arrived = false; this.path = null; this.forceReplan = true;
          this.route = null;
          break;
        case 'bombDefused':
        case 'bombExploded':
          this.state = 'idle'; this.path = null;
          break;
        default:
          break;
      }
    } catch (e) {
      this.stats.errors++;
    }
  }

  /** 写入团队共享记忆（带误差）。src: 1=听到 / 2=看见。 */
  _remember(board, o, x, y, z, src) {
    const s = board.mem.get(o);
    if (!s) return;
    if (s.known && src < s.src && this.t - s.t < 1.2) return; // 刚亲眼看到过，别用听来的覆盖
    s.known = true; s.x = x; s.y = y; s.z = z; s.t = this.t; s.src = src;
  }

  _actors() { const m = this.match; return (m && m.actors) || NO_ACTORS; }

  // ───────────────────────────── 每帧 ─────────────────────────────
  /**
   * @param {number} dt
   * @returns {object} 复用的 cmd 对象（字段齐全）
   */
  update(dt) {
    const c = this.cmd;
    c.moveX = 0; c.moveZ = 0; c.jump = false; c.crouch = false; c.walk = false;
    c.fire = false; c.fire2 = false; c.reload = false; c.use = false;
    c.switchSlot = 0; c.drop = false; c.throwKind = null; c.buy = null;
    this._mvx = 0; this._mvz = 0; this._moved = false;
    try {
      this._tick(dt > 0 ? (dt > 0.1 ? 0.1 : dt) : 0);
    } catch (e) {
      this.stats.errors++;
      if (!this._errLogged) { this._errLogged = true; if (typeof console !== 'undefined') console.error('[bot]', this.actor && this.actor.name, e); }
    }
    c.yaw = this.yaw;
    c.pitch = clamp(this.pitch, -1.55, 1.55);
    return c;
  }

  _tick(dt) {
    const a = this.actor, m = this.match;
    if (!a) return;
    if (!a.alive) { this.state = 'dead'; return; }
    this.t += dt;
    const board = (this.board = getBoard(m || this));
    board.sync(m || this, this.lvl, this.rand, this.t, this.skill);
    if (board.round !== this._round) this._resetRound(board.round);
    const phase = (m && m.phase) || 'live';
    this._perceive(dt, board);
    if (phase === 'freeze') {
      this.state = 'idle';
      this._buy(dt);
      this._look(this.yaw + Math.sin(this.t * 0.9 + this.lookPhase) * 0.6, 0, dt, 6, 1);
      return;
    }
    if (phase === 'over') {
      this.state = 'idle';
      this._look(this.yaw + Math.sin(this.t * 0.9 + this.lookPhase) * 0.6, 0, dt, 6, 1);
      return;
    }
    this.state = this._decide(phase, board);
    this._act(dt, phase, board);
    this._flushMove();
    this._stuck(dt);
  }

  // ───────────────────────────── 感知 ─────────────────────────────
  _perceive(dt, board) {
    const a = this.actor, m = this.match;
    this.reactT -= dt;
    this.alertT = Math.max(0, this.alertT - dt);
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.turnAwayT = Math.max(0, this.turnAwayT - dt);
    this.fleeT = Math.max(0, this.fleeT - dt);
    this.throwCd = Math.max(0, this.throwCd - dt);
    const vr = this.visRecs;
    for (let i = 0; i < vr.length; i++) vr[i].v = false;
    const list = this._actors();
    if (!list.length || typeof a.canSee !== 'function') return;

    // 记忆衰减
    const recs = board.memRecs;
    for (let i = 0; i < recs.length; i++) {
      const s = recs[i];
      if (!s.known) continue;
      if (this.t - s.t > this.memTime || !s.o.alive) s.known = false;
    }

    // 候选：最近的 5 个存活敌人（插入排序，不分配）
    const cand = this._cand, cd = this._candD;
    let n = 0;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const lim = this.alertT > 0 ? ALERT_COS : FOV_COS;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o || o === a || !o.alive || o.team === a.team) continue;
      const dx = o.pos.x - a.pos.x, dz = o.pos.z - a.pos.z;
      const d2 = dx * dx + dz * dz;
      if (n < MAX_SEES) {
        let j = n++;
        while (j > 0 && cd[j - 1] > d2) { cand[j] = cand[j - 1]; cd[j] = cd[j - 1]; j--; }
        cand[j] = o; cd[j] = d2;
      } else if (d2 < cd[MAX_SEES - 1]) {
        let j = MAX_SEES - 1;
        while (j > 0 && cd[j - 1] > d2) { cand[j] = cand[j - 1]; cd[j] = cd[j - 1]; j--; }
        cand[j] = o; cd[j] = d2;
      }
    }
    for (let k = 0; k < n; k++) {
      const o = cand[k];
      let vis = false;
      this.stats.seeCalls++;
      if (a.canSee(o)) {
        const d = Math.sqrt(cd[k]);
        if (d < NEAR_SENSE) vis = true;
        else {
          const dx = o.pos.x - a.pos.x, dz = o.pos.z - a.pos.z;
          vis = (dx * fx + dz * fz) / d >= lim;
        }
      }
      if (!vis) continue;
      const v = this.vis.get(o);
      if (!v) continue;
      const s = board.mem.get(o);
      if (s) { s.known = true; s.x = o.pos.x; s.y = o.pos.y; s.z = o.pos.z; s.t = this.t; s.src = 2; }
      this.stats.sees++;
      if (this.t - v.last > 0.7) v.react = this.react + this.rand() * 0.14; // 重新发现 → 重新计反应时间
      v.v = true; v.last = this.t;
      this.lastSeenT = this.t;
    }
  }

  /** 选目标：可见的最近威胁（刚打过我的、已经在瞄的优先）。 */
  _pickTarget() {
    const a = this.actor, m = this.match;
    const list = this._actors();
    let best = null, bs = Infinity;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o || o === a || !o.alive || o.team === a.team) continue;
      const v = this.vis.get(o);
      if (!v || !v.v) continue;
      let sc = Math.hypot(o.pos.x - a.pos.x, o.pos.z - a.pos.z);
      if (o === this.lastAttacker && this.hurtT > 0) sc -= 9;
      if (o === this.target) sc -= 3;
      if (sc < bs) { bs = sc; best = o; }
    }
    if (best) return best;
    // 目标刚闪开不到 0.3 秒：先别放弃
    const t = this.target;
    if (t && t.alive) {
      const v = this.vis.get(t);
      if (v && this.t - v.last < 0.3) return t;
    }
    return null;
  }

  /** 最新的"最后已知位置"（不含当前可见的）。 */
  _lastKnown(board) {
    const a = this.actor, lk = this.lk;
    let bt = -99, bo = null, bs = null;
    const recs = board.memRecs;
    for (let i = 0; i < recs.length; i++) {
      const s = recs[i];
      if (!s.known || !s.o.alive) continue;
      const v = this.vis.get(s.o);
      if (v && v.v) continue;
      if (s.t > bt) { bt = s.t; bo = s.o; bs = s; }
    }
    if (!bs) { lk.actor = null; return null; }
    lk.actor = bo; lk.x = bs.x; lk.y = bs.y; lk.z = bs.z;
    lk.age = this.t - bs.t;
    lk.d = Math.hypot(bs.x - a.pos.x, bs.z - a.pos.z);
    return lk;
  }

  _siteByName(name) {
    const sites = this.lvl && this.lvl.sites;
    if (!sites || !name) return null;
    for (let i = 0; i < sites.length; i++) if (sites[i].name === name) return sites[i];
    return null;
  }

  _inSite(pos) {
    const sites = this.lvl && this.lvl.sites;
    if (!sites) return null;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (Math.hypot(pos.x - s.x, pos.z - s.z) < s.r - 0.25) return s;
    }
    return null;
  }

  // ───────────────────────────── 决策 ─────────────────────────────
  _decide(phase, board) {
    const a = this.actor, m = this.match;
    const tgt = (this.target = this._pickTarget());
    const bomb = (m && m.bomb) || null;
    const bState = bomb ? bomb.state : 'none';
    const planted = bState === 'planted';
    const live = phase === 'live';

    // 正在安放
    if (this.state === 'plant') {
      const tv = tgt ? this.vis.get(tgt) : null;
      if (live && a.hasBomb && this._inSite(a.pos) && !(tv && tv.v && Math.hypot(tgt.pos.x - a.pos.x, tgt.pos.z - a.pos.z) < 7)) return 'plant';
    }
    // 正在拆除：一旦开始就坚持到底，除非快死了
    if (this.state === 'defuse' && planted) {
      const dT = tgt && this.vis.get(tgt).v ? Math.hypot(tgt.pos.x - a.pos.x, tgt.pos.z - a.pos.z) : 99;
      const quit = (this.hurtT > 0 && a.hp < 38) || (dT < 5 && a.hp < 65) || (typeof bomb.timeLeft === 'number' && bomb.timeLeft < 0.4);
      if (!quit) return 'defuse';
    }
    if (tgt) {
      const td = Math.hypot(tgt.pos.x - a.pos.x, tgt.pos.z - a.pos.z);
      // 带包者：推进优先。远距离（或被钉在僵持里）时继续任务并压制射击，不进入站桩交战 ——
      // 否则带包者会在中路被一个敌人钉住整局，永远到不了包点。
      const carrier = !!a.hasBomb && live;
      const far = td > FAR_DIST || (carrier && td > 9);
      if (far && this.hurtT <= 0 && this.state !== 'engage') this.farT = tgt;   // 远距离：不站桩，继续任务并压制射击
      else { this.farT = null; return 'engage'; }
    } else this.farT = null;

    // 残血撤退
    if (this.state === 'retreat' && this.retreatT > 0) return 'retreat';
    if (a.hp < this.retreatHp && this.t - this.lastSeenT < 2.5 && !planted) return 'retreat';

    // 炸弹已安放
    if (planted && bomb.pos) {
      if (a.team === 'CT') {
        board.electDefuser(m, this.t);
        if (board.defuser === a) {
          this._ensurePost(board, bomb, true);
          this.post.x = bomb.pos.x; this.post.y = bomb.pos.y || 0; this.post.z = bomb.pos.z;   // 直奔炸弹
          const d = Math.hypot(a.pos.x - bomb.pos.x, a.pos.z - bomb.pos.z);
          if (d < 1.05) return 'defuse';
          this.arrived = false;
          return 'move';
        }
        this._ensurePost(board, bomb, true);
        if (this.arrived) return 'guard';
        return 'move';
      }
      this._ensurePost(board, bomb, true);
      if (this.arrived) return 'guard';
      return 'move';
    }

    // 交火后目标丢失 → 追击 / 搜索
    const lk = this._lastKnown(board);
    if (this.state === 'search' && this.searchLeft > 0 && this.hasSearchPt !== undefined) {
      // 搜索没做完就不回任务（除非有新的记忆）
      const fresh = lk && lk.age < 1.0 && lk.d > 3;
      if (!fresh) return 'search';
    }
    const hunting = this.state === 'engage' || this.state === 'chase';
    if (lk && hunting && lk.age < 4) return lk.d < 1.6 ? 'search' : 'chase';
    if (this.state === 'search' && this.searchLeft > 0) return 'search';

    // 炸弹掉在地上：T 去捡
    if (live && bState === 'dropped' && bomb.pos && a.team === 'T') {
      board.electPicker(m, this.t);
      if (board.picker === a) return 'pickup';
    }

    // 地上有比自己手里更好的主武器 / 手枪 → 去捡（Match 会在 1.2m 内自动拾取）
    // 只在没被敌人盯上、且掉落物不远时去，避免为一把枪送死。
    if (live && !this.target && this.hurtT <= 0) {
      const w = this._wantWeapon();
      if (w) return 'grab';
    }

    // 任务
    if (a.team === 'T') {
      const role = board.role.get(a) || { idx: 0, kind: 'long' };
      // 带包者永远按包点选路（可能与原方案路线不同）
      const kind = a.hasBomb && board.siteT
        ? (board.siteT === 'A' ? (role.idx % 2 ? 'short' : 'long') : (role.idx % 2 ? 'bshort' : 'tun'))
        : role.kind;
      if (kind !== this._roleKind) {
        // 转点 / 换方案 / 捡到包：路线作废，重新规划
        this._roleKind = kind; this._kind = kind;
        this.route = null; this.hasPost = false; this.arrived = false; this.path = null; this.forceReplan = true;
      }
      if (role.kind === 'escort' && !a.hasBomb) return 'follow';
      if (!this.route) this._planT(board, role, kind);
      if (a.hasBomb && board.siteT) {
        const here = this._inSite(a.pos);
        if (here && here.name === board.siteT) return 'plant';
        return 'move';
      }
      if (this.route && this.ri < this.route.length) return 'move';
      this._ensurePost(board, bomb, false);
      return this.arrived ? 'guard' : 'move';
    }
    // CT
    this._ensurePost(board, bomb, false);
    if (!this.hasPost) return 'move';
    return this.arrived ? 'guard' : 'move';
  }

  /** 规划 T 的进攻路线（每回合 / 转点时一次）。 */
  _planT(board, role, kind) {
    const a = this.actor, lvl = this.lvl;
    if (!lvl || !lvl.named) { this.route = []; return; }
    const names = ROUTES[kind] || ROUTES.long;
    this._kind = kind;
    const pts = [];
    for (let i = 0; i < names.length; i++) { const p = lvl.named[names[i]]; if (p) pts.push(p); }
    const site = board.siteT && lvl.sites ? lvl.sites.find((s) => s.name === board.siteT) : null;
    if (site) {
      const ang = this.rand() * TAU, rr = 0.6 + this.rand() * 1.5;
      pts.push({ x: site.x + Math.cos(ang) * rr, y: 0, z: site.z + Math.sin(ang) * rr });
    }
    this.route = pts; this.ri = 0; this.arrived = false;
    void a;
  }

  /** 设定守卫站位（每回合一次；炸弹安放后重设）。 */
  _ensurePost(board, bomb, onBomb) {
    const a = this.actor, lvl = this.lvl, nav = this.nav;
    if (this.hasPost && this.postIsBomb === onBomb) return;
    this.hasPost = true; this.postIsBomb = onBomb; this.arrived = false; this.path = null; this.forceReplan = true;
    this.idleMoveT = 1.5 + this.rand() * 2; this.moving = false;
    this._avoid.length = 0;
    let look = null;
    if (onBomb && bomb && bomb.pos && lvl && lvl.named) {
      // 回防 / 守包：站炸弹附近，盯入口
      const p = bomb.pos;
      const q = nav && nav.randomNear ? nav.randomNear(p.x, p.y || 0, p.z, a.team === 'CT' && board.defuser !== a ? 5.5 : 3, this.rand, this._tmp) : null;
      this.post.x = q ? q.x : p.x; this.post.y = q ? q.y : (p.y || 0); this.post.z = q ? q.z : p.z;
      const site = this._siteByName(bomb.site);
      const w = SITE_WATCH[site ? site.name : 'A'] || SITE_WATCH.A;
      const idx = board.role.get(a) ? board.role.get(a).idx : 0;
      look = lvl.named[w[idx % w.length]];
      // 高手绕后：回防时避开正门
      if (this.flank && a.team === 'CT' && board.defuser !== a && idx % 2 === 1 && look) {
        this._avoid.push({ x: look.x, z: look.z, r: 7, cost: 14 });
        look = lvl.named[w[(idx + 1) % w.length]];
      }
    } else if (a.team === 'CT' && lvl && lvl.named) {
      const role = board.role.get(a) || { idx: 0, kind: 'A' };
      const def = CT_POSTS[role.kind] || CT_POSTS.A;
      const base = lvl.named[def.at[role.idx % def.at.length]] || lvl.named.ct_spawn || a.pos;
      const q = nav && nav.randomNear ? nav.randomNear(base.x, base.y || 0, base.z, 2.2, this.rand, this._tmp) : null;
      this.post.x = q ? q.x : base.x; this.post.y = q ? q.y : (base.y || 0); this.post.z = q ? q.z : base.z;
      look = lvl.named[def.watch[role.idx % def.watch.length]] || null;
    } else {
      // T 到包点后：散开守包点，高手站到包点外侧
      const site = lvl && lvl.sites ? lvl.sites.find((s) => s.name === board.siteT) : null;
      const c = site || a.pos;
      const r = this.flank ? 4.5 + this.rand() * 2 : 1.5 + this.rand() * 2.5;
      const q = nav && nav.randomNear ? nav.randomNear(c.x, 0, c.z, r, this.rand, this._tmp) : null;
      this.post.x = q ? q.x : c.x; this.post.y = q ? q.y : 0; this.post.z = q ? q.z : c.z;
      const w = SITE_WATCH[site ? site.name : 'A'] || SITE_WATCH.A;
      const idx = board.role.get(a) ? board.role.get(a).idx : 0;
      look = lvl && lvl.named ? lvl.named[w[idx % w.length]] : null;
    }
    if (look) this.guardYaw = yawOf(look.x - this.post.x, look.z - this.post.z);
    else this.guardYaw = this.yaw;
  }

  // ───────────────────────────── 行为 ─────────────────────────────
  _act(dt, phase, board) {
    const a = this.actor, c = this.cmd, m = this.match;
    const bomb = (m && m.bomb) || null;
    const st = this.state;
    this.state = st;
    switch (st) {
      case 'engage': this._actEngage(dt); break;
      case 'chase': this._actChase(dt); break;
      case 'search': this._actSearch(dt); break;
      case 'plant': this._actPlant(dt); break;
      case 'defuse': this._actDefuse(dt, bomb); break;
      case 'guard': this._actGuard(dt, board, bomb); break;
      case 'retreat': this._actRetreat(dt, board); break;
      case 'follow': this._actFollow(dt, board, bomb); break;
      case 'pickup': this._actPickup(dt, bomb); break;
      case 'grab': this._actGrab(dt); break;
      case 'move': this._actMove(dt, phase, board, bomb); break;
      default: break;
    }
    // 闪光弹出手后转身背对
    if (this.turnAwayT > 0) { this._look(this.turnAwayYaw, 0, dt, 40, 1); c.fire = false; }
    // 躲手雷
    if (this.fleeT > 0 && st !== 'plant' && st !== 'defuse') {
      this._moveWorld(-this.fleeX, -this.fleeZ);
      c.fire = false;
    }
    // 防挂机兜底：除安放 / 拆除外，任何状态每 IDLE_CHECK 秒位移不足就主动挪一步
    if (st !== 'plant' && st !== 'defuse') {
      if (this.nudgeT > 0) {
        this.nudgeT -= dt;
        this._goTo(this.nudge.x, this.nudge.y, this.nudge.z, dt, 0.5);
        if (this.nudgeT <= 0) this.path = null;
      }
      this.idleT += dt;
      if (this.idleT >= IDLE_CHECK) {
        const mv = Math.hypot(a.pos.x - this.idleX, a.pos.z - this.idleZ);
        this.idleT = 0; this.idleX = a.pos.x; this.idleZ = a.pos.z;
        if (mv < IDLE_MIN && this.nudgeT <= 0) this._nudge();
      }
    } else { this.idleT = 0; this.idleX = a.pos.x; this.idleZ = a.pos.z; this.nudgeT = 0; }
    this._weapon(dt, st);
    void c;
  }

  /** 主动挪一步：找一个 3~10m 内的随机可达点走过去。 */
  _nudge() {
    const a = this.actor, nav = this.nav;
    if (!nav || !nav.randomNear) return;
    for (let r = 3; r <= 10; r += 3.5) {
      const q = nav.randomNear(a.pos.x, a.pos.y, a.pos.z, r, this.rand, this._tmp);
      if (q) {
        this.nudge.x = q.x; this.nudge.y = q.y; this.nudge.z = q.z;
        this.nudgeT = 1.6; this.path = null; this.forceReplan = true;
        this.stats.nudges++;
        return;
      }
    }
  }

  _actMove(dt, phase, board, bomb) {
    const a = this.actor;
    const role = board.role.get(a);
    if (a.team === 'T') {
      if (!this.route && role && role.kind !== 'escort') this._planT(board, role, role.kind);
      const r = this.route;
      if (r && this.ri < r.length) {
        const q = r[this.ri];
        const last = this.ri === r.length - 1;
        const d = Math.hypot(q.x - a.pos.x, q.z - a.pos.z);
        if (d < (last ? 1.3 : 2.4) || this._goTo(q.x, q.y || 0, q.z, dt, last ? 1.0 : 1.8)) {
          this.ri++; this.path = null; this.forceReplan = true;
        }
        this._moveLook(dt, board);
        if (this.ri > 0 && this.ri <= r.length) this._utility(dt, board, r[this.ri - 1], bomb);
        return;
      }
      // 路线走完：带包者进包点，其余人去站位
      const site = this.lvl && this.lvl.sites ? this._siteByName(board.siteT) : null;
      if (a.hasBomb && site) {
        if (this._goTo(site.x, 0, site.z, dt, 1.2)) this.arrived = true;
      } else if (this._goTo(this.post.x, this.post.y, this.post.z, dt, 0.8)) this.arrived = true;
      this._moveLook(dt, board);
      return;
    }
    // CT
    if (!this.hasPost) this._ensurePost(board, bomb, false);
    if (this._goTo(this.post.x, this.post.y, this.post.z, dt, 0.9)) this.arrived = true;
    this._moveLook(dt, board);
  }

  /** 移动时的视角：平时看路；警觉 / 有新鲜记忆时转头看过去。 */
  /** 远距离看到敌人：枪口转过去并点射压制。返回是否接管了视角。 */
  _farAim(dt) {
    const ft = this.farT;
    if (!ft || !ft.alive) { this.farT = null; return false; }
    const v = this.vis.get(ft);
    if (!v || !v.v) { this.farT = null; return false; }
    const a = this.actor, c = this.cmd;
    const ey = a.pos.y + (a.eyeHeight || 1.62);
    const dx = ft.pos.x - a.pos.x, dz = ft.pos.z - a.pos.z, dh = Math.hypot(dx, dz);
    const yawT = yawOf(dx, dz), pitchT = Math.atan2(ft.pos.y + 1.2 - ey, dh);
    this._look(yawT, pitchT, dt, this.aimStiff * 0.6, 0.9);
    const w = a.active, def = w && w.def;
    if (!def || this.reactT > 0 || (w.reloadT || 0) > 0 || (w.drawT || 0) > 0 || (a.busy || 0) > 0) return true;
    if (def.kind !== 'rifle' && def.kind !== 'pistol' && def.kind !== 'sniper') return true;
    const rp = a.recoilPitch || 0, ry = a.recoilYaw || 0;
    if (Math.hypot(angDiff(this.yaw + ry, yawT), this.pitch + rp - pitchT) > 0.03) return true;
    this.semiT -= dt;
    if (this.semiT <= 0) {
      c.fire = true; this.stats.shots++;
      this.semiT = def.auto ? 0.12 : 0.3 + this.rand() * 0.15;
      if (--this.burstLeft <= 0) { this.burstLeft = 2 + ((this.rand() * 2) | 0); this.semiT = 0.55 + this.rand() * 0.4; }
    }
    return true;
  }

  _moveLook(dt, board) {
    const c = this.cmd;
    if (this.turnAwayT > 0) return;
    if (this._farAim(dt)) return;
    const lk = this.alertT > 0 ? this._lastKnown(board) : null;
    if (lk && lk.age < 2.5) {
      this._look(yawOf(lk.x - this.actor.pos.x, lk.z - this.actor.pos.z), 0, dt, WALK_STIFF * 1.4, 0.9);
      return;
    }
    if (this._moved && (this._mvx !== 0 || this._mvz !== 0)) this._look(yawOf(this._mvx, this._mvz), 0, dt, WALK_STIFF, 0.95);
  }

  // ── 交战 ──
  _actEngage(dt) {
    const a = this.actor, c = this.cmd, t = this.target;
    if (!t || !t.alive) { this.target = null; return; }
    const v = this.vis.get(t);
    const see = !!(v && v.v);
    // 目标坐标：看得见用真实坐标，否则用最后已知位置
    let tx, ty, tz;
    if (see) { tx = t.pos.x; ty = t.pos.y; tz = t.pos.z; }
    else { const s = getBoard(this.match).mem.get(t); if (!s) return; tx = s.x; ty = s.y; tz = s.z; }
    const w = a.active, def = w && w.def ? w.def : null;
    const cr = t.crouch || 0;
    const h = (this.aimHead ? 1.56 : 1.22) * (1 - 0.34 * cr);
    const ey = a.pos.y + (a.eyeHeight || 1.62);
    const dx = tx - a.pos.x, dy = ty + h - ey, dz = tz - a.pos.z;
    const dh = Math.hypot(dx, dz), d = Math.hypot(dh, dy);
    if (d < 0.05) return;
    const yaw0 = yawOf(dx, dz), pitch0 = Math.atan2(dy, dh);

    // 换目标 → 重置节奏
    if (t !== this._engT) {
      this._engT = t;
      this.aimHead = this.rand() < this.headPref;
      this.burstLeft = 0; this.pauseT = 0; this.semiT = 0; this.engPhase = 0; this.engT = 0; this.engCover = false;
    }
    // 反应时间：每个"新发现"只消费一次
    if (v && v.react > 0) { this.reactT = Math.max(this.reactT, v.react); v.react = 0; }

    // 抖动：每 0.15~0.35s 重新采一次偏移
    this.nT -= dt;
    if (this.nT <= 0) {
      this.nT = 0.15 + this.rand() * 0.2;
      const amp = this.aimNoise * (1 + Math.hypot(t.vel.x, t.vel.z) * 0.22) * clamp(d / 14, 0.7, 1.8);
      this.nY = (this.rand() * 2 - 1) * amp;
      this.nP = (this.rand() * 2 - 1) * amp * 0.6;
    }
    // 压枪：抵消（或部分抵消）后坐力
    const rp = typeof a.recoilPitch === 'number' ? a.recoilPitch : 0;
    const ry = typeof a.recoilYaw === 'number' ? a.recoilYaw : 0;
    this._look(yaw0 - ry * this.recoilComp + this.nY, pitch0 - rp * this.recoilComp + this.nP, dt, this.aimStiff, this.aimZeta);

    // 实际弹着方向与目标的夹角
    const err = Math.hypot(angDiff(this.yaw + ry, yaw0), this.pitch + rp - pitch0);
    const tol = clamp(Math.atan(0.34 / d), 0.006, 0.07) * (2.0 - this.skill * 0.9);
    const sp = Math.hypot(a.vel.x, a.vel.z);

    // 走位循环：急停（反打方向键刹车）→ 站定开火 → 小幅横移 → 急停……
    this.engT -= dt;
    let settled = false;
    if (this.engPhase === 0) {
      const vlat = a.vel.x * Math.cos(this.yaw) - a.vel.z * Math.sin(this.yaw);
      if (sp > 1.0) c.moveX = -clamp(vlat, -1, 1) * 0.9;   // 反向急停
      else if (this.engT < -0.6) {
        this.engPhase = 1;
        this.engT = d > 28 ? 0.55 + this.rand() * 0.5 : d > 12 ? 0.4 + this.rand() * 0.4 : 0.5 + this.rand() * 0.7;
        this.crouchNow = d < 16 && !!def && def.auto === true && this.rand() < 0.3 + 0.45 * this.skill;
      }
    } else if (this.engPhase === 1) {
      settled = true;
      if (this.crouchNow) c.crouch = true;
      if (this.engT <= 0) {
        this.engPhase = 2;
        this.engT = 0.2 + this.rand() * 0.3;
        const r = this.rand();
        this.strafeDir = d > 26 ? 0 : r < 0.4 ? 1 : r < 0.8 ? -1 : 0;
      }
    } else {
      if (d > 24 && this.hurtT > 0 && !this.engCover) {
        // 远距离对射吃亏：先找掩体
        const cv = this._findCover(tx, ty + 1.5, tz);
        if (cv) { this._cover.x = cv.x; this._cover.y = cv.y; this._cover.z = cv.z; this.engCover = true; this.path = null; this.forceReplan = true; }
      }
      if (this.engCover) this._goTo(this._cover.x, this._cover.y, this._cover.z, dt, 0.6);
      else if (this.strafeDir !== 0) c.moveX = this.strafeDir * 0.85;
      if (this.engT <= 0) { this.engPhase = 0; this.engT = 0; this.engCover = false; }
    }
    // 僵持破解：中距离互射谁也打不死谁时，不能一直站桩 —— 边打边向目标方向推进/换位。
    // 带包者与进攻方更积极（必须突破），防守方在炸弹未安放时保持架枪。
    if (t === this._engT && d > STALL_MIN && d < FAR_DIST) {
      this.stallT = (this.stallT || 0) + dt;
      if (this.stallT > STALL_TIME) {
        const mb = this.match && this.match.bomb ? this.match.bomb.state : 'none';
        const push = a.hasBomb || (a.team === 'T' && mb !== 'planted');
        if (push) {
          // 沿"朝向目标的方向"前进；用 nav 找一个目标附近的落脚点，避免撞墙
          const nav = this.nav;
          let q = null;
          if (nav && nav.randomNear) {
            const k = clamp(1 - STALL_MIN / d, 0.25, 0.7);
            const px = a.pos.x + (tx - a.pos.x) * k, pz = a.pos.z + (tz - a.pos.z) * k;
            q = nav.randomNear(px, a.pos.y, pz, 2.2, this.rand, this._tmp);
          }
          if (q) { this._cover.x = q.x; this._cover.y = q.y; this._cover.z = q.z; this.engCover = true; this.path = null; this.forceReplan = true; }
        } else if (d > 14 && this.rand() < 0.5) {
          // 防守方：换个横向位置继续架枪
          const nav = this.nav;
          if (nav && nav.randomNear) {
            const q = nav.randomNear(a.pos.x, a.pos.y, a.pos.z, 2.5, this.rand, this._tmp);
            if (q) { this._cover.x = q.x; this._cover.y = q.y; this._cover.z = q.z; this.engCover = true; this.path = null; this.forceReplan = true; }
          }
        }
        this.stallT = 0;
      }
    } else if (t !== this._engT) this.stallT = 0;
    // 被闪光致盲：远处盲射没有意义，原地小幅横移
    const fb = a.flashBlind;
    const blind = !!fb && (fb.time || 0) > 0.35 && (fb.amount || 0) > 0.4;
    if (blind && this.engPhase !== 2) { this.engPhase = 2; this.engT = 0.25; this.strafeDir = this.rand() < 0.5 ? -1 : 1; }
    if (see && this.reactT <= 0 && err < tol && (settled || d < 6) && !(blind && d > 7)) this._trigger(dt, w, def, d);
  }

  _burstLen(d) {
    const r = this.rand();
    if (d > 28) return r < 0.5 ? 2 : 3;
    if (d > 12) return 3 + Math.floor(r * 3);
    return 30;
  }
  _burstPause(d) {
    if (d > 28) return 0.26 + this.rand() * 0.16;
    if (d > 12) return 0.18 + this.rand() * 0.12;
    return 0;
  }

  /** 扣扳机节奏：远距离点射 / 中距离短点射 / 近距离扫射；非自动武器要松一下再按。 */
  _trigger(dt, w, def, d) {
    const c = this.cmd;
    if (!w || !def) return;
    if (def.kind === 'knife') {
      this.semiT -= dt;
      if (this.semiT <= 0) { c.fire = true; this.semiT = 0.55; }
      return;
    }
    if (def.kind === 'sniper') {
      if (d > 14) {
        if ((w.zoom || 0) < 0.85) { c.fire2 = true; return; }
        c.fire2 = true;
      }
    }
    if (def.auto) {
      if (this.burstLeft > 0) {
        c.fire = true;
        this.burstT += dt;
        const iv = 60 / (def.rpm || 600);
        while (this.burstT >= iv && this.burstLeft > 0) { this.burstT -= iv; this.burstLeft--; this.stats.shots++; }
        if (this.burstLeft <= 0) this.pauseT = this._burstPause(d);
      } else {
        this.pauseT -= dt;
        if (this.pauseT <= 0) { this.burstLeft = this._burstLen(d); this.burstT = 0; }
      }
    } else {
      this.semiT -= dt;
      if (this.semiT <= 0) {
        c.fire = true;
        this.stats.shots++;
        this.semiT = 60 / (def.rpm || 300) + 0.05 + this.rand() * 0.12;
        if (--this.burstLeft <= 0) { this.burstLeft = this._burstLen(d); this.semiT += this._burstPause(d) * 0.8; }
      }
    }
  }

  // ── 追击 / 搜索 ──
  _actChase(dt) {
    const board = getBoard(this.match);
    const lk = this._lastKnown(board);
    if (!lk) { this.state = 'search'; return; }
    const done = this._goTo(lk.x, lk.y, lk.z, dt, 1.4);
    this._moveLook(dt, board);
    if (done) { this.state = 'search'; this.searchLeft = 2 + Math.floor(this.rand() * 2); this.hasSearchPt = false; this.searchT = 0; }
  }

  _actSearch(dt) {
    const a = this.actor, nav = this.nav, board = getBoard(this.match);
    if (this.searchLeft <= 0) { this.state = 'move'; this.hasSearchPt = false; return; }
    if (this.searchT > 0) {
      // 停下来左右看
      this.searchT -= dt;
      this._look(this.yaw + Math.sin(this.t * 5) * 1.2, 0, dt, 14, 0.9);
      if (this.searchT <= 0) { this.searchLeft--; this.hasSearchPt = false; }
      return;
    }
    if (!this.hasSearchPt) {
      const c = this.lk.actor ? this.lk : null;
      const bx = c ? c.x : a.pos.x, bz = c ? c.z : a.pos.z;
      const q = nav && nav.randomNear ? nav.randomNear(bx, a.pos.y, bz, 9, this.rand, this._tmp) : null;
      if (!q) { this.searchLeft = 0; return; }
      this.post2.x = q.x; this.post2.y = q.y; this.post2.z = q.z;
      this.hasSearchPt = true;
    }
    if (this._goTo(this.post2.x, this.post2.y, this.post2.z, dt, 1.0)) {
      this.searchT = 0.45 + this.rand() * 0.4;
      this.path = null;
    }
    this._moveLook(dt, board);
  }

  // ── 安放 / 拆除 / 捡包 / 捡武器 ──
  /**
   * 附近有没有值得去捡的掉落武器？
   * 判定：同槽位里比手里那把贵（Match 的拾取条件是"槽位为空或更便宜"，这里反过来看掉落物），
   * 距离 ≤ 18m，且不是自己刚丢的。返回 {x,y,z,slot} 或 null。
   */
  _wantWeapon() {
    const a = this.actor, m = this.match;
    const list = m && m.droppedWeapons;
    if (!list || !list.length) return null;
    let best = null, bd = GRAB_DIST * GRAB_DIST;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (!d || !d.weapon || !d.weapon.def) continue;
      const slot = d.weapon.def.slot;
      if (slot !== 1 && slot !== 2) continue;
      if (d.by === a && !d.armed) continue;                 // 自己刚丢的：走开才能再捡
      if (!d.weapon.def.price) continue;
      const cur = a.weapons[slot];
      if (cur && !(cur.def.price < d.weapon.def.price)) continue;   // 手里那把不便宜于此
      const dx = d.x - a.pos.x, dz = d.z - a.pos.z;
      const dd = dx * dx + dz * dz;
      if (dd < bd) { bd = dd; best = d; }
    }
    if (!best) return null;
    this._grab = best;
    return best;
  }

  /** 走向目标掉落武器；走到 1.2m 内 Match 会自动拾取，到手或目标消失就退出。 */
  _actGrab(dt) {
    const a = this.actor, d = this._grab;
    const list = this.match && this.match.droppedWeapons;
    if (!d || !list || list.indexOf(d) < 0) { this._grab = null; this.state = 'move'; return; }
    const arrived = this._goTo(d.x, d.y || 0, d.z, dt, 0.9);
    // 捡到手后切到主武器（Match 的拾取不会自动切枪）
    const w1 = a.weapons[1];
    if (w1 && a.active !== w1 && w1.def.slot === 1) {
      const want = this._grab && this._grab.weapon === w1;
      if (want || arrived) { try { a.switchTo(1); } catch (e) { a.active = w1; } }
    }
    if (arrived) { this._grab = null; this.state = 'move'; }
    this._moveLook(dt, getBoard(this.match));
  }

  _actPlant(dt) {
    const a = this.actor, c = this.cmd;
    c.use = true;
    c.moveX = 0; c.moveZ = 0;
    this.plantT += dt;
    if (a.active && a.active.def && a.active.def.slot !== 5) c.switchSlot = 5;
    this._look(this.yaw, -0.55, dt, 20, 1);
    void dt;
  }

  _actDefuse(dt, bomb) {
    const a = this.actor, c = this.cmd;
    if (!bomb || !bomb.pos) { this.state = 'move'; return; }
    const d = Math.hypot(a.pos.x - bomb.pos.x, a.pos.z - bomb.pos.z);
    if (d < 1.15) {
      c.use = true;
      c.moveX = 0; c.moveZ = 0;
      this.defuseT += dt;
      this._look(yawOf(bomb.pos.x - a.pos.x, bomb.pos.z - a.pos.z), -0.5, dt, 20, 1);
    } else {
      this._goTo(bomb.pos.x, bomb.pos.y || 0, bomb.pos.z, dt, 0.9);
      this._moveLook(dt, getBoard(this.match));
    }
  }

  _actPickup(dt, bomb) {
    const a = this.actor;
    if (!bomb || !bomb.pos || bomb.state !== 'dropped') { this.state = 'move'; return; }
    const d = Math.hypot(a.pos.x - bomb.pos.x, a.pos.z - bomb.pos.z);
    if (d < 1.3) {
      this.cmd.use = true;
      this._look(yawOf(bomb.pos.x - a.pos.x, bomb.pos.z - a.pos.z), -0.5, dt, 20, 1);
    } else this._goTo(bomb.pos.x, bomb.pos.y || 0, bomb.pos.z, dt, 0.9);
  }

  // ── 守卫 / 跟随 ──
  _actGuard(dt, board, bomb) {
    const a = this.actor, c = this.cmd;
    this.idleMoveT -= dt;
    if (this.idleMoveT <= 0 && !this.moving) {
      // 换一次站位：既像人，也保证不会长时间原地挂机
      this.idleMoveT = 3.2 + this.rand() * 3.5;
      const ang = this.rand() * TAU, r = 2.2 + this.rand() * 2.2;
      const nx = this.post.x + Math.cos(ang) * r, nz = this.post.z + Math.sin(ang) * r;
      const q = this.nav && this.nav.nearest ? this.nav.nearest(nx, this.post.y, nz, 1.5) : -1;
      if (q >= 0) {
        this.post2.x = this.nav.px[q]; this.post2.y = this.nav.py[q]; this.post2.z = this.nav.pz[q];
        this.moving = true; this.path = null; this.forceReplan = true;
      }
    }
    if (this.moving) {
      if (this._goTo(this.post2.x, this.post2.y, this.post2.z, dt, 0.7)) { this.moving = false; this.path = null; }
      c.walk = true;
    }
    // 视线：盯入口，慢慢扫；听到 / 看到敌人就转过去
    if (this._farAim(dt)) return;
    let yawT = this.guardYaw + Math.sin(this.t * 0.6 + this.lookPhase) * 0.55;
    const lk = this._lastKnown(board);
    if (lk && lk.age < 3) yawT = yawOf(lk.x - a.pos.x, lk.z - a.pos.z);
    else if (bomb && bomb.pos && bomb.state === 'planted' && this.t - this.lastSeenT > 4) yawT = yawOf(bomb.pos.x - a.pos.x, bomb.pos.z - a.pos.z) + Math.sin(this.t * 0.5) * 0.9;
    this._look(yawT, 0, dt, 16, 0.95);
    // 防守：朝已知位置扔手雷
    if (this.useUtil && lk && lk.age < 2.5 && lk.d > 9 && lk.d < 26) this._tryThrow('he', lk.x, lk.y, lk.z, dt);
  }

  _actFollow(dt, board, bomb) {
    const a = this.actor;
    const car = (bomb && bomb.carrier && bomb.carrier.alive) ? bomb.carrier : this._carrier();
    if (!car || car === a) { this.state = 'move'; return; }
    const d = Math.hypot(car.pos.x - a.pos.x, car.pos.z - a.pos.z);
    if (d > 6.5) {
      // 落在后面：朝带包者身后 3m 追
      const bx = car.pos.x + Math.sin(car.yaw) * 3, bz = car.pos.z + Math.cos(car.yaw) * 3;
      this._goTo(bx, car.pos.y, bz, dt, 2.0);
      this._moveLook(dt, board);
    } else {
      // 贴身：架枪看前方 / 已知敌人
      let yawT = car.yaw;
      const lk = this._lastKnown(board);
      if (lk && lk.age < 3) yawT = yawOf(lk.x - a.pos.x, lk.z - a.pos.z);
      else yawT += Math.sin(this.t * 0.8 + this.lookPhase) * 0.7;
      this._look(yawT, 0, dt, 16, 0.95);
      if (d < 2.2) { const s = Math.sin(this.t * 1.3) > 0 ? 0.4 : -0.4; this._moveWorld(Math.cos(this.yaw) * s, -Math.sin(this.yaw) * s); }
    }
  }

  _carrier() {
    const list = this._actors();
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].alive && list[i].team === 'T' && list[i].hasBomb) return list[i];
    return null;
  }

  // ── 残血撤退 ──
  _actRetreat(dt, board) {
    const a = this.actor, c = this.cmd;
    if (this.retreatT <= 0) this.retreatT = 2.5 + this.rand() * 1.5;
    this.retreatT -= dt;
    if (!this.hasCover) {
      this.hasCover = true;
      // 威胁方向只来自记忆；没有记忆就按当前朝向的前方当作威胁来躲
      const lk = this._lastKnown(board);
      const tx = lk ? lk.x : a.pos.x - Math.sin(this.yaw) * 10;
      const ty = lk ? lk.y : a.pos.y;
      const tz = lk ? lk.z : a.pos.z - Math.cos(this.yaw) * 10;
      const cv = this._findCover(tx, ty + 1.5, tz);
      if (cv) { this._cover.x = cv.x; this._cover.y = cv.y; this._cover.z = cv.z; }
      else {
        // 没掩体：背向威胁跑
        const dx = a.pos.x - tx, dz = a.pos.z - tz, d = Math.hypot(dx, dz) || 1;
        const q = this.nav && this.nav.nearest ? this.nav.nearest(a.pos.x + (dx / d) * 7, a.pos.y, a.pos.z + (dz / d) * 7, 2.5) : -1;
        if (q >= 0) { this._cover.x = this.nav.px[q]; this._cover.y = this.nav.py[q]; this._cover.z = this.nav.pz[q]; }
        else { this._cover.x = a.pos.x; this._cover.y = a.pos.y; this._cover.z = a.pos.z; }
      }
      // 残血封烟
      if (this.useUtil) { const lk2 = this._lastKnown(board); if (lk2) this._tryThrow('smoke', lk2.x, lk2.y, lk2.z, dt); }
    }
    this._goTo(this._cover.x, this._cover.y, this._cover.z, dt, 0.8);
    this._moveLook(dt, board);
    c.reload = true;
    if (this.retreatT <= 0) { this.hasCover = false; this.state = 'move'; this.retreatT = 0; }
  }

  /** 在自身周围找一个对威胁点没有视线的可达点（8 方向 × 2 半径 + nav.cover）。 */
  _findCover(tx, ty, tz) {
    const a = this.actor, nav = this.nav, col = this.col;
    if (!nav || !col || !nav.nearest) return null;
    const tv = this._v2;
    tv.x = tx; tv.y = ty; tv.z = tz;
    const pv = this._v1;
    let best = -1, bd = Infinity;
    const rot = this.rand() * TAU;
    for (let i = 0; i < 8 && bd > 1.5; i++) {
      const ang = rot + i * (TAU / 8);
      for (let r = 2.5; r <= 6.1; r += 3.5) {
        const k = nav.nearest(a.pos.x + Math.cos(ang) * r, a.pos.y, a.pos.z + Math.sin(ang) * r, 1.5);
        if (k < 0) continue;
        const py = nav.py[k];
        if (Math.abs(py - a.pos.y) > 1.2) continue;
        pv.x = nav.px[k]; pv.y = py + 1.4; pv.z = nav.pz[k];
        if (col.lineOfSight(pv, tv)) continue;
        const d = Math.hypot(pv.x - a.pos.x, pv.z - a.pos.z);
        if (d < bd) { bd = d; best = k; }
      }
    }
    const cov = nav.cover;
    if (cov && cov.length <= 400) {
      for (let i = 0; i < cov.length; i++) {
        const q = cov[i];
        const d = Math.hypot(q.x - a.pos.x, q.z - a.pos.z);
        if (d >= bd || d > 10 || Math.abs(q.y - a.pos.y) > 1.2) continue;
        pv.x = q.x; pv.y = q.y + 1.4; pv.z = q.z;
        if (col.lineOfSight(pv, tv)) continue;
        bd = d; best = q.node;
      }
    }
    if (best < 0) return null;
    return nav.nodePos(best, this._tmp);
  }

  // ───────────────────────────── 道具 ─────────────────────────────
  _hasGrenade(id) {
    const g = this.actor.weapons && this.actor.weapons[4];
    if (!g || !g.length) return false;
    for (let i = 0; i < g.length; i++) if (g[i] && g[i].def && g[i].def.id === id) return true;
    return false;
  }

  /** 估算投掷仰角（抛体），v 为猜测的出手速度。 */
  _throwPitch(d, h) {
    const v = 17, g = 20;
    const v2 = v * v;
    const disc = v2 * v2 - g * (g * d * d + 2 * h * v2);
    if (disc < 0) return 0.7;
    return clamp(Math.atan((v2 - Math.sqrt(disc)) / (g * d)), -0.25, 0.85);
  }

  _tryThrow(kind, x, y, z, dt) {
    const a = this.actor, c = this.cmd;
    if (this.throwCd > 0 || (a.busy || 0) > 0 || this.state === 'engage') return false;
    if (!this._hasGrenade(kind)) return false;
    const dx = x - a.pos.x, dz = z - a.pos.z, d = Math.hypot(dx, dz);
    if (d < 4) return false;
    const yawT = yawOf(dx, dz);
    if (Math.abs(angDiff(this.yaw, yawT)) > 0.25) { this._look(yawT, 0, dt, 60, 1); return false; }
    this._look(yawT, this._throwPitch(d, (y || 0) - (a.pos.y + 1.5)), dt, 90, 1);
    c.throwKind = kind;
    this.throwCd = 1.4;
    this.stats.throws++;
    if (kind === 'flash') { this.turnAwayT = 1.1; this.turnAwayYaw = yawT + Math.PI; }
    return true;
  }

  /** 进攻开路：接近入口时闪光 / 烟雾。 */
  _utility(dt, board, wp, bomb) {
    if (!this.useUtil || this.utilDone >= 2 || this.actor.team !== 'T' || !this.lvl || !this.lvl.named) return;
    const a = this.actor;
    const d = Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z);
    if (d > 15 || d < 5) return;
    const names = ROUTES[this._kind] || ROUTES.long;
    if (!names || wp !== this.lvl.named[names[names.length - 1]]) return;
    const kind = this.utilDone === 0 ? 'flash' : 'smoke';
    if (this._tryThrow(kind, wp.x, wp.y || 0, wp.z, dt)) this.utilDone++;
    void bomb;
  }

  // ───────────────────────────── 武器 / 换弹 ─────────────────────────────
  _weapon(dt, st) {
    const a = this.actor, c = this.cmd, w = a.active;
    if (!w || !w.def) return;
    const def = w.def;
    // 持枪选择：主武器 → 副武器 → 刀
    this.wpnT -= dt;
    if (st !== 'plant' && st !== 'defuse' && this.wpnT <= 0 && !c.throwKind) {
      this.wpnT = 0.5;
      const ws = a.weapons || {};
      const want = ws[1] ? 1 : ws[2] ? 2 : 3;
      if (def.slot !== want && def.slot !== 4 && (w.reloadT || 0) <= 0) c.switchSlot = want;
    }
    if (st === 'plant' || st === 'defuse') return;
    if ((w.reloadT || 0) > 0 || c.fire || (w.drawT || 0) > 0) return;
    const magSize = def.magSize || 0;
    if (magSize <= 0) return;
    if (w.mag <= 0) {
      if ((w.reserve || 0) > 0) c.reload = true;
      else if (a.weapons && a.weapons[2] && def.slot === 1) c.switchSlot = 2;
    } else if (!this.target && (w.reserve || 0) > 0 && w.mag < magSize * 0.4) {
      c.reload = true;
    }
  }

  // ───────────────────────────── 经济 ─────────────────────────────
  _buy(dt) {
    if (this.buyT > 0) { this.buyT -= dt; return; }
    const m = this.match, a = this.actor;
    if (!m || typeof m.canBuy !== 'function' || !m.canBuy(a)) return;
    const money = a.money || 0;
    const ws = a.weapons || {};
    const primary = a.team === 'T' ? 'ak' : 'm4';
    const hasPrimary = !!ws[1];
    const armored = (a.armor || 0) >= 50;
    const g = ws[4] || [];
    const hasG = (id) => { for (let i = 0; i < g.length; i++) if (g[i] && g[i].def && g[i].def.id === id) return true; return false; };
    // 每帧只买一件，买完再按剩余的钱重新评估（高手更愿意带齐道具）
    let id = null;
    if (money >= 3900) {
      if (!hasPrimary) id = primary;
      else if (!armored) id = 'kevlar';
      else if (money >= 300 && this.skill >= 0.5 && !hasG('smoke')) id = 'smoke';
      else if (money >= 300 && !hasG('he')) id = 'he';
      else if (money >= 200 && !hasG('flash')) id = 'flash';
    } else if (money >= 2900 && !hasPrimary && this.skill >= 0.6) id = primary;       // 半起
    else if (money >= 1500 && !armored) id = 'kevlar';
    else if (money >= 2500 && !hasG('flash')) id = 'flash';
    else if (money >= 900 && money < 1500 && !hasPrimary && this.rand() < 0.12 &&
             !(ws[2] && ws[2].def && ws[2].def.id === 'deagle')) id = 'deagle';        // eco 起沙鹰
    if (!id) return;
    // 模拟人手一件一件买；购买结果由 Match 决定（没有 match.buy 的宿主读 cmd.buy）
    if (typeof m.buy === 'function') this.buyT = m.buy(a, id) ? 0.25 : 0.6;
    else { this.cmd.buy = id; this.buyT = 0.25; }
  }

  // ───────────────────────────── 移动 / 寻路 ─────────────────────────────
  /**
   * 朝世界坐标移动。返回是否已到达。
   * 寻路频率限制：两次 nav.path 至少间隔 REPLAN_MIN（forceReplan 可突破）。
   */
  _goTo(x, y, z, dt, reach = 0.6) {
    const a = this.actor, c = this.cmd, nav = this.nav, g = this.goal;
    const d = Math.hypot(x - a.pos.x, z - a.pos.z);
    if (d < reach && Math.abs((y || 0) - a.pos.y) < 1.6) { this.path = null; return true; }
    const need = !this.path || this.forceReplan || Math.hypot(x - g.x, z - g.z) > 1.5;
    if (need && (this.forceReplan || !this.path || this.t - this.planT >= REPLAN_MIN)) {
      this.planT = this.t; this.forceReplan = false; this.stats.replans++;
      g.x = x; g.y = y || 0; g.z = z;
      let p = null;
      if (nav && typeof nav.path === 'function') {
        try { p = nav.path(a.pos, g, this._pathOpts); } catch (e) { p = null; }
      }
      if (p && p.length >= 2) { this.path = p; this.pi = 1; this.failN = 0; }
      else {
        this.stats.pathFail++;
        this.path = null;
        this.failN++;
        if (this.failN >= 3) { this.failN = 0; this.stats.skips++; return true; }   // 目标不可达：放弃，交给上层换目标
      }
    }
    let tx = g.x, tz = g.z, jump = false;
    const path = this.path;
    if (path) {
      while (this.pi < path.length) {
        const q = path[this.pi];
        if (Math.hypot(q.x - a.pos.x, q.z - a.pos.z) < (q.jump ? 0.42 : 0.55)) this.pi++; else break;
      }
      if (this.pi >= path.length) { this.path = null; return d < reach + 0.6; }
      const q = path[this.pi];
      tx = q.x; tz = q.z; jump = !!q.jump;
    }
    let dx = tx - a.pos.x, dz = tz - a.pos.z;
    const dl = Math.hypot(dx, dz);
    if (dl > 1e-4) { dx /= dl; dz /= dl; }
    // 跳点：接近时起跳（要带一点助跑速度）
    if (jump && dl < 1.4 && a.grounded) c.jump = true;
    this._moveWorld(dx, dz);
    return false;
  }

  /** 记录世界空间移动意图；帧末再按最终 yaw 换算成局部 moveX/moveZ（这样边走边转头看敌人不会跑偏）。 */
  _moveWorld(dx, dz) {
    if (this.unstickT > 0) {
      // 卡住脱困：横向挪一步
      const px = -dz * this.unstickDir, pz = dx * this.unstickDir;
      dx = px; dz = pz;
      if (this.jumpOnce) { this.cmd.jump = true; this.jumpOnce = false; }
    }
    this._mvx = dx; this._mvz = dz; this._moved = true;
  }

  _flushMove() {
    if (!this._moved) return;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), c = this.cmd;
    c.moveX = this._mvx * cy - this._mvz * sy;
    c.moveZ = -this._mvx * sy - this._mvz * cy;
    this._moved = false;
  }

  /** 视角平滑追踪：带最大角速度的阻尼弹簧（zeta<1 会有过冲）。 */
  _look(yawT, pitchT, dt, stiff, zeta) {
    const damp = 2 * Math.sqrt(stiff) * zeta;
    let vy = this.yawVel + (angDiff(this.yaw, yawT) * stiff - this.yawVel * damp) * dt;
    vy = clamp(vy, -this.maxTurn, this.maxTurn);
    this.yaw += vy * dt; this.yawVel = vy;
    let vp = this.pitchVel + ((pitchT - this.pitch) * stiff - this.pitchVel * damp) * dt;
    const mp = this.maxTurn * 0.7;
    vp = clamp(vp, -mp, mp);
    this.pitch = clamp(this.pitch + vp * dt, -1.5, 1.5); this.pitchVel = vp;
  }

  /** 卡住检测：1 秒内位移 < 0.3m 视为卡住 → 跳一下 + 横挪 + 换路径，连续卡住就换目标点。 */
  _stuck(dt) {
    const a = this.actor, c = this.cmd;
    if (this.unstickT > 0) { this.unstickT -= dt; return; }
    const moving = (c.moveX !== 0 || c.moveZ !== 0) && this.state !== 'plant' && this.state !== 'defuse' && this.state !== 'engage';
    if (!moving) { this.stuckT = 0; this.stuckX = a.pos.x; this.stuckZ = a.pos.z; return; }
    this.stuckT += dt;
    if (this.stuckT < 1) return;
    const moved = Math.hypot(a.pos.x - this.stuckX, a.pos.z - this.stuckZ);
    this.stuckT = 0; this.stuckX = a.pos.x; this.stuckZ = a.pos.z;
    if (moved >= 0.3) { this.stuckN = 0; return; }
    this.stats.stuck++;
    this.stuckN++;
    this.forceReplan = true;
    this.path = null;
    this.unstickT = 0.4;
    this.unstickDir = this.rand() < 0.5 ? -1 : 1;
    this.jumpOnce = true;
    if (this.stuckN >= 2) {
      this.stuckN = 0;
      this.stats.skips++;
      if (this.route && this.ri < this.route.length - 1) this.ri++;
      const nav = this.nav;
      if (nav && nav.randomNear) {
        const q = nav.randomNear(this.goal.x, this.goal.y, this.goal.z, 3.5, this.rand, this._tmp);
        if (q) { this.goal.x = q.x; this.goal.y = q.y; this.goal.z = q.z; }
      }
    }
  }
}

export const BOT_PLANT_HOLD = PLANT_HOLD;
export const BOT_DEFUSE_HOLD = DEFUSE_HOLD;
export default Bot;
