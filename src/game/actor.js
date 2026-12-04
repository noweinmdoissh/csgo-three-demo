// Actor：玩家与 Bot 共用的"身体"——移动物理、武器状态机、命中判定、伤害与死亡。
// 只做逻辑，不创建任何渲染对象（视觉由 anim 层根据这里的状态去驱动）。
//
// 约定见 docs/CONTRACTS.md 第 3 节。
import { WEAPONS, damageAt } from './weapons.js';
import { clamp, damp, lerp, randGauss, angDiff } from '../core/util.js';

export const MOVE = {
  radius: 0.36,
  standH: 1.75, standEye: 1.62,
  crouchH: 1.15, crouchEye: 1.02,
  maxSpeed: 5.2,
  walkMul: 0.52, crouchMul: 0.34,
  accelGround: 11.5, accelAir: 1.6, friction: 9.5,
  gravity: 20, jumpV: 6.2, stepHeight: 0.45,
  crouchRate: 9,        // 下蹲过渡速度（1/s）
  landDip: 0.11,        // 落地时眼睛下沉的最大幅度（米）
};
export const TEAM = { T: 'T', CT: 'CT' };

/** 武器实例：弹药 + 状态机计时。 */
export class WeaponInst {
  constructor(def) {
    this.def = def;
    this.mag = def.magSize || 0;
    this.reserve = def.reserve || 0;
    this.cooldown = 0;
    this.reloadT = 0;      // 剩余换弹时间（0 = 不在换弹）
    this.reloadDur = 0;
    this.drawT = 0;        // 切枪动画剩余时间
    this.zoom = 0;         // 0..1 开镜程度
    this.spread = def.spread ? def.spread.base : 0;
    this.recoilIdx = 0;
    this.boltT = 0;        // 栓动循环剩余时间（AWP 拉栓）
    this.triggerHeld = false;
  }
  get reloading() { return this.reloadT > 0; }
  refill() {
    this.mag = this.def.magSize || 0;
    this.reserve = this.def.reserve || 0;
    this.reloadT = 0; this.cooldown = 0; this.zoom = 0; this.recoilIdx = 0; this.boltT = 0;
  }
}

let _nextId = 1;

export class Actor {
  /**
   * @param {{id?:string, name:string, team:'T'|'CT', isPlayer?:boolean, bus:object, col:object}} o
   */
  constructor(o) {
    this.id = o.id ?? String(_nextId++);
    this.name = o.name;
    this.team = o.team;
    this.isPlayer = !!o.isPlayer;
    this.bus = o.bus;
    this.col = o.col;

    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0; this.pitch = 0;
    this.hp = 100; this.armor = 0; this.helmet = false; this.alive = true;
    this.crouch = 0;            // 0..1
    this.grounded = true;
    this.money = 800;
    this.kills = 0; this.deaths = 0; this.assists = 0;
    this.damageDealt = {};      // attackerId → 本回合造成的伤害（助攻判定）
    this.damageTotal = 0;       // 整局累计造成的伤害（计分板 MVP 判定用）

    this.weapons = { 1: null, 2: null, 3: new WeaponInst(WEAPONS.knife), 4: [], 5: null };
    this.active = this.weapons[3];
    this.hasBomb = false;
    this.busy = 0;              // 通用动作剩余时间（投掷/拆除等）
    this.busyKind = null;       // 'throw' | 'defuse' | 'plant' | null

    // 后坐力（视角偏移，随时间回正）
    this.recoilPitch = 0; this.recoilYaw = 0;
    this._rpTarget = 0; this._ryTarget = 0;
    this.viewKickP = 0; this.viewKickY = 0;   // 视觉上的瞬时踢动（给相机/手臂动画用），不影响弹道

    // 动画相关的派生状态（anim 层读取）
    this.moveBlend = 0;         // 0..1 行走混合
    this.speed2D = 0;           // 当前水平速度
    this.stepPhase = 0;         // 脚步相位（弧度），每 2π 一步
    this.landT = 0;             // 落地冲击剩余时间
    this.landStrength = 0;
    this.jumpT = 0;
    this.firingT = 0;           // 距离上一枪的时间
    this.shotsFired = 0;        // 本回合已开火数（弹壳计数）
    this.lastShotDir = { x: 0, y: 0, z: -1 };
    this.flashBlind = null;     // {amount, time}：由 grenades.js 写入
    this.surface = 'sand';      // 脚下材质
    this.walkMode = false;
    this.spawnProtect = 0;

    this._cmd = this._blankCmd();
    this._eye = { x: 0, y: 0, z: 0 };
    this._aim = { x: 0, y: 0, z: -1 };
    this._punch = { x: 0, y: 0, z: -1 };
    this._lastDamager = null;
    this._jumpHeld = false;
    this._firePrev = false;
    this._fire2Prev = false;
    this._hit = { t: 0, point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 0 }, box: null, surface: 'sand' };
  }

  _blankCmd() {
    return { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, crouch: false, walk: false, fire: false, fire2: false,
      reload: false, use: false, switchSlot: 0, drop: false, throwKind: null, buy: null };
  }

  // ───────────────────────────── 查询 ─────────────────────────────
  /** 当前身高（碰撞用）。 */
  get height() { return lerp(MOVE.standH, MOVE.crouchH, this.crouch); }
  /** 眼睛离脚底的高度。 */
  get eyeHeight() {
    const base = lerp(MOVE.standEye, MOVE.crouchEye, this.crouch);
    // 落地缓冲：按冲击强度下沉再回弹
    const dip = this.landT > 0 ? Math.sin(clamp(this.landT / 0.28, 0, 1) * Math.PI) * MOVE.landDip * this.landStrength : 0;
    return base - dip;
  }
  eyePos(out = this._eye) {
    out.x = this.pos.x; out.y = this.pos.y + this.eyeHeight; out.z = this.pos.z;
    return out;
  }
  /** 含后坐力偏移的瞄准方向（单位向量）。 */
  aimDir(out = this._aim) {
    const p = clamp(this.pitch + this.recoilPitch, -1.55, 1.55);
    const y = this.yaw + this.recoilYaw;
    const cp = Math.cos(p);
    out.x = -Math.sin(y) * cp; out.y = Math.sin(p); out.z = -Math.cos(y) * cp;
    return out;
  }
  /** 眼睛到对方胸口的视线。 */
  canSee(other) {
    if (!other || !other.alive || other === this) return false;
    const a = this.eyePos(this._eye);
    const tx = other.pos.x, ty = other.pos.y + other.eyeHeight * 0.78, tz = other.pos.z;
    return this.col.lineOfSight(a, { x: tx, y: ty, z: tz });
  }
  get weaponDef() { return this.active.def; }
  get moveSpeedMul() {
    const d = this.active.def;
    let m = d.moveSpeed ?? 1;
    if (this.active.zoom > 0.5 && d.scopedSpeed) m *= d.scopedSpeed;
    return m;
  }

  // ───────────────────────────── 装备 ─────────────────────────────
  /** 给一把武器/投掷物/炸弹。 */
  give(itemId) {
    const def = WEAPONS[itemId];
    if (!def) return false;
    if (def.kind === 'grenade') {
      const list = this.weapons[4];
      if (list.length >= 4) return false;
      const w = new WeaponInst(def);
      list.push(w);
      if (this.active.def.slot !== 1 && this.active.def.slot !== 2) this.switchTo(4, w);
      return true;
    }
    const w = new WeaponInst(def);
    this.weapons[def.slot] = w;
    if (def.kind === 'c4') this.hasBomb = true;
    // 当前槽位被替换、或手里是刀/投掷物 → 切到新武器
    if (this.active.def.slot === def.slot || this.active.def.slot === 3 || this.active.def.slot === 4) {
      this.active = w;
      w.drawT = def.drawTime;
      this.bus.emit('weaponSwitch', { actor: this, from: this.active.def.id, to: def.id });
    }
    return true;
  }
  /** 购买装备（护甲）。 */
  giveArmor() { this.armor = 100; this.helmet = true; }

  /** 切到某个槽位（4 号槽需指定具体投掷物）。 */
  switchTo(slot, grenade = null) {
    let w = null;
    if (slot === 4) {
      if (grenade) w = grenade;
      else if (this.weapons[4].length) w = this.weapons[4][0];
      else if (this.active.def.slot === 4) {
        // 投掷物打完了 → 回到主武器
        return this.switchTo(this.weapons[1] ? 1 : this.weapons[2] ? 2 : 3);
      }
    } else w = this.weapons[slot];
    if (!w || w === this.active) return false;
    // 取消进行中的换弹
    if (this.active.reloadT > 0) { this.active.reloadT = 0; }
    this.active.zoom = 0;
    const from = this.active.def.id;
    this.active = w;
    w.drawT = w.def.drawTime;
    this.bus.emit('weaponSwitch', { actor: this, from, to: w.def.id });
    return true;
  }
  /** 循环切换投掷物。 */
  cycleGrenade() {
    const list = this.weapons[4];
    if (!list.length) return false;
    if (this.active.def.slot !== 4) return this.switchTo(4, list[0]);
    const i = list.indexOf(this.active);
    const n = list[(i + 1) % list.length];
    if (n === this.active) return false;
    return this.switchTo(4, n);
  }
  /** 丢弃当前武器（主/副武器），掉在原地。返回掉落的 WeaponInst。 */
  dropActive() {
    const d = this.active.def;
    if (d.slot !== 1 && d.slot !== 2) return null;
    const w = this.active;
    this.weapons[d.slot] = null;
    this.switchTo(this.weapons[1] ? 1 : this.weapons[2] ? 2 : 3);
    return w;
  }

  // ───────────────────────────── 回合 ─────────────────────────────
  resetForRound(spawn) {
    this.pos.x = spawn.x; this.pos.y = spawn.y ?? 0; this.pos.z = spawn.z;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.yaw = spawn.yaw ?? 0; this.pitch = 0;
    this.hp = 100; this.alive = true;
    this.crouch = 0; this.grounded = true;
    this.busy = 0; this.busyKind = null;
    this.recoilPitch = this.recoilYaw = 0; this._rpTarget = this._ryTarget = 0;
    this.viewKickP = this.viewKickY = 0;
    this.landT = 0; this.jumpT = 0; this.firingT = 10; this.shotsFired = 0;
    this.flashBlind = null;
    this.damageDealt = {};
    this._lastDamager = null;
    this.spawnProtect = 0;
    for (const s of [1, 2]) if (this.weapons[s]) this.weapons[s].refill();
    for (const g of this.weapons[4]) g.refill();
    // 死亡时掉落的 C4 由 Match 处理，这里按 hasBomb 恢复
    if (this.weapons[5]) { this.weapons[5].refill(); }
    // 默认持主武器，没有就副武器
    this.active = this.weapons[1] || this.weapons[2] || this.weapons[3];
    this.active.drawT = 0;
    this.active.zoom = 0;
  }

  // ───────────────────────────── 每帧推进 ─────────────────────────────
  /**
   * @param {number} dt
   * @param {object} [cmd] 见契约；缺省字段视为 0/false
   */
  step(dt, cmd) {
    if (!this.alive) return;
    const c = cmd || this._cmd;
    this._updateTimers(dt);
    this._updateView(dt, c);
    this._updateMovement(dt, c);
    this._updateWeapon(dt, c);
  }

  _updateTimers(dt) {
    if (this.landT > 0) this.landT = Math.max(0, this.landT - dt);
    if (this.jumpT > 0) this.jumpT = Math.max(0, this.jumpT - dt);
    this.firingT += dt;
    if (this.spawnProtect > 0) this.spawnProtect -= dt;
    if (this.busy > 0) { this.busy = Math.max(0, this.busy - dt); if (this.busy === 0) this.busyKind = null; }
    // 视角踢动快速回正
    this.viewKickP = damp(this.viewKickP, 0, 16, dt);
    this.viewKickY = damp(this.viewKickY, 0, 16, dt);
    // flashBlind 由 grenades.js 独占维护（它按剩余时间衰减 amount 并到期置 null）
  }

  _updateView(dt, c) {
    // 视角：cmd 给出的是"意图"，后坐力叠加在其上
    if (typeof c.yaw === 'number') this.yaw = c.yaw;
    if (typeof c.pitch === 'number') this.pitch = clamp(c.pitch, -1.55, 1.55);
    // 后坐力：目标值 → 当前值（弹簧式逼近），停火后目标值回正
    const w = this.active;
    const rec = w.def.recoil;
    this.recoilPitch = damp(this.recoilPitch, this._rpTarget, 22, dt);
    this.recoilYaw = damp(this.recoilYaw, this._ryTarget, 22, dt);
    // 目标值本身随时间回落到 0（压枪感：玩家需要自己往下拉）
    const fall = this.firingT > 0.14 ? rec.recover : rec.recover * 0.2;
    this._rpTarget = damp(this._rpTarget, 0, fall * 5, dt);
    this._ryTarget = damp(this._ryTarget, 0, fall * 5, dt);
    // 连发计数回退
    if (this.firingT > 0.3) w.recoilIdx = Math.max(0, w.recoilIdx - dt * 14);
  }

  _updateMovement(dt, c) {
    const col = this.col;
    // 下蹲（贴地才允许；站起来时头顶要有空间）
    const wantCrouch = !!c.crouch;
    if (wantCrouch) this.crouch = Math.min(1, this.crouch + MOVE.crouchRate * dt);
    else if (this.crouch > 0) {
      // 检查头顶
      if (col.groundHeight(this.pos.x, this.pos.z, MOVE.radius * 0.9, this.pos.y + MOVE.crouchH + 0.02) === null ||
          this._headroom()) this.crouch = Math.max(0, this.crouch - MOVE.crouchRate * dt);
    }
    this.walkMode = !!c.walk;

    // 意图方向（局部 → 世界）
    let mx = c.moveX || 0, mz = c.moveZ || 0;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const wx = mx * cy - mz * sy;
    const wz = -mx * sy - mz * cy;

    let maxSp = MOVE.maxSpeed * this.moveSpeedMul;
    if (this.crouch > 0.5) maxSp *= MOVE.crouchMul;
    else if (this.walkMode) maxSp *= MOVE.walkMul;
    const wantX = wx * maxSp, wantZ = wz * maxSp;

    if (this.grounded) {
      // 地面：摩擦 + 加速（Quake 式加速模型：wishspeed 上限 + 加速度）
      const sp = Math.hypot(this.vel.x, this.vel.z);
      if (sp > 0.001) {
        const drop = Math.max(sp, 1.2) * MOVE.friction * dt;
        const k = Math.max(0, sp - drop) / sp;
        this.vel.x *= k; this.vel.z *= k;
      }
      if (ml > 0.01) {
        const l = Math.hypot(wx, wz) || 1;
        const ux = wx / l, uz = wz / l;
        const cur = this.vel.x * ux + this.vel.z * uz;
        const add = clamp(maxSp - cur, 0, MOVE.accelGround * maxSp * dt);
        this.vel.x += ux * add; this.vel.z += uz * add;
      }
      // 起跳
      if (c.jump && !this._jumpHeld) {
        this.vel.y = MOVE.jumpV;
        this.grounded = false;
        this.jumpT = 0.3;
        this.bus.emit('jump', { actor: this });
      }
    } else {
      // 空中：很弱的控制
      const cur = this.vel.x * wx + this.vel.z * wz;
      const add = Math.max(0, Math.min(MOVE.accelAir * dt * 5.2 / 5.2, Math.hypot(wantX, wantZ) * 0.4 - cur));
      if (ml > 0.01) {
        const l = Math.hypot(wx, wz) || 1;
        this.vel.x += (wx / l) * add; this.vel.z += (wz / l) * add;
      }
      this.vel.y -= MOVE.gravity * dt;
    }
    this._jumpHeld = !!c.jump;

    // 移动 + 碰撞
    const vy = this.vel.y;
    const wasGrounded = this.grounded;
    const res = col.move(this.pos, { x: this.vel.x * dt, y: this.vel.y * dt, z: this.vel.z * dt }, MOVE.radius, this.height, MOVE.stepHeight);
    if (res.ceiling && this.vel.y > 0) this.vel.y = 0;
    if (res.grounded) {
      if (!wasGrounded) {
        // 落地冲击
        const impact = clamp(-vy / 9, 0, 1);
        if (impact > 0.18) {
          this.landT = 0.28; this.landStrength = impact;
          this.bus.emit('land', { actor: this, strength: impact });
        }
      }
      this.vel.y = 0;
      this.grounded = true;
      this.surface = res.groundBox ? res.groundBox.surface : 'sand';
    } else {
      if (wasGrounded && this.vel.y <= 0) this.vel.y = 0; // 走下台阶
      this.grounded = false;
    }
    // 撞墙：去掉法向速度分量
    if (res.hitWall) {
      const dx = this.pos.x, dz = this.pos.z;
      const nx = dx - (this._lastX ?? dx), nz = dz - (this._lastZ ?? dz);
      const moved = Math.hypot(nx, nz), wanted = Math.hypot(this.vel.x, this.vel.z) * dt;
      if (moved < wanted * 0.5 && wanted > 1e-4) { this.vel.x *= 0.5; this.vel.z *= 0.5; }
    }
    this._lastX = this.pos.x; this._lastZ = this.pos.z;
    // 掉出地图
    if (this.pos.y < -20) { this.pos.y = 2; this.vel.y = 0; }

    // 派生状态
    this.speed2D = Math.hypot(this.vel.x, this.vel.z);
    const runBlend = clamp((this.speed2D - 0.6) / (MOVE.maxSpeed * 0.8 - 0.6), 0, 1);
    this.moveBlend = damp(this.moveBlend, runBlend, 10, dt);
    // 脚步相位：按"每步距离"推进（跑 0.82m/步，走 0.62m/步，蹲 0.5m/步）
    if (this.grounded && this.speed2D > 0.4) {
      const stride = this.crouch > 0.5 ? 0.5 : this.speed2D > 3.2 ? 0.82 : 0.62;
      const prev = this.stepPhase;
      this.stepPhase += (this.speed2D * dt / stride) * Math.PI;
      if (Math.floor(this.stepPhase / Math.PI) !== Math.floor(prev / Math.PI)) {
        // 静步不发出声音
        if (!(this.walkMode || this.crouch > 0.5)) {
          this.bus.emit('footstep', { actor: this, surface: this.surface, run: this.speed2D > 3.2 });
        }
      }
    }
  }

  _headroom() {
    // 站立高度内是否有遮挡
    const col = this.col;
    const x = this.pos.x, z = this.pos.z, y0 = this.pos.y + MOVE.crouchH, y1 = this.pos.y + MOVE.standH;
    const out = [];
    col.query(x - MOVE.radius, z - MOVE.radius, x + MOVE.radius, z + MOVE.radius, out);
    for (const i of out) {
      const b = col.boxes[i];
      if (b.max[1] <= y0 + 1e-3 || b.min[1] >= y1 - 1e-3) continue;
      const cx = clamp(x, b.min[0], b.max[0]), cz = clamp(z, b.min[2], b.max[2]);
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz < MOVE.radius * MOVE.radius) return false;
    }
    return true;
  }

  // ───────────────────────────── 武器 ─────────────────────────────
  _updateWeapon(dt, c) {
    const w = this.active, def = w.def;
    w.cooldown -= dt;
    if (w.cooldown < -0.25) w.cooldown = -0.25; // 允许留一点余量（见 _fire），但不许无限累积
    if (w.boltT > 0) w.boltT = Math.max(0, w.boltT - dt);
    if (w.drawT > 0) w.drawT = Math.max(0, w.drawT - dt);

    // 切枪
    if (c.switchSlot > 0 && c.switchSlot !== def.slot) {
      if (this.switchTo(c.switchSlot)) return;
    }
    // 丢弃
    if (c.drop && (def.slot === 1 || def.slot === 2)) {
      const dropped = this.dropActive();
      if (dropped) this.bus.emit('drop', { actor: this, weapon: dropped });
      return;
    }
    // 显式指定投掷物（Bot / 快捷键）
    if (c.throwKind && this.busy <= 0) {
      const g = this.weapons[4].find((x) => x.def.id === c.throwKind);
      if (g) { if (g !== this.active) this.switchTo(4, g); this._throw(g); return; }
    }

    // 散布恢复
    const sp = def.spread;
    if (sp) {
      const target = this._spreadBase();
      w.spread = w.spread > target ? Math.max(target, w.spread - sp.recover * dt * (0.5 + w.spread * 20)) : target;
    }

    // 开镜（仅狙击枪）
    if (def.kind === 'sniper') {
      const want = c.fire2 && w.reloadT <= 0 && w.drawT <= 0 && w.boltT <= 0;
      w.zoom = damp(w.zoom, want ? 1 : 0, 14, dt);
      if (w.zoom < 0.01) w.zoom = 0;
    } else w.zoom = 0;

    // 换弹
    if (c.reload && w.reloadT <= 0 && w.mag < def.magSize && w.reserve > 0 && w.drawT <= 0) {
      this._startReload(w);
    }
    if (w.reloadT > 0) {
      w.reloadT -= dt;
      if (w.reloadT <= 0) {
        const need = def.magSize - w.mag;
        const take = Math.min(need, w.reserve);
        w.mag += take; w.reserve -= take;
        w.reloadT = 0;
        this.bus.emit('reload', { actor: this, weapon: w, stage: 'done' });
      }
    }

    // 投掷物
    if (def.kind === 'grenade') {
      if (c.fire && this.busy <= 0 && w.drawT <= 0) this._throw(w);
      if (this._throwT > 0) {
        this._throwT -= dt;
        if (this._throwT <= 0 && this._pendingThrow) {
          const kind = this._pendingThrow;
          this._pendingThrow = null;
          // 移除该投掷物
          const list = this.weapons[4];
          const i = list.indexOf(w);
          if (i >= 0) list.splice(i, 1);
          this.bus.emit('grenadeRelease', { actor: this, kind });
          if (list.length) { this.active = list[0]; this.active.drawT = 0.3; }
          else this.switchTo(this.weapons[1] ? 1 : this.weapons[2] ? 2 : 3);
        }
      }
      return;
    }

    // 开火
    const canFire = this.busy <= 0 && w.reloadT <= 0 && w.drawT <= 0 && w.boltT <= 0;
    const trigger = !!c.fire;
    const pressed = trigger && !this._firePrev;
    this._firePrev = trigger;
    // 刀：右键重击（独立的边沿检测，不能复用 fire 的 pressed）
    const alt = !!c.fire2;
    const altPressed = alt && !this._fire2Prev;
    this._fire2Prev = alt;
    if (def.kind === 'knife' && altPressed && canFire) { this._knife(true); return; }
    if (!trigger) return;
    if (!canFire) return;
    if (def.kind === 'knife') { if (pressed) this._knife(false); return; }
    if (def.auto === false && !pressed) return;
    if (w.mag <= 0) {
      if (pressed) {
        this.bus.emit('dryFire', { actor: this, weapon: w });
        // 空仓自动换弹
        if (w.reserve > 0) this._startReload(w);
      }
      return;
    }
    if (w.cooldown > 1e-6) return;
    // 射速与帧率解耦：cooldown 允许为负（余量），开火时把余量结转到下一发的冷却里。
    // 否则 60fps 下 0.1s 的间隔会被帧边界取整成 0.1167s，AK 实测只有 514 RPM。
    this._fire(w);
  }

  _spreadBase() {
    const sp = this.active.def.spread;
    if (!sp) return 0;
    if (this.active.def.kind === 'sniper' && this.active.zoom > 0.9) return this.active.def.scopedSpread ?? sp.base;
    let m = 1;
    if (!this.grounded) m = sp.air;
    else if (this.crouch > 0.6) m = sp.crouch;
    else if (this.speed2D > 3.2) m = sp.run;
    else if (this.speed2D > 0.6) m = sp.walk;
    return sp.base * m;
  }

  _startReload(w) {
    const def = w.def;
    w.reloadT = w.reloadDur = def.reloadTime;
    w.zoom = 0;
    this.bus.emit('reload', { actor: this, weapon: w, stage: 'start' });
  }

  /** 开始投掷：拉环 → 0.22s 后出手（grenadeRelease）。 */
  _throw(w) {
    if (this.busy > 0 || w.drawT > 0) return false;
    this.busy = 0.55; this.busyKind = 'throw';
    this.bus.emit('grenadeThrow', { actor: this, kind: w.def.id });
    this._pendingThrow = w.def.id;
    this._throwT = 0.22;
    return true;
  }

  _fire(w) {
    const def = w.def, sp = def.spread, rec = def.recoil;
    w.mag--;
    const period = 60 / def.rpm;
    // 半自动武器：扣扳机那一刻已经等了 cooldown（可能为负的余量），直接归零重计。
    // 全自动武器：把不足一帧的余量结转，保证长期射速 = RPM 而不是被帧率取整。
    w.cooldown = def.auto ? period + Math.min(0, w.cooldown) : period;
    this.firingT = 0;
    this.shotsFired++;

    // 弹道方向：瞄准方向 + 随机散布（均匀圆盘）
    const d = this.aimDir(this._punch);
    // 后坐力：按图案推进（第 n 发用第 n 项，超出后沿用末项）
    const idx = Math.min(Math.floor(w.recoilIdx), rec.pattern.length - 1);
    const [pp, py] = rec.pattern[idx];
    const zoomMul = def.kind === 'sniper' && w.zoom > 0.9 ? 0.55 : 1;
    const crouchMul = this.crouch > 0.6 ? 0.8 : 1;
    const r = Math.sqrt(Math.random()) * w.spread, a = Math.random() * Math.PI * 2;
    // 构造垂直于 d 的两个基向量
    let rx = -d.z, rz = d.x; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
    const ux = -d.y * rz, uy = d.z * rx - d.x * rz, uz = d.y * rx;
    const ox = Math.cos(a) * r, oy = Math.sin(a) * r;
    const dir = this.lastShotDir;
    dir.x = d.x + rx * ox + ux * oy; dir.y = d.y + uy * oy; dir.z = d.z + rz * ox + uz * oy;
    const l = Math.hypot(dir.x, dir.y, dir.z); dir.x /= l; dir.y /= l; dir.z /= l;

    // 命中判定（由 Match 监听 shot 事件后统一结算；这里只发出事件）
    this.bus.emit('shot', {
      actor: this, weapon: w,
      origin: this.eyePos({ x: 0, y: 0, z: 0 }),
      dir: { x: dir.x, y: dir.y, z: dir.z },
      hits: null,
    });
    this._rpTarget += rec.pitch * pp * zoomMul * crouchMul;
    this._ryTarget += rec.yaw * py * zoomMul * crouchMul;
    this.viewKickP += rec.viewKick * 0.06 * pp;
    this.viewKickY += rec.viewKick * 0.03 * py * (Math.random() < 0.5 ? -1 : 1);
    w.recoilIdx += 1;
    // 散布扩大
    w.spread = Math.min(sp.max, w.spread + sp.perShot);
    // 栓动：AWP 打一枪后拉栓 1.25s，期间可以移动但不能再开火
    if (def.kind === 'sniper') w.boltT = 1.25;
    if (def.kind === 'sniper') w.zoom = 0;
  }

  _knife(heavy) {
    const w = this.active, def = w.def;
    w.cooldown = heavy ? 1.0 : 60 / def.rpm;
    this.firingT = 0;
    this.bus.emit('knife', { actor: this, heavy });
    const d = this.aimDir(this._punch);
    this.bus.emit('shot', {
      actor: this, weapon: w,
      origin: this.eyePos({ x: 0, y: 0, z: 0 }),
      dir: { x: d.x, y: d.y, z: d.z },
      hits: null, melee: true, heavy,
    });
  }

  // ───────────────────────────── 受伤 ─────────────────────────────
  /**
   * @param {number} amount
   * @param {{attacker?:object, part?:string, dir?:{x,y,z}, weaponId?:string, headshot?:boolean, wallbang?:boolean}} info
   * @returns {number} 实际扣除的 HP
   */
  applyDamage(amount, info = {}) {
    if (!this.alive || amount <= 0) return 0;
    if (this.spawnProtect > 0) return 0;
    const dmg = Math.min(this.hp, amount);
    this.hp -= dmg;
    if (info.attacker && info.attacker !== this) {
      this._lastDamager = info.attacker;
      const k = info.attacker.id;
      this.damageDealt[k] = (this.damageDealt[k] || 0) + dmg;
      info.attacker.damageTotal = (info.attacker.damageTotal || 0) + dmg;
    }
    this.bus.emit('damage', { victim: this, attacker: info.attacker, amount: dmg, part: info.part, dir: info.dir, weaponId: info.weaponId });
    if (this.hp <= 0.001) {
      this.hp = 0;
      this.alive = false;
      this.deaths++;
      // 掉落 C4
      if (this.hasBomb) this.bus.emit('bombDropped', { actor: this });
      const att = info.attacker;
      if (att && att !== this) att.kills++;
      // 助攻：伤害第二多的队友
      let assist = null, best = 0;
      for (const id in this.damageDealt) {
        if (att && id === att.id) continue;
        if (this.damageDealt[id] > best) { best = this.damageDealt[id]; assist = this._lastDamager && this._lastDamager.id === id ? this._lastDamager : null; }
      }
      if (assist && best >= 40) assist.assists++;
      this.bus.emit('kill', {
        victim: this, attacker: att, weaponId: info.weaponId || 'world', headshot: !!info.headshot,
        wallbang: !!info.wallbang, assist: assist && best >= 40 ? assist : null,
      });
    }
    return dmg;
  }

  /** 回合内累计的伤害（结算奖金用）。 */
  resetDamageLog() { this.damageDealt = {}; }
}

/** 把枪口/眼睛位置沿 dir 投射到世界：返回射线命中。供 Match 结算弹道。 */
export function traceShot(col, origin, dir, maxDist, out) {
  return col.raycast(origin, dir, maxDist, out);
}
export { damageAt, angDiff, randGauss };
