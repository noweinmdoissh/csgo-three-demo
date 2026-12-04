// 弹簧：二阶临界阻尼振子。所有"有惯性"的动画都走它 —— 枪械后坐、落地缓冲、
// 身体起伏、受击抖动。解析积分，dt 再大也不发散。
export class Spring {
  /**
   * @param {number} stiffness 刚度 k（越大回正越快）
   * @param {number} damping   阻尼 c（2*sqrt(k) 为临界阻尼，< 该值会回弹过冲）
   */
  constructor(stiffness = 120, damping = 14, value = 0) {
    this.k = stiffness;
    this.c = damping;
    this.x = value;
    this.v = 0;
    this.target = value;
  }
  update(dt) {
    // 半隐式欧拉 + 子步，保证高刚度下稳定
    const steps = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = -this.k * (this.x - this.target) - this.c * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  kick(impulse) { this.v += impulse; }
  set(v) { this.x = v; this.v = 0; this.target = v; }
  get resting() { return Math.abs(this.x - this.target) < 1e-4 && Math.abs(this.v) < 1e-3; }
}

/** 三维位置弹簧。 */
export class Spring3 {
  constructor(stiffness = 120, damping = 14) {
    this.x = new Spring(stiffness, damping);
    this.y = new Spring(stiffness, damping);
    this.z = new Spring(stiffness, damping);
  }
  update(dt) { this.x.update(dt); this.y.update(dt); this.z.update(dt); return this; }
  kick(x, y, z) { this.x.kick(x); this.y.kick(y); this.z.kick(z); }
  setTarget(x, y, z) { this.x.target = x; this.y.target = y; this.z.target = z; }
  set(x, y, z) { this.x.set(x); this.y.set(y); this.z.set(z); }
  get vx() { return this.x.v; }
  get vy() { return this.y.v; }
  get vz() { return this.z.v; }
}

/** 欧拉角弹簧（绕 XYZ 的小角度旋转，单位弧度）。 */
export class SpringRot {
  constructor(stiffness = 120, damping = 14) {
    this.x = new Spring(stiffness, damping);
    this.y = new Spring(stiffness, damping);
    this.z = new Spring(stiffness, damping);
  }
  update(dt) { this.x.update(dt); this.y.update(dt); this.z.update(dt); return this; }
  kick(x, y, z) { this.x.kick(x); this.y.kick(y); this.z.kick(z); }
  setTarget(x, y, z) { this.x.target = x; this.y.target = y; this.z.target = z; }
  set(x, y, z) { this.x.set(x); this.y.set(y); this.z.set(z); }
}

/** 标量弹簧向量，批量更新。 */
export class SpringSet {
  constructor(spec) {
    // spec: { name: [k, c] }
    this.s = {};
    for (const k in spec) this.s[k] = new Spring(spec[k][0], spec[k][1]);
  }
  update(dt) { for (const k in this.s) this.s[k].update(dt); return this; }
  kick(name, impulse) { this.s[name].kick(impulse); }
  target(name, v) { this.s[name].target = v; }
  get(name) { return this.s[name].x; }
  vel(name) { return this.s[name].v; }
  set(name, v) { this.s[name].set(v); }
}
