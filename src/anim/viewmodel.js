// 第一人称视图模型：武器 + 双手 + 全部程序化动画。
//
// 渲染：独立的 viewModelScene + viewModelCamera（FOV 54），在主场景之后清深度再画，
// 所以武器永远不会穿进墙里；后处理链（泛光/调色）照常作用在它上面。
//
// 动画分层（每帧按顺序叠加）：
//   1. 姿态（每把武器一套基准持枪位置/角度）
//   2. 惯性晃动：鼠标转动的滞后（sway）、移动时的步伐晃动（bob）、呼吸、落地缓冲、跳跃
//   3. 后坐力：位置/旋转弹簧 + 枪机/套筒/扳机的机械动作
//   4. 主动作片段：切枪、换弹（分阶段）、投掷、检视、刀挥砍 —— 曲线驱动双手与零件
//   5. 握姿：每种握法给出「掌心法线 + 拇指轴向 + 前臂方向」，手的朝向解析求出；
//      前臂从显式给定的肘位指向腕部 —— 不用 IK 反推，否则肘会被推到臂长极限，
//      前臂变成一根横贯屏幕的直杆
//
// 所有过渡都经过弹簧或曲线，没有硬切。
import * as THREE from '#three';
import { Arm, ARM, setupArmMaterials } from './arm.js';
import { instantiateWeapon, weaponMaterials, setupWeaponMaterials } from './weaponModels.js';
import { Spring, Spring3 } from './springs.js';
import { ease } from './keyframe.js';
import { clamp, clamp01, damp, lerp, smoothstep, rand, DEG } from '../core/util.js';
import { makeMuzzleTexture } from '../gfx/textures.js';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ───────────────────────────── 持枪姿态表 ─────────────────────────────
// pos: 武器原点（握把）在相机空间的位置；rot: 欧拉角（度）x=俯仰 y=偏航 z=滚转
const POSES = {
  rifle: { pos: [0.105, -0.075, -0.44], rot: [0.5, 2.6, -1.6], bob: 1.0, inertia: 0.9 },
  sniper: { pos: [0.105, -0.07, -0.43], rot: [0.5, 2.4, -1.6], bob: 1.25, inertia: 1.2 },
  pistol: { pos: [0.095, -0.1, -0.64], rot: [0.5, 3.4, -2.6], bob: 0.75, inertia: 0.6 },
  knife: { pos: [0.13, -0.11, -0.4], rot: [-8, 28, -28], bob: 1.3, inertia: 0.5 },
  grenade: { pos: [0.12, -0.115, -0.4], rot: [-6, 18, -12], bob: 1.1, inertia: 0.5 },
  c4: { pos: [0.02, -0.125, -0.42], rot: [18, 0, 0], bob: 0.8, inertia: 0.8 },
};
const SCOPED_POS = [0.0, -0.075, -0.2];
/** 切枪时双手的"藏在身下"位置（武器局部坐标）。 */
const HAND_FREE_V = { L: V(-0.16, -0.2, 0.05), R: V(0.1, -0.25, 0.12) };

const KIND_OF = { ak: 'rifle', m4: 'rifle', awp: 'sniper', glock: 'pistol', usp: 'pistol', deagle: 'pistol', knife: 'knife', he: 'grenade', flash: 'grenade', smoke: 'grenade', c4: 'c4' };

// ───────────────────────────── 握姿表 ─────────────────────────────
// 武器局部坐标：-Z 枪口方向，+Y 向上，+X 枪的右侧。
// 手部局部坐标（右手约定，左手 scale.x = -1 镜像）：
//   +Y 指尖方向   +Z 掌心法线（掌心朝向物体）   +X 拇指侧
// 握圆柱时圆柱轴 = 拇指轴 t，四指在指根处沿 y 伸出，再朝掌心法线 n 弯过去把物体抱住。
//
//   off  : 掌心中心相对锚点（gripR 握把 / gripL 护木）的偏移（米）。
//          = 物体半厚 + 掌厚/2（0.018），让掌面正好贴住物体表面
//   n    : 掌心法线
//   t    : 拇指轴向（右手 y = n × t，左手 y = t × n）
//   roll : 绕掌心法线再转的角度（弧度）—— 真实持枪四指是斜着绕过去的
//   curl : 四指弯曲量（1 = 握紧，≈238°）；index 食指（扣扳机）；thumb 拇指
//   bend : 腕部允许的最大弯曲（弧度），超过就把手掌沿掌面转向前臂
//   fore : 前臂方向（肘 → 腕），**相机空间** —— 肘在身体侧下方，前臂从画面外斜着进来。
//          不能定义在武器空间：枪身一倾斜（换弹/检视）前臂就被甩到画面上方或横贯屏幕
//   back : 上臂方向（肘 → 肩），相机空间 —— 把袖管送进画外
//   at   : 左手拉机柄 / 拉套筒时的目标点（相对 gripR）
const GRIPS = {
  rifle: {
    R: { off: V(0.034, -0.02, -0.006), n: V(-0.97, 0, -0.24).normalize(), t: V(0, 0.99, -0.14).normalize(), roll: 0, curl: 0.8, index: 0.22, thumb: 0.9, bend: 0.42, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.012, -0.042, 0), n: V(0.3, 0.95, 0).normalize(), t: V(0, 0, -1), roll: -0.35, curl: 0.74, thumb: 0.55, bend: 0.42, fore: V(0.62, 0.62, -0.48).normalize() },
    rack: { at: V(0.075, 0.085, -0.055), n: V(-0.25, -0.97, 0).normalize(), t: V(0, 0, -1), roll: 0, curl: 0.78, thumb: 0.5, fore: V(0.62, 0.62, -0.48).normalize() },
  },
  sniper: {
    R: { off: V(0.034, -0.02, -0.006), n: V(-0.97, 0, -0.24).normalize(), t: V(0, 0.99, -0.14).normalize(), roll: 0, curl: 0.8, index: 0.22, thumb: 0.9, bend: 0.42, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.012, -0.042, 0), n: V(0.3, 0.95, 0).normalize(), t: V(0, 0, -1), roll: -0.35, curl: 0.74, thumb: 0.55, bend: 0.42, fore: V(0.62, 0.62, -0.48).normalize() },
    rack: { at: V(0.09, 0.085, 0.02), n: V(-0.25, -0.97, 0).normalize(), t: V(0, 0, -1), roll: 0, curl: 0.78, thumb: 0.5, fore: V(0.62, 0.62, -0.48).normalize() },
  },
  pistol: {
    R: { off: V(0.033, -0.012, -0.004), n: V(-0.95, 0, -0.3).normalize(), t: V(0, 0.96, -0.28).normalize(), roll: 0, curl: 0.72, index: 0.22, thumb: 0.9, bend: 0.42, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.05, -0.006, 0.014), n: V(0.9, 0, -0.42).normalize(), t: V(0, 0.96, -0.28).normalize(), roll: 0.3, curl: 0.86, thumb: 0.3, bend: 0.42, fore: V(0.62, 0.62, -0.48).normalize() },
    rack: { at: V(0, 0.075, -0.04), n: V(0, -1, 0), t: V(0, 0, 1), roll: 0, curl: 0.6, thumb: 0.3, fore: V(0.62, 0.62, -0.48).normalize() },
  },
  knife: {
    R: { off: V(0.028, 0.017, 0), n: V(-1, 0, 0), t: V(0, 0, -1), roll: 0, curl: 0.95, index: 0.95, thumb: 0.85, bend: 0.52, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.16, -0.22, 0.1), n: V(0.2, 1, 0).normalize(), t: V(0, 0, -1), roll: -0.4, curl: 0.4, thumb: 0.4, bend: 0.52, fore: V(0.62, 0.62, -0.48).normalize() },
  },
  grenade: {
    R: { off: V(0.0465, 0, 0), n: V(-1, 0, 0), t: V(0, 1, 0), roll: 0, curl: 0.8, index: 0.8, thumb: 0.6, bend: 0.42, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.12, -0.2, 0.1), n: V(0.2, 1, 0).normalize(), t: V(0, 0, -1), roll: -0.4, curl: 0.5, thumb: 0.4, bend: 0.52, fore: V(0.62, 0.62, -0.48).normalize() },
  },
  c4: {
    R: { off: V(0.098, -0.01, 0), n: V(-1, 0, 0), t: V(0, 0, -1), roll: 0, curl: 0.62, index: 0.62, thumb: 0.4, bend: 0.42, fore: V(-0.66, 0.52, -0.54).normalize() },
    L: { off: V(-0.098, -0.01, 0), n: V(1, 0, 0), t: V(0, 0, -1), roll: 0, curl: 0.62, thumb: 0.4, bend: 0.42, fore: V(0.62, 0.62, -0.48).normalize() },
  },
};
/** 抓弹匣时左手的手型：掌心朝上托住弹匣底。 */
const MAG_FRAME = { n: V(0.25, 0.97, 0).normalize(), t: V(0, 0, -1), roll: -0.5, fore: V(0.62, 0.62, -0.48).normalize() };
/** 摸腰间取弹匣时左手的手型：手臂往身下伸。 */
const BELT_FRAME = { n: V(0.3, 0.95, 0).normalize(), t: V(0, 0, -1), roll: -0.5, fore: V(0.36, 0.78, -0.51).normalize() };
const BELT_AT = V(-0.2, -0.38, 0.25);
/**
 * 肘到腕的距离。前臂网格长度固定（ARM.fore），肘必须落在画外 ——
 * 缩短这个距离会让袖管末端伸出肘之外，手和袖子之间断开。
 * 让肘出画靠的是 fore 的 y 分量（前臂更陡），不是缩短臂长。
 */
const FORE_VISIBLE = { R: ARM.fore, L: ARM.fore };
/**
 * 上臂方向（肘 → 肩），相机空间固定。
 * 肩在身体两侧、眼睛下方：x 向外、y 向下、z 略靠后。
 * 注意 back 是在相机空间给的，不能再乘枪身旋转 —— 枪一倾斜肩就跟着跑。
 */
const BACK_DIR = { R: V(0.55, -0.62, 0.56).normalize(), L: V(-0.5, -0.72, 0.48).normalize() };

export class ViewModel {
  /** @param {{R: object}} o  R = Renderer（提供 viewModelScene / viewModelCamera） */
  constructor(o) {
    this.R = o.R;
    const R = o.R;
    this.scene = R.viewModelScene;
    this.camera = R.viewModelCamera;

    // 视图模型自己的光照：环境贴图（与主场景同一个）+ 跟随世界太阳方向的主光 + 补光。
    // 主光方向每帧从主场景的太阳方向转到相机空间，这样转身时枪上的高光会跟着变。
    this.scene.environment = R.scene.environment;
    this.scene.environmentIntensity = 0.8;
    this.sun = new THREE.DirectionalLight(0xfff0da, 3.0);
    this.scene.add(this.sun, this.sun.target);
    this.fill = new THREE.DirectionalLight(0xffe8d0, 0.9);
    this.scene.add(this.fill, this.fill.target);
    this.flashLight = new THREE.PointLight(0xffc880, 0, 3.5, 2);
    this.scene.add(this.flashLight);
    this._sunWorld = (R.sunDirection || new THREE.Vector3(-0.4, 0.6, 0.5)).clone();

    setupArmMaterials(R);
    setupWeaponMaterials(R);

    this.root = new THREE.Group(); this.root.name = 'viewModel';
    this.camera.add(this.root);
    this.gunPivot = new THREE.Group(); this.gunPivot.name = 'gunPivot';
    this.root.add(this.gunPivot);

    this.models = {};
    this.currentId = null;
    this.model = null;
    this.kind = 'rifle';
    this.pose = POSES.rifle;

    // 手臂：肘位由握姿表显式给定（GRIPS.*.fore），上臂只负责把袖管送进画外
    this.armR = new Arm({ side: 'R', bare: false });
    this.armL = new Arm({ side: 'L', bare: false });
    this.root.add(this.armR.root, this.armL.root);

    // 枪口焰
    const mtex = makeMuzzleTexture();
    const mk = (size, color, op) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({
        map: mtex, color, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false,
      }));
      m.visible = false; m.renderOrder = 20; m.frustumCulled = false;
      return m;
    };
    this.muzzleCore = mk(0.16, 0xfff2d0, 1);
    this.muzzleOuter = mk(0.34, 0xff9a40, 0.8);
    this.muzzleSide = mk(0.24, 0xffb060, 0.7);
    this.gunPivot.add(this.muzzleCore, this.muzzleOuter, this.muzzleSide);
    this.muzzleT = 0; this.muzzleRot = 0; this.muzzleScale = 1;

    // 弹壳
    this.casings = [];
    const cg = new THREE.CylinderGeometry(0.0055, 0.0055, 0.026, 8);
    cg.rotateX(Math.PI / 2);
    const cm = weaponMaterials().brass;
    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(cg, cm);
      m.visible = false; m.frustumCulled = false;
      this.root.add(m);
      this.casings.push({ mesh: m, vel: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0, active: false });
    }
    this.casingHead = 0;

    // ── 状态 ──
    this.time = 0;
    this.sway = { yaw: new Spring(110, 13), pitch: new Spring(110, 13), roll: new Spring(90, 11) };
    this.swayPos = new Spring3(140, 15);
    this.recoilPos = new Spring3(260, 20);
    this.recoilRot = { x: new Spring(230, 17), y: new Spring(200, 16), z: new Spring(180, 15) };
    this.land = new Spring(160, 14);
    this.jump = new Spring(140, 13);
    this.boltKick = new Spring(900, 38);
    this.trigger = 0;
    this.bobAmt = 0;
    this.breath = rand(0, 100);
    this.moveLag = new THREE.Vector3();
    this.clipName = null; this.clipT = 0; this.clipDur = 0.6;
    this.inspectT = 0; this.inspectDur = 3.2;
    this.knifeSwingT = 0; this.knifeHeavy = false; this.knifeDur = 0;
    this.throwT = 0;
    this.lastWeapon = null;
    this.lookDX = 0; this.lookDY = 0;
    this.visible = true;
    this.scoped = 0;
    this._landArmed = true; this._jumpArmed = true;
    this._boltCasing = false;

    // ── 握姿工作变量（实例向量：不能和 _solveArm/_placeHand 共用临时向量）──
    this._rW = new THREE.Vector3(); this._lW = new THREE.Vector3();
    this._lAt = new THREE.Vector3();
    this._hy = new THREE.Vector3(); this._hx = new THREE.Vector3();
    this._ht1 = new THREE.Vector3(); this._ht2 = new THREE.Vector3();
    this._hu = new THREE.Vector3(); this._hu2 = new THREE.Vector3();
    this._hp = new THREE.Vector3(); this._hq = new THREE.Vector3();
    this._elbow = new THREE.Vector3(); this._sh = new THREE.Vector3(); this._fore = new THREE.Vector3();
    const mkFrame = () => ({
      n: new THREE.Vector3(0, 1, 0), t: new THREE.Vector3(0, 0, -1), off: new THREE.Vector3(),
      fore: new THREE.Vector3(0, 0, -1), back: new THREE.Vector3(0, -1, 0), roll: 0, curl: 0.8, bend: 1.0,
    });
    this._frame = mkFrame(); this._frame2 = mkFrame();
    this._clipOut = {
      pos: [0, 0, 0], rot: [0, 0, 0], rFree: 0, lFree: 0, lMag: 0, lBelt: 0, lRack: 0, lSlap: 0,
      magOff: [0, 0, 0], magVis: 1, bolt: 0, tilt: 0, rTarget: [0, 0, 0],
    };
    this._inspOut = { pos: [0, 0, 0], rot: [0, 0, 0] };
    this._knifeOut = { pos: [0, 0, 0], rot: [0, 0, 0] };
    this._thrOut = { pos: [0, 0, 0], rot: [0, 0, 0] };
  }

  // ───────────────────────────── 武器 ─────────────────────────────
  _ensureModel(id) {
    if (!this.models[id]) {
      const m = instantiateWeapon(id);
      m.group.visible = false;
      this.gunPivot.add(m.group);
      this.models[id] = m;
    }
    return this.models[id];
  }

  setWeapon(id) {
    if (id === this.currentId) return;
    if (this.model) this.model.group.visible = false;
    const model = (this.model = this._ensureModel(id));
    model.group.visible = true;
    if (!model._fpHidden) {
      model._fpHidden = true;
      model.group.traverse((o) => {
        // 枪托在第一人称里位于相机后方/画面外，隐藏它避免挡住右下角
        if (o.name === 'ak:stock' || o.name === 'm4:stock' || o.name === 'm4:stockgeo') o.visible = false;
      });
    }
    this.currentId = id;
    this.kind = KIND_OF[id] || 'pistol';
    this.pose = POSES[this.kind];
    // 枪口焰挂到枪口锚点
    const a = model.anchors.muzzle;
    if (a) a.add(this.muzzleCore, this.muzzleOuter, this.muzzleSide);
    // 记录零件的静止位置（只记一次）
    for (const k in model.parts) {
      const p = model.parts[k];
      if (!p.userData.rest) p.userData.rest = p.position.clone();
    }
    this._playClip('draw');
  }

  _playClip(name, duration) {
    this.clipName = name;
    this.clipT = 0;
    const w = this.lastWeapon;
    if (duration) this.clipDur = duration;
    else if (name === 'draw') this.clipDur = w ? Math.max(0.35, w.def.drawTime) : 0.6;
    else if (name === 'reload') this.clipDur = w ? w.def.reloadTime : 2.2;
    else this.clipDur = 0.6;
  }

  // ───────────────────────────── 外部事件 ─────────────────────────────
  /** 玩家开了一枪。 */
  onFire() {
    const id = this.currentId;
    const k = id === 'awp' ? 2.6 : id === 'ak' ? 1.25 : this.kind === 'pistol' ? 1.0 : 1.0;
    this.recoilPos.kick(rand(-0.02, 0.02) * k, rand(0.05, 0.11) * k, 0.9 * k);
    this.recoilRot.x.kick(1.6 * k);
    this.recoilRot.y.kick(rand(-0.9, 0.9) * k);
    this.recoilRot.z.kick(rand(-1.6, 1.6) * k);
    this.boltKick.kick(26);
    this.trigger = 1;
    this.muzzleT = 0.055;
    this.muzzleRot = rand(0, Math.PI * 2);
    this.muzzleScale = rand(0.85, 1.25);
    this.flashLight.intensity = 3.5 * k;
    if (this.kind !== 'sniper') this._spawnCasing();
  }
  onKnife(heavy) { this.knifeSwingT = 0; this.knifeHeavy = !!heavy; this.knifeDur = heavy ? 0.55 : 0.36; }
  onThrow() { this.throwT = 0; }
  inspect() { if (!this.clipName) { this.inspectT = 0.0001; } }

  _spawnCasing() {
    const c = this.casings[this.casingHead];
    this.casingHead = (this.casingHead + 1) % this.casings.length;
    const a = this.model.anchors.eject;
    if (!a) return;
    this.root.updateWorldMatrix(true, false);
    this.gunPivot.updateWorldMatrix(true, true);
    a.getWorldPosition(_v);
    this.root.worldToLocal(_v);
    c.mesh.position.copy(_v);
    c.mesh.visible = true; c.active = true; c.life = 0.9;
    c.vel.set(rand(0.9, 1.5), rand(1.2, 1.9), rand(0.2, 0.7));
    c.spin.set(rand(-25, 25), rand(-25, 25), rand(-25, 25));
  }

  // ───────────────────────────── 每帧 ─────────────────────────────
  /**
   * @param {number} dt
   * @param {object} actor 玩家 Actor
   * @param {{lookDX:number, lookDY:number}} [look] 本帧鼠标增量（弧度）
   */
  update(dt, actor, look) {
    this.time += dt;
    const w = actor.active, def = w.def;
    if (w !== this.lastWeapon) { this.lastWeapon = w; this.setWeapon(def.id); }
    if (look) { this.lookDX = look.lookDX || 0; this.lookDY = look.lookDY || 0; }
    const kind = this.kind;
    const pose = this.pose;

    // ── 1. 主动作触发 ──
    if (w.drawT > 0 && this.clipName !== 'draw') this._playClip('draw');
    if (w.reloadT > 0 && this.clipName !== 'reload') this._playClip('reload');
    if (kind === 'sniper' && w.boltT > 0 && !this.clipName) this._playClip('bolt', w.boltT);
    if (this.clipName) {
      this.clipT += dt;
      if (this.clipT >= this.clipDur) { this.clipName = null; this.clipT = 0; }
    }
    if (this.inspectT > 0) { this.inspectT += dt; if (this.inspectT >= this.inspectDur) this.inspectT = 0; }
    if (this.knifeDur > 0) { this.knifeSwingT += dt; if (this.knifeSwingT >= this.knifeDur) { this.knifeSwingT = 0; this.knifeDur = 0; } }
    if (this.throwT > 0) { this.throwT += dt; if (this.throwT > 0.6) this.throwT = 0; }

    // ── 2. 惯性 ──
    const scoped = (this.scoped = w.zoom || 0);
    const swMul = lerp(1, 0.25, scoped);
    this.sway.yaw.target = clamp(-this.lookDX * 2.2, -0.07, 0.07);
    this.sway.pitch.target = clamp(-this.lookDY * 2.2, -0.06, 0.06);
    this.sway.roll.target = clamp(this.lookDX * 2.6, -0.08, 0.08);
    this.sway.yaw.update(dt); this.sway.pitch.update(dt); this.sway.roll.update(dt);
    this.swayPos.setTarget(clamp(-this.lookDX * 0.5, -0.02, 0.02), clamp(this.lookDY * 0.5, -0.02, 0.02), 0);
    this.swayPos.update(dt);

    // 步伐：与 Actor 的步态相位同步（每步一次上下 + 左右各一次）
    const moving = actor.grounded ? clamp(actor.speed2D / 4.5, 0, 1.2) : 0;
    this.bobAmt = damp(this.bobAmt, moving, 9, dt);
    const ph = actor.stepPhase;
    const bobK = pose.bob * this.bobAmt * swMul;
    const bobX = Math.sin(ph) * 0.011 * bobK;
    const bobY = -Math.abs(Math.cos(ph)) * 0.012 * bobK + 0.004 * bobK;
    const bobR = Math.sin(ph) * 0.014 * bobK;
    const bobP = Math.cos(ph * 2) * 0.006 * bobK;

    // 呼吸
    const br = Math.sin(this.time * 1.35 + this.breath) * (1 - this.bobAmt * 0.6) * swMul;
    const brX = Math.sin(this.time * 0.62 + this.breath * 1.7) * 0.0022;
    const brY = br * 0.0032;
    const brR = br * 0.006;

    // 惯性：加减速时枪滞后
    const sy = Math.sin(actor.yaw), cy = Math.cos(actor.yaw);
    const localVX = actor.vel.x * cy - actor.vel.z * sy, localVZ = actor.vel.x * sy + actor.vel.z * cy;
    this.moveLag.x = damp(this.moveLag.x, clamp(-localVX * 0.0045, -0.022, 0.022) * pose.inertia, 7, dt);
    this.moveLag.z = damp(this.moveLag.z, clamp(localVZ * 0.0045, -0.022, 0.022) * pose.inertia, 7, dt);
    this.moveLag.y = damp(this.moveLag.y, clamp(-actor.vel.y * 0.006, -0.03, 0.03), 9, dt);

    // 落地/起跳（用边沿触发，避免每帧重复踢）
    if (actor.landT > 0.2) { if (this._landArmed) { this.land.kick(-2.2 * actor.landStrength); this._landArmed = false; } } else this._landArmed = true;
    if (actor.jumpT > 0.2) { if (this._jumpArmed) { this.jump.kick(1.4); this._jumpArmed = false; } } else this._jumpArmed = true;
    this.land.update(dt); this.jump.update(dt);

    // ── 3. 后坐力 ──
    this.recoilPos.update(dt);
    this.recoilRot.x.update(dt); this.recoilRot.y.update(dt); this.recoilRot.z.update(dt);
    this.boltKick.update(dt);
    this.trigger = damp(this.trigger, 0, 28, dt);
    if (this.muzzleT > 0) this.muzzleT -= dt;
    this.flashLight.intensity = damp(this.flashLight.intensity, 0, 30, dt);

    // ── 4. 曲线 ──
    const C = this._clipValues();
    const insp = this._inspectValues();
    const knife = this._knifeValues();
    const thr = this._throwValues();

    // ── 5. 组装 ──
    const base = pose.pos, rot = pose.rot;
    const sp = 1 - scoped;
    let px = lerp(base[0], SCOPED_POS[0], scoped);
    let py = lerp(base[1], SCOPED_POS[1], scoped);
    let pz = lerp(base[2], SCOPED_POS[2], scoped);
    let rx = lerp(rot[0] * DEG, 0, scoped);
    let ry = rot[1] * DEG * sp;
    let rz = rot[2] * DEG * sp;

    px += bobX + brX + this.swayPos.x.x + this.moveLag.x + C.pos[0] + insp.pos[0] + knife.pos[0] + thr.pos[0];
    py += bobY + brY + this.swayPos.y.x + this.moveLag.y + this.land.x * 0.035 + this.jump.x * 0.02 + C.pos[1] + insp.pos[1] + knife.pos[1] + thr.pos[1];
    pz += this.moveLag.z + C.pos[2] + insp.pos[2] + knife.pos[2] + thr.pos[2];
    // 后坐：枪身后退（+z 朝向相机）+ 轻微上抬 + 左右抖
    px += this.recoilPos.x.x * 0.012;
    py += this.recoilPos.y.x * 0.012;
    pz += this.recoilPos.z.x * 0.012;
    rx += this.recoilRot.x.x * 0.028 + this.recoilPos.z.x * 0.012 + this.sway.pitch.x * 0.6 + bobP + C.rot[0] + insp.rot[0] + knife.rot[0] + thr.rot[0];
    ry += this.recoilRot.y.x * 0.022 + this.sway.yaw.x * 0.7 + C.rot[1] + insp.rot[1] + knife.rot[1] + thr.rot[1];
    rz += this.recoilRot.z.x * 0.02 + this.sway.roll.x + bobR + brR + this.land.x * 0.05 + C.rot[2] + insp.rot[2] + knife.rot[2] + thr.rot[2];

    this.gunPivot.position.set(px, py, pz);
    this.gunPivot.rotation.set(rx, ry, rz, 'YXZ');

    this._updateParts(w, C);
    this._updateHands(C);
    this._updateMuzzle();
    this._updateCasings(dt);
    this._updateLights(actor);
    this.root.visible = this.visible;
  }

  /** 把世界太阳方向转到相机空间，让枪身受光与场景一致。 */
  _updateLights(actor) {
    const cam = this.R.camera;
    _q.copy(cam.quaternion).invert();
    _v.copy(this._sunWorld).applyQuaternion(_q);
    // 相机空间：-Z 是前。太阳方向是"指向太阳"的向量；主光从太阳照向物体 → 光源位置取该方向
    this.sun.position.set(_v.x * 4, _v.y * 4, _v.z * 4);
    this.sun.target.position.set(0, 0, -0.3);
    this.fill.position.set(-_v.x * 2 + 0.6, 0.4, 1.2);
    this.fill.target.position.set(0, -0.1, -0.3);
    // 室内/阴影里：按环境亮度衰减主光（用玩家所在位置做一次粗略判断：头顶有遮挡则变暗）
    const lit = this._sunVisible !== undefined ? this._sunVisible : 1;
    this.sun.intensity = 3.0 * lit;
  }

  // ───────────────────────────── 曲线 ─────────────────────────────
  _clipValues() {
    const out = this._clipOut;
    out.pos[0] = out.pos[1] = out.pos[2] = 0;
    out.rot[0] = out.rot[1] = out.rot[2] = 0;
    out.rFree = 0; out.lFree = 0; out.lMag = 0; out.lBelt = 0; out.lRack = 0; out.lSlap = 0;
    out.magOff[0] = out.magOff[1] = out.magOff[2] = 0; out.magVis = 1; out.bolt = 0; out.tilt = 0;
    out.rTarget[0] = out.rTarget[1] = out.rTarget[2] = 0;
    if (!this.clipName) return out;
    const u = clamp01(this.clipT / this.clipDur);

    if (this.clipName === 'draw') {
      const a = ease.outBack(clamp01(u * 1.2));
      const b = 1 - a;
      out.pos[0] = 0.06 * b; out.pos[1] = -0.22 * b; out.pos[2] = 0.12 * b;
      out.rot[0] = -0.8 * b; out.rot[1] = 0.5 * b; out.rot[2] = 0.6 * b;
      out.rFree = clamp01(1 - u * 3);
      out.lFree = clamp01(1 - u * 2.2);
    } else if (this.clipName === 'reload') {
      this._reloadCurve(u, out);
    } else if (this.clipName === 'bolt') {
      const up = smoothstep(0.05, 0.22, u) * (1 - smoothstep(0.78, 0.95, u));
      const back = smoothstep(0.22, 0.45, u) * (1 - smoothstep(0.55, 0.75, u));
      out.rot[2] = -0.3 * up; out.rot[0] = 0.1 * up; out.pos[1] = -0.02 * up; out.pos[0] = -0.015 * up;
      out.bolt = back;
      out.rFree = smoothstep(0.05, 0.2, u) * (1 - smoothstep(0.8, 0.98, u));
      out.rTarget[0] = 0.05 * back; out.rTarget[2] = 0.09 * back; out.rTarget[1] = 0.03 * up;
      if (u > 0.4 && u < 0.5) { if (!this._boltCasing) { this._boltCasing = true; this._spawnCasing(); } } else this._boltCasing = false;
    }
    return out;
  }

  _reloadCurve(u, out) {
    const pistol = this.kind === 'pistol';
    const S = pistol
      ? { tilt: [0.0, 0.12], magOut: [0.12, 0.26], fetch: [0.26, 0.5], magIn: [0.5, 0.64], slap: [0.64, 0.72], rack: [0.74, 0.9], back: [0.9, 1.0] }
      : { tilt: [0.0, 0.1], magOut: [0.1, 0.24], fetch: [0.24, 0.46], magIn: [0.46, 0.6], slap: [0.6, 0.67], rack: [0.7, 0.88], back: [0.88, 1.0] };
    const seg = (a, b) => clamp01((u - a) / (b - a));
    const tilt = ease.inOutCubic(seg(S.tilt[0], S.tilt[1])) * (1 - ease.inOutCubic(seg(S.back[0], S.back[1])));
    out.tilt = tilt;
    // 侧倾露出弹匣井（左手要够得到），枪口微压；幅度收在 CS 的实际手感内
    out.rot[2] = 0.36 * tilt; out.rot[0] = 0.12 * tilt; out.rot[1] = 0.16 * tilt;
    out.pos[0] = -0.03 * tilt; out.pos[1] = 0.012 * tilt; out.pos[2] = 0.02 * tilt;
    // 弹匣：拔出 → 离开 → 新弹匣插入
    const mOut = ease.inCubic(seg(S.magOut[0], S.magOut[1]));
    const mIn = ease.outCubic(seg(S.magIn[0], S.magIn[1]));
    const m = mOut * (1 - mIn);
    out.magOff[1] = -0.26 * m; out.magOff[2] = 0.05 * m;
    out.magVis = u < S.fetch[0] + 0.02 || u > S.fetch[1] - 0.04 ? 1 : 0;
    const bump = Math.sin(seg(S.magIn[0] + 0.06, S.magIn[1]) * Math.PI);
    out.pos[1] += 0.012 * bump;
    const slap = Math.sin(seg(S.slap[0], S.slap[1]) * Math.PI);
    out.pos[1] += 0.008 * slap; out.rot[0] -= 0.03 * slap;
    const rack = seg(S.rack[0], S.rack[1]);
    const rackBack = Math.sin(clamp01(rack * 2) * Math.PI * 0.5) * (1 - smoothstep(0.55, 0.9, rack));
    out.bolt = rackBack;
    out.rot[0] += 0.06 * rackBack; out.pos[2] += 0.012 * rackBack;
    // 左手：护木 → 弹匣井 → 腰间 → 弹匣井 → 拍 → 机柄 → 护木
    const toMag = ease.inOutCubic(seg(S.tilt[0] + 0.02, S.magOut[0]));
    const toBelt = ease.inOutCubic(seg(S.magOut[1] - 0.02, S.fetch[0] + 0.1)) * (1 - ease.inOutCubic(seg(S.fetch[1] - 0.12, S.magIn[0] + 0.02)));
    // 拉机柄必须在 back 段开始前回到护木，否则左手会一直挂在机柄上直到换弹结束
    const toRack = ease.inOutCubic(seg(S.rack[0] - 0.06, S.rack[0] + 0.04)) * (1 - ease.inOutCubic(seg(S.rack[1] - 0.04, S.back[0] + 0.06)));
    out.lMag = toMag * (1 - toBelt) * (1 - toRack);
    out.lBelt = toBelt;
    out.lRack = toRack;
    out.lSlap = slap;
    return out;
  }

  _inspectValues() {
    const out = this._inspOut;
    out.pos[0] = out.pos[1] = out.pos[2] = 0; out.rot[0] = out.rot[1] = out.rot[2] = 0;
    if (!(this.inspectT > 0)) return out;
    const u = clamp01(this.inspectT / this.inspectDur);
    const a = ease.inOutCubic(clamp01(u / 0.18)) * (1 - ease.inOutCubic(clamp01((u - 0.82) / 0.18)));
    const turn = ease.inOutCubic(clamp01((u - 0.18) / 0.3)) * (1 - ease.inOutCubic(clamp01((u - 0.52) / 0.3)));
    out.pos[0] = -0.035 * a; out.pos[1] = 0.035 * a; out.pos[2] = 0.05 * a;
    out.rot[1] = 0.34 * a - 0.42 * turn;
    out.rot[2] = -0.36 * a + 0.26 * turn;
    out.rot[0] = 0.12 * a;
    return out;
  }

  _knifeValues() {
    const out = this._knifeOut;
    out.pos[0] = out.pos[1] = out.pos[2] = 0; out.rot[0] = out.rot[1] = out.rot[2] = 0;
    if (!(this.knifeDur > 0)) return out;
    const u = clamp01(this.knifeSwingT / this.knifeDur);
    const wind = ease.outQuad(clamp01(u / 0.28));
    const strike = ease.inCubic(clamp01((u - 0.28) / 0.22));
    const rec = ease.inOutCubic(clamp01((u - 0.6) / 0.4));
    const s = wind * (1 - strike), k = strike * (1 - rec);
    if (this.knifeHeavy) {
      out.pos[0] = 0.06 * s - 0.2 * k; out.pos[1] = 0.05 * s - 0.02 * k; out.pos[2] = 0.06 * s - 0.16 * k;
      out.rot[0] = -0.5 * s + 0.5 * k; out.rot[1] = -0.3 * s + 1.0 * k; out.rot[2] = 0.4 * s - 1.0 * k;
    } else {
      out.pos[0] = 0.05 * s - 0.18 * k; out.pos[1] = 0.02 * s - 0.03 * k; out.pos[2] = 0.05 * s - 0.1 * k;
      out.rot[0] = -0.3 * s + 0.2 * k; out.rot[1] = -0.5 * s + 0.9 * k; out.rot[2] = 0.5 * s - 0.9 * k;
    }
    return out;
  }

  _throwValues() {
    const out = this._thrOut;
    out.pos[0] = out.pos[1] = out.pos[2] = 0; out.rot[0] = out.rot[1] = out.rot[2] = 0;
    if (!(this.throwT > 0)) return out;
    const u = clamp01(this.throwT / 0.6);
    const wind = ease.outQuad(clamp01(u / 0.4));
    const rel = ease.inCubic(clamp01((u - 0.36) / 0.2));
    const rec = ease.inOutCubic(clamp01((u - 0.62) / 0.38));
    const s = wind * (1 - rel), k = rel * (1 - rec);
    out.pos[0] = 0.03 * s - 0.06 * k; out.pos[1] = 0.06 * s + 0.05 * k; out.pos[2] = 0.16 * s - 0.3 * k;
    out.rot[0] = 0.5 * s - 1.1 * k; out.rot[1] = -0.2 * s + 0.3 * k;
    out.rot[2] = 0.2 * s - 0.3 * k;
    return out;
  }

  // ───────────────────────────── 零件 ─────────────────────────────
  _updateParts(w, C) {
    const p = this.model.parts;
    if (!p) return;
    const kick = clamp(this.boltKick.x * 0.0016, 0, 0.05);
    const rest = (o) => o.userData.rest || o.position;
    if (p.trigger) p.trigger.rotation.x = -this.trigger * 0.35;
    if (p.bolt) {
      const r = rest(p.bolt);
      p.bolt.position.z = r.z + (this.kind === 'pistol' ? 0 : kick + (C.bolt || 0) * (this.kind === 'sniper' ? 0.085 : 0.07));
    }
    if (p.slide) {
      const r = rest(p.slide);
      p.slide.position.z = r.z + kick * 1.4 + (C.bolt || 0) * 0.04;
      if (w.mag === 0 && w.reloadT <= 0) p.slide.position.z = r.z + 0.035; // 空仓挂机
    }
    if (p.mag) {
      const r = rest(p.mag);
      const isPistol = this.kind === 'pistol';
      p.mag.position.set(r.x + C.magOff[0], r.y + C.magOff[1] * (isPistol ? 0.75 : 1), r.z + C.magOff[2] * (isPistol ? 0.5 : 1) + (isPistol && C.magOff[1] !== 0 ? 0.02 : 0));
      p.mag.visible = C.magVis > 0.5;
    }
    if (p.ring) p.ring.visible = !(this.throwT > 0.12);
  }

  // ───────────────────────────── 手 ─────────────────────────────
  // 握姿是解析式的：每种握法给出「掌心法线 n + 拇指轴 t + 绕法线的 roll」，
  // 整只手的朝向由此唯一确定；肘位由 fore 给定，前臂从肘指向腕。
  // 过渡（换弹/拉机柄/切枪）在武器局部坐标里对 n / t / off / fore 做插值，
  // 所以任何时刻都是合法的握姿，不会出现手指穿过握把的中间态。
  _updateHands(C) {
    const a = this.model.anchors, kind = this.kind;
    const G = GRIPS[kind] || GRIPS.rifle;
    const gripR = a.gripR ? a.gripR.position : _v4.set(0, -0.06, 0.02);
    const gripL = a.gripL ? a.gripL.position : _v3.set(0, 0, -0.3);
    const magwell = a.magwell ? a.magwell.position : _v.set(0, -0.03, -0.1);
    const F = this._frame, F2 = this._frame2;

    // ── 右手：握把 ──
    F.n.copy(G.R.n); F.t.copy(G.R.t); F.fore.copy(G.R.fore); F.back.copy(BACK_DIR.R);
    F.off.copy(G.R.off).add(_v.set(C.rTarget[0], C.rTarget[1], C.rTarget[2]));
    F.roll = G.R.roll; F.bend = G.R.bend; F.curl = G.R.curl;
    if (C.rFree > 0) {
      F.off.lerp(_v.copy(HAND_FREE_V.R).sub(gripR), C.rFree);
      F.curl = lerp(G.R.curl, 0.35, C.rFree);
    }

    // ── 左手：护木 → 弹匣井 → 腰间 → 弹匣井 → 拉机柄 → 护木 ──
    const L = G.L, rack = G.rack || L;
    F2.n.copy(L.n); F2.t.copy(L.t); F2.fore.copy(L.fore); F2.back.copy(BACK_DIR.L);
    F2.roll = L.roll; F2.curl = L.curl; F2.bend = L.bend;
    const at = this._lAt.copy(gripL).add(L.off);
    if (C.lMag > 0) {
      // 弹匣：掌心朝上托着弹匣底往下拔 / 往上推
      // 弹匣底板下方一个掌厚处：直接跟弹匣零件的当前位移走（手枪弹匣短，同样适用）
      const drop = this.kind === 'pistol' ? 0.05 : 0.13;
      _v.copy(magwell); _v.y -= drop; _v.z += 0.01;
      _v.y += C.magOff[1] * (this.kind === 'pistol' ? 0.75 : 1);
      _v.z += C.magOff[2] * (this.kind === 'pistol' ? 0.5 : 1);
      at.lerp(_v, C.lMag);
      F2.n.lerp(MAG_FRAME.n, C.lMag).normalize(); F2.t.lerp(MAG_FRAME.t, C.lMag).normalize();
      F2.fore.lerp(MAG_FRAME.fore, C.lMag).normalize();
      F2.roll = lerp(L.roll, MAG_FRAME.roll, C.lMag);
      F2.curl = lerp(L.curl, 0.7, C.lMag);
    }
    if (C.lBelt > 0) {
      at.lerp(BELT_AT, C.lBelt);
      F2.n.lerp(BELT_FRAME.n, C.lBelt).normalize(); F2.t.lerp(BELT_FRAME.t, C.lBelt).normalize();
      F2.fore.lerp(BELT_FRAME.fore, C.lBelt).normalize();
      F2.curl = lerp(F2.curl, 0.5, C.lBelt);
    }
    if (C.lRack > 0) {
      // 拉机柄：食指中指钩住机柄往回拉（右手仍握握把）
      const sniper = kind === 'sniper';
      _v.copy(gripR).add(rack.at); _v.z += (C.bolt || 0) * (sniper ? 0.085 : 0.07);
      at.lerp(_v, C.lRack);
      F2.n.lerp(rack.n, C.lRack).normalize(); F2.t.lerp(rack.t, C.lRack).normalize();
      F2.fore.lerp(rack.fore, C.lRack).normalize();
      F2.roll = lerp(F2.roll, rack.roll, C.lRack);
      F2.curl = lerp(F2.curl, rack.curl, C.lRack);
    }
    if (C.lSlap > 0) at.y -= 0.03 * C.lSlap;
    if (C.lFree > 0) {
      at.lerp(HAND_FREE_V.L, C.lFree);
      F2.curl = lerp(F2.curl, 0.35, C.lFree);
    }

    // ── 武器局部 → root 空间 ──
    this.gunPivot.updateMatrix();
    const gq = this.gunPivot.quaternion;
    const rWorld = this._rW.copy(gripR).add(F.off).applyMatrix4(this.gunPivot.matrix);
    const lWorld = this._lW.copy(at).applyMatrix4(this.gunPivot.matrix);
    F.n.applyQuaternion(gq).normalize(); F.t.applyQuaternion(gq).normalize();
    F2.n.applyQuaternion(gq).normalize(); F2.t.applyQuaternion(gq).normalize();

    this._placeHand(this.armR, rWorld, F, 1);
    this._placeHand(this.armL, lWorld, F2, -1);

    // ── 手指 ──
    this.armR.setGrip(F.curl, 0, G.R.thumb ?? 0.8);
    if (kind !== 'knife') this.armR.setFinger('index', (G.R.index ?? G.R.curl) - this.trigger * 0.34);
    // 小指最短：握把底端又窄又斜，绕回来会嵌进握把 → 让它少弯一点
    if (kind === 'rifle' || kind === 'sniper' || kind === 'pistol') this.armR.addFinger('pinky', -0.3);
    const lt = lerp(L.thumb ?? 0.6, 0.5, Math.max(C.lMag, C.lRack));
    this.armL.setGrip(F2.curl, kind === 'pistol' ? -0.1 : 0.04, lt);
    // 托护木时食指贴护木右侧面会戳进去 → 食指单独伸直一点
    if ((kind === 'rifle' || kind === 'sniper') && C.lMag < 0.3 && C.lRack < 0.3) this.armL.addFinger('index', -0.28);
  }

  /**
   * 按握姿摆放一只手 + 手臂。
   *   手的朝向：+Y 指尖（n × t，再绕 n 转 roll），+Z 掌心法线，+X = y × n
   *   腕 = 掌根（掌心中心 − 指尖方向 × 掌长）
   *   肘 = 腕 − fore × 前臂长；肩 = 肘 + back × 上臂长
   * 肘位是给定的，所以前臂方向可控、腕部接近伸直；bend 只是保险：腕若要折得比它更狠，
   * 就把手掌沿掌面转回去（真实腕关节活动范围）。
   * @param {Arm} arm
   * @param {THREE.Vector3} palm 掌心中心（root 空间）
   * @param {{n:THREE.Vector3, t:THREE.Vector3, fore:THREE.Vector3, back:THREE.Vector3, roll:number, bend:number}} F
   * @param {number} side +1 右 / -1 左
   */
  _placeHand(arm, palm, F, side) {
    const PALM_LEN = 0.052;
    const n = F.n;
    const y = this._hy, x = this._hx, wrist = this._ht1, t2 = this._ht2;
    // 指尖方向：垂直于掌心法线与拇指轴；左右手手性相反
    y.crossVectors(n, F.t);
    if (side < 0) y.negate();
    y.normalize();
    x.crossVectors(y, n).normalize();
    if (F.roll !== 0) {
      // 绕掌心法线滚转：四指斜着绕过物体
      const c = Math.cos(F.roll), s = Math.sin(F.roll);
      t2.copy(y).multiplyScalar(c).addScaledVector(x, s);
      y.copy(t2).normalize();
      x.crossVectors(y, n).normalize();
    }

    // 腕 → 肘 → 肩
    wrist.copy(palm).addScaledVector(y, -PALM_LEN);
    const fl = side > 0 ? FORE_VISIBLE.R : FORE_VISIBLE.L;
    // 肘的方向直接给定（后、下、外），不再从指尖方向反推：
    // 四指横绕握把时指尖方向几乎纯朝前（y.z≈-0.97），垂直于 y 的平面里
    // z 方向没有自由度，从 y 反推会把肘锁到枪前方、进入画面。
    // 肘的方向从手型求解：腕→肘 = cos(bend)·y + sin(bend)·u，
    // u 在垂直于 y 的平面内，取"下 + 外"的投影 —— 弯折恒为 F.bend，肘恒在下方。
    // （固定 ed 只对握把手成立：护木手实测弯折 72°、刀 79°，必须按手型算。）
    const u = this._hu.set(side * 0.35, -0.9, 0.0);
    u.addScaledVector(y, -u.dot(y));
    const ul = u.length();
    const ed = this._hu2.copy(y).multiplyScalar(Math.cos(F.bend));
    if (ul > 1e-4) ed.addScaledVector(u.multiplyScalar(1 / ul), Math.sin(F.bend));
    ed.normalize();
    const e = this._elbow.copy(wrist).addScaledVector(ed, fl);

    const s0 = this._sh.copy(e).addScaledVector(F.back, ARM.upper);
    arm.shoulder.position.copy(s0);
    _v.copy(e).sub(s0).normalize();
    arm.upper.quaternion.setFromUnitVectors(UP, _v);
    _v5.copy(wrist).sub(e).normalize();
    _q2.copy(arm.upper.quaternion).invert();
    _v5.applyQuaternion(_q2);
    arm.fore.quaternion.setFromUnitVectors(UP, _v5);

    _m.makeBasis(x, y, n);
    _q3.setFromRotationMatrix(_m);
    _q.copy(arm.upper.quaternion).multiply(arm.fore.quaternion).invert();
    arm.wrist.quaternion.copy(_q).multiply(_q3);
  }

  // ───────────────────────────── 枪口焰/弹壳 ─────────────────────────────
  _updateMuzzle() {
    const on = this.muzzleT > 0;
    this.muzzleCore.visible = this.muzzleOuter.visible = this.muzzleSide.visible = on;
    if (!on) return;
    const k = clamp01(this.muzzleT / 0.055);
    const s = this.muzzleScale * (0.6 + 0.4 * (1 - k));
    this.muzzleCore.scale.setScalar(s * 0.9);
    this.muzzleOuter.scale.setScalar(s * (0.8 + 0.5 * (1 - k)));
    this.muzzleSide.scale.setScalar(s * 0.9);
    this.muzzleCore.rotation.z = this.muzzleRot;
    this.muzzleOuter.rotation.z = this.muzzleRot + 0.6;
    this.muzzleSide.rotation.set(0, Math.PI / 2, this.muzzleRot);
    this.muzzleCore.material.opacity = k;
    this.muzzleOuter.material.opacity = k * 0.8;
    this.muzzleSide.material.opacity = k * 0.7;
    const a = this.model.anchors.muzzle;
    if (a) { a.getWorldPosition(_v); this.flashLight.position.copy(this.camera.worldToLocal(_v)); }
  }

  _updateCasings(dt) {
    for (const c of this.casings) {
      if (!c.active) continue;
      c.life -= dt;
      if (c.life <= 0) { c.active = false; c.mesh.visible = false; continue; }
      c.vel.y -= 9.8 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.spin.x * dt; c.mesh.rotation.y += c.spin.y * dt; c.mesh.rotation.z += c.spin.z * dt;
    }
  }

  setVisible(v) { this.visible = v; }
  dispose() { this.armR.dispose(); this.armL.dispose(); }
}

export { POSES, KIND_OF, GRIPS };
