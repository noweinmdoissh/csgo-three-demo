// 游戏主循环：把渲染、世界、玩家、Bot、回合、投掷物、音频、HUD 串成一个可玩的对局。
//
// 启动顺序：Renderer → Environment → buildLevel → Collision → Nav → Actors → GrenadeSystem
//          → Match → Humanoid（每个角色一个）→ ViewModel（玩家）→ HUD → 事件接线 → 主循环
import * as THREE from '#three';
import { Renderer } from './gfx/renderer.js';
import { Environment } from './gfx/environment.js';
import { Particles } from './gfx/particles.js';
import { Decals } from './gfx/decals.js';
import { buildLevel, makeSiteMark } from './world/map.js';
import { Collision } from './world/collision.js';
import { Nav } from './world/nav.js';
import { Bus, clamp, clamp01, damp, lerp, makeRng } from './core/util.js';
import { AudioSys } from './core/audio.js';
import { HUD } from './ui/hud.js';
import { Actor } from './game/actor.js';
import { Match } from './game/match.js';
import { GrenadeSystem } from './game/grenades.js';
import { Bot } from './game/bot.js';
import { Input } from './game/input.js';
import { WEAPONS, GEAR, PART_NAMES } from './game/weapons.js';
import { computeHitboxes, makeHitboxes } from './game/hitbox.js';
import { ViewModel } from './anim/viewmodel.js';
import { Humanoid } from './anim/humanoid.js';
import { instantiateWeapon } from './anim/weaponModels.js';

const SETTINGS_KEY = 'cs3d.settings.v1';
/** 各音效的听觉上限（米）：超出后直接不播。 */
const HEAR_RANGE = {
  footstep: 26, land: 22, jump: 20, reload: 20, shellCasing: 12, death: 45,
  shot: 110, hit: 60, knifeSwing: 20, grenadeThrow: 22,
};
const DEFAULTS = { sensitivity: 1.35, volume: 0.8, quality: 'medium', fov: 74, skill: 0.6 };

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch (e) { /* 忽略 */ }
  return { ...DEFAULTS };
}
function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* 忽略 */ } }

const BOT_NAMES = {
  T: ['Viktor', 'Rashid', 'Tomas', 'Emil', 'Kiro', 'Dmitri', 'Sasha', 'Oleg', 'Nikos', 'Pavel'],
  CT: ['Marcus', 'Elena', 'Chen', 'Lars', 'Diego', 'Aria', 'Jonas', 'Nadia', 'Owen', 'Reyes'],
};

class Game {
  constructor() {
    this.settings = loadSettings();
    this.canvas = document.getElementById('view');
    this.ui = document.getElementById('ui');
    this.bus = new Bus();
    this.rng = makeRng(20261204);
    this.time = 0;
    this.state = 'loading';       // loading | menu | playing | paused | over
    this.frame = 0;
    this.fps = 60; this._fpsAcc = 0; this._fpsN = 0;
    this.hitboxes = new Map();
    this.humanoids = new Map();
    this.bots = new Map();
    this.view = { yaw: 0, pitch: 0 };
    this.look = { lookDX: 0, lookDY: 0 };
    this.specTarget = null;
    this.scoreboard = false;
    this.buyOpen = false;
    this._tracers = [];
    this._seen = new Map();
    this._shakeAmt = 0;
    this._tmp = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
  }

  async init(progress = () => {}) {
    const R = (this.R = new Renderer(this.canvas, { quality: this.settings.quality }));
    progress(0.08, '初始化渲染器');
    await tick();

    this.env = new Environment(R);
    progress(0.16, '搭建地图');
    await tick();

    const lvl = (this.lvl = buildLevel(R));
    this.mapGroup = lvl.builder.buildMeshes(R);
    R.scene.add(this.mapGroup);
    for (const s of lvl.sites) {
      const m = makeSiteMark(s.name);
      m.rotation.x = -Math.PI / 2; m.scale.setScalar(s.r * 1.5); m.position.set(s.x, 0.045, s.z);
      R.scene.add(m);
    }
    this.col = new Collision(lvl.builder.boxes);
    progress(0.3, '生成导航网格');
    await tick();

    this.nav = new Nav(this.col, lvl.bounds);
    this.nav.setSeeds([
      ...lvl.spawns.T.map((s) => ({ x: s.x, y: 0, z: s.z })),
      ...lvl.spawns.CT.map((s) => ({ x: s.x, y: 0, z: s.z })),
    ]);
    progress(0.42, '创建角色');
    await tick();

    // ── 角色：玩家 + 9 个 Bot（5v5） ──
    this.actors = [];
    this.player = new Actor({ name: 'You', team: 'CT', isPlayer: true, bus: this.bus, col: this.col });
    this.actors.push(this.player);
    const mk = (team, n) => {
      for (let i = 0; i < n; i++) {
        const a = new Actor({ name: BOT_NAMES[team][i % BOT_NAMES[team].length], team, bus: this.bus, col: this.col });
        a.skill = clamp(this.settings.skill + (i - (n - 1) / 2) * 0.06, 0.25, 0.95);
        this.actors.push(a);
      }
    };
    mk('CT', 4); mk('T', 5);
    for (const a of this.actors) this.hitboxes.set(a, makeHitboxes());

    // ── 特效 ──
    this.particles = new Particles(R.scene, {});
    this.decals = new Decals(R.scene);
    this.audio = new AudioSys();

    // 投掷物系统不传 audio / particles / decals：音效与特效统一由下面 _wire() 监听总线触发，
    // 避免同一事件被两处各播一次（grenades.js 自己也会调）。
    this.grenades = new GrenadeSystem({ scene: R.scene, THREE, col: this.col, bus: this.bus });
    progress(0.55, '初始化对局');
    await tick();

    this.match = new Match({
      bus: this.bus, col: this.col, lvl, nav: this.nav, grenades: this.grenades,
      actors: this.actors, player: this.player,
      maxRounds: 15, roundTime: 115, freezeTime: 7, buyTime: 20, bombTime: 40,
    });

    // ── 角色模型 ──
    let idx = 0;
    for (const a of this.actors) {
      const h = new Humanoid({ THREE, R, team: a.team, seed: 1000 + idx * 37 });
      R.scene.add(h.root);
      this.humanoids.set(a, h);
      idx++;
    }
    this.vm = new ViewModel({ R });
    progress(0.72, '生成武器模型');
    await tick();

    // ── 输入 / HUD ──
    this.input = new Input(this.canvas, {
      sensitivity: this.settings.sensitivity,
      onLockChange: (locked) => this._onLock(locked),
    });
    this.hud = new HUD(this.ui, { audio: this.audio, playerName: 'You' });
    this.hud.setMap({
      bounds: { minX: lvl.bounds.minX, minZ: lvl.bounds.minZ, maxX: lvl.bounds.maxX, maxZ: lvl.bounds.maxZ },
      solids: lvl.builder.boxes
        .filter((b) => b.max[1] - b.min[1] > 0.9 && (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]) > 0.5)
        .map((b) => ({ minX: b.min[0], minZ: b.min[2], maxX: b.max[0], maxZ: b.max[2], h: b.max[1] - b.min[1] })),
      sites: lvl.sites.map((s) => ({ name: s.name, x: s.x, z: s.z, r: s.r })),
    });
    this._applySettings();
    this._wire();
    progress(0.9, '预热着色器');
    await tick();

    // 预热：渲染一帧，让着色器编译完成（避免开局卡顿）
    this.match.startMatch();
    this._spawnBots();
    this._syncAll(0.016);
    R.render(0.016);
    progress(1, '就绪');
    await tick();

    this.state = 'menu';
    this.hud.showMenu(true, {
      settings: this.settings,
      onStart: (mode) => this.startGame(mode),
      onSettings: (k, v) => this.setSetting(k, v),
    });
    this.hud.setLoading(1, '就绪');
    this.hud.hideLoading();
    this._boot = document.getElementById('boot');
    if (this._boot) this._boot.style.display = 'none';

    this._last = performance.now();
    const loop = (now) => {
      requestAnimationFrame(loop);
      if (window.__stopLoop) return;
      let dt = (now - this._last) / 1000;
      this._last = now;
      if (!(dt > 0)) return;
      if (dt > 0.1) dt = 0.1;
      this.frame++;
      this._fpsAcc += dt; this._fpsN++;
      if (this._fpsAcc >= 0.5) { this.fps = this._fpsN / this._fpsAcc; this._fpsAcc = 0; this._fpsN = 0; }
      this.update(dt);
    };
    requestAnimationFrame(loop);
  }

  /** 手动推进 n 帧（开发/截图用：软件渲染下 rAF 太慢） */
  step(n = 1, dt = 1 / 60) { for (let i = 0; i < n; i++) { this.frame++; this.update(dt); } }

  // ───────────────────────────── 设置 ─────────────────────────────
  setSetting(key, value) {
    const k = { sens: 'sensitivity', mouseSensitivity: 'sensitivity', vol: 'volume', masterVolume: 'volume', gfx: 'quality', graphics: 'quality', viewFov: 'fov', fieldOfView: 'fov' }[key] || key;
    this.settings[k] = value;
    saveSettings(this.settings);
    this._applySettings();
  }
  _applySettings() {
    const s = this.settings;
    if (this.input) this.input.sensitivity = s.sensitivity;
    if (this.audio) this.audio.setMasterVolume(s.volume);
    if (this.R && this.R.quality !== s.quality) { this.R.setQuality(s.quality); }
    if (this.R) this.R.setFov(s.fov);
    for (const [a, b] of this.bots) if (b && typeof b.setSkill === 'function') b.setSkill(a.skill ?? s.skill);
  }

  // ───────────────────────────── 对局 ─────────────────────────────
  startGame(mode = 'classic') {
    this.mode = mode;
    this.hud.showMenu(false);
    this.hud.showPause(false);
    this.state = 'playing';
    this._setupMode(mode);
    this.match.startMatch();
    this._spawnBots();
    this.audio.resume();
    this.input.lock();
    this.hud.announce({
      title: mode === 'dm' ? '团队死斗' : mode === 'practice' ? '训练场' : '准备战斗',
      sub: mode === 'practice' ? '按 B 购买任意武器 · 靶子不会还手' : '按 B 购买装备',
      kind: 'info', duration: 3,
    });
  }

  /** 按模式改对局参数：经典局 / 团队死斗（无限重生）/ 训练场（靶子不还手、满钱）。 */
  _setupMode(mode) {
    const m = this.match;
    if (mode === 'dm') {
      m.maxRounds = 1; m.roundTime = 600; m.freezeTime = 3; m.bombTime = 0;
    } else if (mode === 'practice') {
      m.maxRounds = 1; m.roundTime = 3600; m.freezeTime = 1; m.buyTime = 3600;
      m.bombTime = 0;
    } else {
      m.maxRounds = 15; m.roundTime = 115; m.freezeTime = 7; m.buyTime = 20; m.bombTime = 40;
    }
    // Match 的 winTarget / swapRound 由 maxRounds 推导，模式切换后要重算
    m.winTarget = Math.floor(m.maxRounds / 2) + 1;
    m.swapRound = m.winTarget;
    if (mode === 'practice') {
      this._practice = true;
      for (const a of this.actors) { if (a.isPlayer) continue; a._practiceDummy = true; }
    } else this._practice = false;
    for (const a of this.actors) {
      if (a.isPlayer) continue;
      if (this._practice) a.skill = 0.05; else a.skill = clamp(this.settings.skill + (this.actors.indexOf(a) % 5 - 2) * 0.06, 0.25, 0.95);
    }
  }

  _spawnBots() {
    for (const a of this.actors) {
      if (a.isPlayer) continue;
      if (!this.bots.has(a)) {
        this.bots.set(a, new Bot({ actor: a, match: this.match, nav: this.nav, lvl: this.lvl, col: this.col, bus: this.bus, rand: this.rng, skill: a.skill ?? this.settings.skill }));
      }
    }
  }

  _onLock(locked) {
    if (this.state === 'playing' && !locked && !this.buyOpen) this.pause(true);
  }

  pause(on) {
    if (on && this.state === 'playing') {
      this.state = 'paused';
      this.match.paused = true;
      this.input.unlock();
      this.hud.showPause(true, {
        settings: this.settings,
        onChange: (k, v) => this.setSetting(k, v),
        onResume: () => this.pause(false),
      });
    } else if (!on && this.state === 'paused') {
      this.state = 'playing';
      this.match.paused = false;
      this.hud.showPause(false);
      this.input.lock();
      this._last = performance.now();
    }
  }

  // ───────────────────────────── 事件接线 ─────────────────────────────
  _wire() {
    const bus = this.bus, hud = this.hud, audio = this.audio, P = this.particles, D = this.decals;
    const me = () => this.player;

    // ── 开火 ──
    bus.on('shot', (e) => {
      const a = e.actor, w = e.weapon, def = w.def;
      if (a === me()) {
        this.vm.onFire();
        audio.shot(def.sound || def.id, { volume: 1 });
        if (def.kind === 'sniper') audio.reload(def.sound, 'boltBack', { delay: 0.35 });
      } else {
        this._positional(a, 'shot', def.sound || def.id);
        if (this.humanoids.has(a)) this.humanoids.get(a).fireKick?.();
      }
      // 枪口烟 / 曳光 / 弹着点
      const hits = e.hits || [];
      for (const h of hits) {
        if (h.actor) {
          P.blood(h.point, e.dir, def.id === 'awp' ? 1.6 : 1);
          D.bloodSplat(h.point, { x: -e.dir.x, y: -e.dir.y, z: -e.dir.z }, 0.25 + Math.random() * 0.2);
        } else if (h.point) {
          P.impact(h.point, h.normal, { surface: h.surface, strength: def.id === 'awp' ? 1.5 : 1 });
          D.bullet(h.point, h.normal, def.id === 'awp' ? 0.11 : 0.065);
        }
      }
      if (def.tracer && hits.length) {
        const h = hits[hits.length - 1];
        this._addTracer(a, h.point);
      }
      // 抛壳音
      if (def.kind !== 'knife' && def.kind !== 'grenade' && def.kind !== 'c4') {
        this._delay(0.35 + Math.random() * 0.2, () => this._positional(a, 'shellCasing', a.surface || 'sand'));
      }
    });

    // ── 命中 / 击杀 ──
    bus.on('hit', (e) => {
      const v = e.victim;
      this._positional(v, 'hit', e.part === 'head' ? 'head' : 'body');
      const hv = this.humanoids.get(v);
      if (hv) hv.hit(e.part, e.dir, clamp01(e.damage / 40));
      if (e.attacker === me()) {
        hud.hitMarker({ headshot: e.headshot, kill: !v.alive });
        audio.hitMarker(e.headshot);
        this.R.fx.hit = 1;
      }
      if (v === me()) {
        const ang = this._angleFrom(e.attacker ? e.attacker.pos : e.point);
        hud.damage({ amount: e.damage, fromAngle: ang });
        audio.hurt({ volume: 0.9 });
        this.R.fx.damage = clamp01(0.35 + e.damage / 60);
      }
    });
    bus.on('kill', (e) => {
      const v = e.victim, k = e.attacker;
      hud.killFeed({
        killer: k ? k.name : '', killerTeam: k ? k.team : '', victim: v.name, victimTeam: v.team,
        weapon: e.weaponId, headshot: e.headshot, wallbang: e.wallbang,
      });
      const hv = this.humanoids.get(v);
      if (hv) hv.die(e.dir || { x: 0, y: 0, z: 1 }, e.part);
      this._positional(v, 'death', v.team);
      if (k === me()) { audio.killConfirm(); }
      if (v === me()) {
        hud.showDeath({ killer: k ? k.name : '世界', weapon: e.weaponId, headshot: e.headshot });
        this.specTarget = null;
      }
    });
    bus.on('damage', (e) => { if (e.victim === me()) this.R.fx.damage = Math.max(this.R.fx.damage, 0.5); });

    // ── 换弹 / 脚步 / 跳落 ──
    bus.on('reload', (e) => {
      if (e.stage === 'done') return;
      const id = e.weapon.def.sound || e.weapon.def.id;
      if (e.actor === me()) audio.reload(id, e.stage);
      else this._positional(e.actor, 'reload', id, e.stage);
    });
    bus.on('dryFire', (e) => { if (e.actor === me()) audio.dryFire(e.weapon.def.sound); });
    bus.on('footstep', (e) => { this._positional(e.actor, 'footstep', e.surface, e.run); });
    bus.on('jump', (e) => { if (e.actor === me()) audio.jump(); });
    bus.on('land', (e) => {
      this._positional(e.actor, 'land', e.actor.surface, e.strength);
      if (e.actor === me()) this.R.fx.land = clamp01(e.strength);
      this.particles.landDust?.(e.actor.pos, e.strength);
    });
    bus.on('weaponSwitch', (e) => { if (e.actor === me()) audio.play('weaponDraw', { volume: 0.5 }); });
    bus.on('knife', (e) => { if (e.actor === me()) audio.knifeSwing(e.heavy); else this._positional(e.actor, 'knifeSwing', e.heavy); });
    bus.on('knifeMiss', (e) => { if (e.actor === me()) audio.knifeSwing(false); });
    bus.on('pickup', (e) => { if (e.actor === me()) audio.pickup(); });

    // ── 投掷物 / 炸弹 ──
    bus.on('grenadeThrow', (e) => { if (e.actor === me()) { audio.grenadePin(); this.vm.onThrow(); } });
    bus.on('grenadeRelease', (e) => { if (e.actor === me()) audio.grenadeThrow(); else this._positional(e.actor, 'grenadeThrow'); });
    bus.on('grenadeBounce', (e) => audio.grenadeBounce(e.pos, e.surface));
    bus.on('grenadeExplode', (e) => {
      if (e.kind === 'he') {
        audio.explosion(e.pos);
        this.particles.explosion(e.pos, 6);
        this.decals.bullet({ x: e.pos.x, y: Math.max(0.02, e.pos.y - 0.2), z: e.pos.z }, { x: 0, y: 1, z: 0 }, 2.4);
        this._shake(e.pos, 0.9, 30);
      } else if (e.kind === 'flash') {
        audio.play('flashbang', { pos: e.pos });
        this.particles.flashBurst?.(e.pos);
      }
    });
    bus.on('smokeStart', (e) => audio.play('smoke', { pos: e.pos }));
    bus.on('flashed', (e) => {
      if (e.actor === me()) { hud.flash(clamp01(e.amount)); this.R.fx.flash = clamp01(e.amount); }
    });
    bus.on('bombBeep', (e) => audio.bombBeep(e.pos, e.urgency));
    bus.on('bombPlanted', (e) => {
      audio.bombPlant({ pos: e.pos });
      hud.announce({ title: '炸弹已安放', sub: `${e.site} 包点 · 40 秒`, kind: 'alert', duration: 3.5 });
      audio.radio('bombPlanted');
    });
    bus.on('bombDefused', (e) => { audio.bombDefused({ pos: e.pos }); });
    bus.on('bombExploded', (e) => {
      audio.bombExplode(e.pos);
      this.particles.explosion(e.pos, 22);
      this._shake(e.pos, 2.2, 80);
      this.R.fx.flash = 0.8;
    });
    bus.on('explosionFx', (e) => { this.particles.explosion(e.pos, e.radius || 20); this._shake(e.pos, 1.8, 70); });

    // ── 回合 ──
    bus.on('roundPhase', (e) => {
      if (e.phase === 'freeze') {
        this._clearRoundVisuals();
        this.specTarget = null;
        hud.showDeath(null);
        for (const a of this.actors) this.humanoids.get(a)?.reset();
        if (this.match.round > 1) audio.roundStart();
      } else if (e.phase === 'live') {
        audio.countdownTick?.();
      }
    });
    bus.on('roundEnd', (e) => {
      const win = e.winner === this.player.team;
      hud.announce({
        title: win ? '回合胜利' : '回合失败',
        sub: { elim: '敌方全灭', bomb: '炸弹爆炸', defuse: '炸弹已拆除', time: '时间耗尽' }[e.reason] || '',
        kind: win ? 'win' : 'lose', duration: 4,
      });
      if (win) audio.roundWin(); else audio.roundLose();
    });
    bus.on('matchEnd', (e) => {
      const win = e.winner === this.player.team;
      if (win) audio.matchWin(); else audio.matchLose();
      this.state = 'over';
      this.input.unlock();
      setTimeout(() => {
        this.hud.showMenu(true, { settings: this.settings, onStart: (m) => this.startGame(m), onSettings: (k, v) => this.setSetting(k, v) });
      }, 3500);
    });
    bus.on('buy', (e) => {
      if (e.actor !== me()) return;
      if (e.ok) audio.buy(); else audio.buyFail();
    });
  }

  // ───────────────────────────── 小工具 ─────────────────────────────
  _delay(sec, fn) { this._timers = this._timers || []; this._timers.push({ t: sec, fn }); }

  /** 播放带位置的音效（自己发的不带位置）。 */
  _positional(actor, method, a, b) {
    const au = this.audio;
    if (!actor || actor === this.player) { au[method]?.(a, b); return; }
    const p = { x: actor.pos.x, y: actor.pos.y + 1.2, z: actor.pos.z };
    // 距离裁剪：各音效的听觉上限（米）。超出就不发声，省掉节点与混响计算。
    const cam = this.R.camera.position;
    const d = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
    const maxD = HEAR_RANGE[method] ?? 60;
    if (d > maxD) return;
    // 音量随距离额外滚降（3D 声像本身已在衰减，这里只做上限压低，避免远处脚步和枪声一样响）
    const vol = d > maxD * 0.6 ? 1 - (d - maxD * 0.6) / (maxD * 0.4) * 0.7 : 1;
    try { au[method]?.(a, b, { pos: p, volume: vol }); } catch (e) { au[method]?.(a, b); }
  }

  /** 伤害来源相对玩家朝向的角度（0=正前，正值=右）。 */
  _angleFrom(p) {
    if (!p) return 0;
    const dx = p.x - this.player.pos.x, dz = p.z - this.player.pos.z;
    const yawTo = Math.atan2(-dx, -dz);
    let d = this.player.yaw - yawTo;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return -d;
  }

  _shake(pos, strength, range) {
    const dx = pos.x - this.player.pos.x, dy = pos.y - this.player.pos.y, dz = pos.z - this.player.pos.z;
    const d = Math.hypot(dx, dy, dz);
    const k = clamp01(1 - d / range) * strength;
    if (k > this._shakeAmt) this._shakeAmt = k;
  }

  _addTracer(actor, end) {
    if (!end) return;
    const m = this.humanoids.get(actor);
    const start = this._v2;
    if (m && m.getMuzzleWorld) m.getMuzzleWorld(start);
    else if (actor === this.player) this.vm.model.anchors.muzzle.getWorldPosition(start);
    else start.set(actor.pos.x, actor.pos.y + 1.4, actor.pos.z);
    this._tracers.push({ ax: start.x, ay: start.y, az: start.z, bx: end.x, by: end.y, bz: end.z, t: 0.07 });
  }

  _clearRoundVisuals() {
    this.decals.clear();
    this._tracers.length = 0;
  }

  // ───────────────────────────── 每帧 ─────────────────────────────
  update(dt) {
    this.time += dt;
    const R = this.R, m = this.match, me = this.player, input = this.input;

    // 定时器
    if (this._timers) for (let i = this._timers.length - 1; i >= 0; i--) {
      const t = this._timers[i]; t.t -= dt;
      if (t.t <= 0) { this._timers.splice(i, 1); try { t.fn(); } catch (e) { console.error(e); } }
    }

    // ── 输入 ──
    if (this.state === 'playing') {
      input.lookDelta(this.look);
      if (me.alive) {
        this.view.yaw += this.look.lookDX;
        this.view.pitch = clamp(this.view.pitch + this.look.lookDY, -1.5, 1.5);
      }
      if (input.hit('pause')) this.pause(true);
      if (input.hit('buy')) this._toggleBuy();
      const wantScore = input.held('score');
      if (wantScore !== this.scoreboard) { this.scoreboard = wantScore; this.hud.showScoreboard(wantScore, this._scoreRows()); }
      if (input.hit('inspect')) this.vm.inspect();
    } else { this.look.lookDX = 0; this.look.lookDY = 0; }

    // ── 对局推进 ──
    const playing = this.state === 'playing';
    if (playing || this.state === 'over') {
      // 玩家 cmd
      const cmd = input.sample(this.view, me);
      if (!me.alive) { cmd.moveX = cmd.moveZ = 0; cmd.fire = cmd.fire2 = false; cmd.jump = false; cmd.use = false; cmd.reload = false; cmd.switchSlot = 0; cmd.drop = false; }
      if (this.buyOpen) { cmd.moveX = cmd.moveZ = 0; cmd.fire = cmd.fire2 = false; cmd.jump = false; }
      this._playerCmd = cmd;
      m.update(dt, (a) => {
        if (a === me) return this._playerCmd;
        const b = this.bots.get(a);
        if (!b) return this._idleCmd();
        const c = b.update(dt);
        if (this._practice) { c.fire = false; c.fire2 = false; c.moveX = 0; c.moveZ = 0; c.throwKind = null; c.use = false; c.jump = false; }
        return c;
      });
      if (this._practice || this.mode === 'dm') this._modeTick(dt);
    }

    this._syncAll(dt);
    input.endFrame();
  }

  /**
   * 死斗 / 训练场模式的补充规则（经典局不走这里）：
   *  - 死斗：阵亡 3 秒后在出生点重生，武器保留；比分不计回合，10 分钟一局。
   *  - 训练场：敌方 Bot 不开火、不移动（当靶子），玩家满钱，阵亡立即重生。
   */
  _modeTick(dt) {
    const m = this.match, lvl = this.lvl;
    this._respawnQ = this._respawnQ || new Map();
    for (const a of this.actors) {
      if (a.alive) continue;
      let t = (this._respawnQ.get(a) || 0) + dt;
      const wait = this._practice ? 0.5 : 3;
      if (t < wait) { this._respawnQ.set(a, t); continue; }
      this._respawnQ.delete(a);
      const team = a.team === 'CT' ? 'CT' : 'T';
      const sp = lvl.spawns[team][Math.floor(Math.random() * lvl.spawns[team].length)];
      const keep = [a.weapons[1], a.weapons[2], a.weapons[4].slice()];
      const money = a.money;
      a.resetForRound(sp);
      if (this.mode === 'dm') { a.weapons[1] = keep[0]; a.weapons[2] = keep[1]; a.weapons[4] = keep[2]; a.money = money; }
      if (this._practice && !a.isPlayer) a.weapons[1] = null;
      a.active = a.weapons[1] || a.weapons[2] || a.weapons[3];
      if (a.active) a.active.drawT = 0;
      this.humanoids.get(a)?.reset();
      if (a === this.player) { this.hud.showDeath(null); this.specTarget = null; }
    }
    if (this._practice && !this._practiceInit) {
      this._practiceInit = true;
      for (const a of this.actors) if (!a.isPlayer) { a.money = 0; }
      this.player.money = 16000;
    }
    if (this.mode === 'dm' && !this._dmInit) {
      this._dmInit = true;
      for (const a of this.actors) { a.money = 16000; if (!a.isPlayer) { a.give(a.team === 'T' ? 'ak' : 'm4'); a.giveArmor(); a.active = a.weapons[1]; } }
    }
  }

  _idleCmd() {
    return this._idle || (this._idle = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, crouch: false, walk: false, fire: false, fire2: false, reload: false, use: false, switchSlot: 0, drop: false, throwKind: null, buy: null });
  }

  /** 把 Actor 状态同步到视觉层（相机、视图模型、角色模型、粒子、HUD）。 */
  _syncAll(dt) {
    const R = this.R, me = this.player, m = this.match;
    const alive = me.alive;

    // 命中体
    for (const a of this.actors) computeHitboxes(a, this.hitboxes.get(a));

    // 相机：活着看自己，死后观战队友（按左键切换）
    const cam = R.camera;
    let camActor = me;
    if (!alive) {
      if (!this.specTarget || !this.specTarget.alive) this.specTarget = this.actors.find((a) => a.team === me.team && a.alive) || null;
      if (this.specTarget) camActor = this.specTarget;
      if (this.state === 'playing' && this.input.hit('fire')) {
        const mates = this.actors.filter((a) => a.team === me.team && a.alive);
        if (mates.length) this.specTarget = mates[(mates.indexOf(this.specTarget) + 1) % mates.length];
      }
    }
    const eyeY = camActor.pos.y + camActor.eyeHeight;
    if (alive) {
      cam.position.set(me.pos.x, eyeY, me.pos.z);
      cam.rotation.set(me.pitch + me.recoilPitch + me.viewKickP, me.yaw + me.recoilYaw + me.viewKickY, 0, 'YXZ');
    } else {
      // 观战：第三人称后上方
      const sy = Math.sin(camActor.yaw), cy = Math.cos(camActor.yaw);
      const tx = camActor.pos.x + sy * 2.6, tz = camActor.pos.z + cy * 2.6, ty = camActor.pos.y + 2.1;
      cam.position.set(damp(cam.position.x, tx, 8, dt), damp(cam.position.y, ty, 8, dt), damp(cam.position.z, tz, 8, dt));
      cam.lookAt(camActor.pos.x, camActor.pos.y + 1.3, camActor.pos.z);
    }
    // 镜头震动
    if (this._shakeAmt > 0.001) {
      const s = this._shakeAmt * 0.05;
      cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; cam.position.z += (Math.random() - 0.5) * s;
      cam.rotation.z += (Math.random() - 0.5) * this._shakeAmt * 0.03;
      this._shakeAmt = damp(this._shakeAmt, 0, 5, dt);
    }

    // 视图模型
    const showVm = alive && this.state !== 'menu';
    this.vm.setVisible(showVm);
    R.setViewModelVisible(showVm);
    if (showVm) this.vm.update(dt, me, this.look);
    // 开镜：FOV 收窄 + 后期模糊
    const zoom = alive ? me.active.zoom : 0;
    if (zoom > 0.01) { this._baseFov = this._baseFov ?? this.settings.fov; R.setFov(lerp(this._baseFov, this._baseFov / 3.2, zoom)); }
    else if (this._baseFov && R.camera.fov !== this._baseFov) { R.setFov(this._baseFov); }
    R.fx.lensBlur = zoom;

    // 角色模型
    for (const a of this.actors) {
      const h = this.humanoids.get(a);
      if (!h) continue;
      if (a === me && showVm) { h.root.visible = false; continue; }
      h.root.visible = true;
      const w = a.active;
      if (h.setWeapon && h._weaponId !== w.def.id) { h.setWeapon(w.def.id); h._weaponId = w.def.id; }
      h.update(dt, a, this.hitboxes.get(a));
    }

    // 粒子 / 贴花 / 曳光
    this.particles.update(dt, cam);
    this._updateTracers(dt);

    // 玩家身上的状态 → 后期
    const fb = me.flashBlind;
    R.fx.flash = fb ? clamp01(fb.amount) : damp(R.fx.flash, 0, 6, dt);
    R.fx.damage = damp(R.fx.damage, 0, 3.5, dt);
    R.fx.hit = damp(R.fx.hit, 0, 8, dt);
    R.fx.lowHp = alive ? clamp01(1 - me.hp / 35) : 0;
    R.fx.desat = alive ? 0 : damp(R.fx.desat, 0.8, 4, dt);

    // 音频
    this.audio.setListener(cam.position, this._v2.set(0, 0, -1).applyQuaternion(cam.quaternion), this._tmp.set(0, 1, 0).applyQuaternion(cam.quaternion));
    this.audio.update(dt);

    // HUD
    this._updateHud(dt, camActor);
    R.render(dt);
  }

  _updateTracers(dt) {
    if (!this._tracerMesh) {
      const geo = new THREE.BufferGeometry();
      const max = 48;
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 6), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(max * 6), 3));
      this._tracerMesh = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      this._tracerMesh.frustumCulled = false;
      this._tracerMesh.userData.noAO = true;
      this.R.scene.add(this._tracerMesh);
    }
    const pos = this._tracerMesh.geometry.attributes.position.array;
    const col = this._tracerMesh.geometry.attributes.color.array;
    let n = 0;
    for (let i = this._tracers.length - 1; i >= 0; i--) {
      const t = this._tracers[i];
      t.t -= dt;
      if (t.t <= 0) { this._tracers.splice(i, 1); continue; }
      if (n >= 48) continue;
      const k = t.t / 0.07;
      // 亮段沿弹道飞行
      const hx = t.ax + (t.bx - t.ax) * (1 - k * 0.6), hy = t.ay + (t.by - t.ay) * (1 - k * 0.6), hz = t.az + (t.bz - t.az) * (1 - k * 0.6);
      const tx2 = t.ax + (t.bx - t.ax) * Math.min(1, 1 - k * 0.6 + 0.22), ty2 = t.ay + (t.by - t.ay) * Math.min(1, 1 - k * 0.6 + 0.22), tz2 = t.az + (t.bz - t.az) * Math.min(1, 1 - k * 0.6 + 0.22);
      pos.set([hx, hy, hz, tx2, ty2, tz2], n * 6);
      col.set([1.0 * k, 0.85 * k, 0.5 * k, 0.4 * k, 0.3 * k, 0.15 * k], n * 6);
      n++;
    }
    this._tracerMesh.geometry.setDrawRange(0, n * 2);
    this._tracerMesh.geometry.attributes.position.needsUpdate = true;
    this._tracerMesh.geometry.attributes.color.needsUpdate = true;
    this._tracerMesh.visible = n > 0;
  }

  _toggleBuy() {
    const m = this.match;
    if (this.buyOpen) { this.buyOpen = false; this.hud.showBuyMenu(false); this.input.lock(); return; }
    if (!m.canBuy(this.player)) { this.hud.announce({ title: '无法购买', sub: '不在购买时间或购买区', kind: 'alert', duration: 1.6 }); return; }
    this.buyOpen = true;
    this.input.unlock();
    const items = [];
    const order = ['ak', 'm4', 'awp', 'deagle', 'he', 'flash', 'smoke', 'kevlar'];
    for (const id of order) {
      const def = WEAPONS[id] || GEAR[id];
      if (!def) continue;
      const slot = id === 'kevlar' ? 6 : def.slot;
      const owned = id === 'kevlar' ? (this.player.armor >= 100 && this.player.helmet)
        : def.kind === 'grenade' ? this.player.weapons[4].filter((g) => g.def.id === id).length >= (def.max || 1)
        : !!this.player.weapons[def.slot] && this.player.weapons[def.slot].def.id === id;
      items.push({ id, name: def.name, price: def.price, slot, icon: id === 'kevlar' ? 'armor' : id === 'c4' ? 'bomb' : def.icon || 'rifle', owned, afford: this.player.money >= def.price, desc: def.desc || '' });
    }
    this.hud.showBuyMenu(true, {
      money: this.player.money, items,
      onBuy: (id) => { m.buy(this.player, id); if (this.buyOpen) { this.buyOpen = false; this.hud.showBuyMenu(false); this._toggleBuy(); } },
    });
  }

  _scoreRows() {
    return this.actors.map((a) => ({
      name: a.name, team: a.team, kills: a.kills, deaths: a.deaths, money: a.money, alive: a.alive,
      damage: Math.round(a.damageTotal || 0),
      ping: a.isPlayer ? 0 : Math.round(18 + (a.skill ?? 0.6) * 30), isPlayer: a.isPlayer,
    }));
  }

  _updateHud(dt, camActor) {
    const m = this.match, me = this.player, w = me.active, def = w.def;
    const alive = me.alive;
    const weapons = [];
    for (const s of [1, 2, 3]) {
      const x = me.weapons[s];
      if (x) weapons.push({ slot: s, id: x.def.id, name: x.def.name, icon: x.def.icon, ammo: { mag: x.mag, reserve: x.reserve }, active: x === w });
    }
    for (const g of me.weapons[4]) weapons.push({ slot: 4, id: g.def.id, name: g.def.name, icon: g.def.icon, ammo: null, active: g === w });
    if (me.weapons[5]) weapons.push({ slot: 5, id: 'c4', name: 'C4', icon: 'bomb', ammo: null, active: me.weapons[5] === w });
    const grenades = { he: 0, flash: 0, smoke: 0 };
    for (const g of me.weapons[4]) grenades[g.def.id] = (grenades[g.def.id] || 0) + 1;

    // 雷达：队友始终可见；敌人只在"最近被队友看到"时显示
    const allies = [], enemies = [];
    for (const a of this.actors) {
      if (a === me || !a.alive) continue;
      if (a.team === me.team) allies.push({ x: a.pos.x, z: a.pos.z, yaw: a.yaw, alive: true, bomb: a.hasBomb });
      else {
        const seen = this._seen.get(a) ?? -99;
        enemies.push({ x: a.pos.x, z: a.pos.z, visible: this.time - seen < 1.2, alive: true });
      }
    }
    // 更新"看到"记录（每 0.2s 一次）
    if (this.time - (this._seenAt || 0) > 0.2) {
      this._seenAt = this.time;
      this._seen = this._seen || new Map();
      for (const a of this.actors) {
        if (!a.alive || a.team === me.team) continue;
        if (me.alive ? me.canSee(a) : (camActor && camActor.canSee(a))) this._seen.set(a, this.time);
        else for (const b of this.actors) if (b.team === me.team && b.alive && b.canSee(a)) { this._seen.set(a, this.time); break; }
      }
    }
    if (!this._seen) this._seen = new Map();

    // 交互提示
    let prompt = null;
    if (alive) {
      const b = m.bomb;
      if (m.planting && m.planting.actor === me) prompt = { text: '正在安放炸弹…', progress: m.planting.progress01 };
      else if (m.defusing && m.defusing.actor === me) prompt = { text: '正在拆除炸弹…', progress: m.defusing.progress01 };
      else if (me.hasBomb && m.phase === 'live' && m._siteAt && m._siteAt(me.pos)) prompt = { text: '按住 E 安放炸弹', progress: 0 };
      else if (b.state === 'planted' && me.team === 'CT' && b.pos && Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z) < 1.3) prompt = { text: '按住 E 拆除炸弹', progress: 0 };
      else if (b.state === 'dropped' && me.team === 'T' && b.pos && Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z) < 1.5) prompt = { text: '走近捡起炸弹', progress: 0 };
    }

    this.hud.update({
      hp: Math.ceil(me.hp), armor: Math.ceil(me.armor), alive, money: me.money,
      weapon: { id: def.id, name: def.name, slot: def.slot, icon: def.icon },
      weapons, grenades,
      spread: clamp01((w.spread || 0) / 0.05) * 0.9 + (alive ? 0 : 0),
      crosshair: alive && !this.buyOpen,
      scoped: alive ? w.zoom : 0,
      round: { phase: m.phase, time: Math.max(0, m.timeLeft), scoreCT: m.scoreCT, scoreT: m.scoreT, round: m.round, maxRounds: m.maxRounds, side: me.team },
      bomb: { state: m.bomb.state, site: m.bomb.site, timeLeft: m.bomb.timeLeft, x: m.bomb.pos ? m.bomb.pos.x : undefined, z: m.bomb.pos ? m.bomb.pos.z : undefined },
      radar: { x: camActor.pos.x, z: camActor.pos.z, yaw: alive ? me.yaw : camActor.yaw, allies, enemies },
      prompt,
      spectating: alive || !camActor || camActor === me ? null : { name: camActor.name },
      fps: this.fps,
    }, dt);
  }
}

function tick() { return new Promise((r) => setTimeout(r, 0)); }

// ───────────────────────────── 启动 ─────────────────────────────
const game = new Game();
window.__game = game;
const bootMsg = document.getElementById('boot-msg');
const bootFill = document.getElementById('boot-fill');
game.init((p, text) => {
  if (bootFill) bootFill.style.width = Math.round(p * 100) + '%';
  if (bootMsg && text) bootMsg.textContent = text;
}).catch((e) => {
  console.error(e);
  if (bootMsg) bootMsg.textContent = '启动失败：' + (e && e.message ? e.message : e);
});
