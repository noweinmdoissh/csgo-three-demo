// 粒子系统：CPU 模拟 + InstancedMesh 渲染。
// 分类：烟尘(soft)、火花(spark)、碎屑(debris)、血雾(blood)、枪口烟(muzzle)。
// 每类一个 InstancedMesh（billboard quad），容量固定、循环复用，不产生垃圾。
import * as THREE from '#three';
import { makeSoftParticle } from './textures.js';
import { rand, randGauss, clamp01, lerp } from '../core/util.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _camQ = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _qz = new THREE.Quaternion();
const _axisZ = new THREE.Vector3(0, 0, 1);

class Pool {
  constructor(kind, cap, tex, opts) {
    this.kind = kind;
    this.cap = cap;
    this.alive = 0;
    this.head = 0;
    const n = cap;
    this.px = new Float32Array(n); this.py = new Float32Array(n); this.pz = new Float32Array(n);
    this.vx = new Float32Array(n); this.vy = new Float32Array(n); this.vz = new Float32Array(n);
    this.life = new Float32Array(n); this.maxLife = new Float32Array(n);
    this.size0 = new Float32Array(n); this.size1 = new Float32Array(n);
    this.rot = new Float32Array(n); this.spin = new Float32Array(n);
    this.r = new Float32Array(n); this.g = new Float32Array(n); this.b = new Float32Array(n);
    this.a0 = new Float32Array(n);
    this.grav = new Float32Array(n); this.drag = new Float32Array(n);
    this.bounce = new Float32Array(n);
    this.stretch = new Float32Array(n); // 0 = 圆形；>0 = 沿速度方向拉伸（火花）

    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: !opts.additive,
      fog: !opts.additive,
      side: THREE.DoubleSide,
    });
    // 预乘 alpha：实例颜色已经乘了透明度，纹理 alpha 只作为"遮挡系数"。
    // 这样不用 per-instance opacity 属性，透明淡出也正确。
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         diffuseColor.a *= texture2D( map, vMapUv ).a;`
      );
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.renderOrder = opts.renderOrder ?? 5;
    this.additive = !!opts.additive;
  }

  spawn() {
    const i = this.head;
    this.head = (this.head + 1) % this.cap;
    return i;
  }
}

export class Particles {
  constructor(scene, { scale = 1 } = {}) {
    this.scale = scale;
    const smoke = makeSoftParticle('smoke');
    const soft = makeSoftParticle('soft');
    this.pools = {
      smoke: new Pool('smoke', 220, smoke, { additive: false, renderOrder: 4 }),
      dust: new Pool('dust', 260, smoke, { additive: false, renderOrder: 4 }),
      spark: new Pool('spark', 200, soft, { additive: true, renderOrder: 6 }),
      blood: new Pool('blood', 120, soft, { additive: false, renderOrder: 5 }),
      muzzle: new Pool('muzzle', 60, soft, { additive: true, renderOrder: 7 }),
    };
    this.group = new THREE.Group();
    this.group.name = 'particles';
    for (const k in this.pools) this.group.add(this.pools[k].mesh);
    scene.add(this.group);
    this.floorY = 0;
  }

  _emit(pool, o) {
    const p = this.pools[pool];
    const i = p.spawn();
    p.px[i] = o.x; p.py[i] = o.y; p.pz[i] = o.z;
    p.vx[i] = o.vx || 0; p.vy[i] = o.vy || 0; p.vz[i] = o.vz || 0;
    p.maxLife[i] = p.life[i] = o.life ?? 1;
    p.size0[i] = o.size0 ?? 0.1; p.size1[i] = o.size1 ?? p.size0[i];
    p.rot[i] = o.rot ?? rand(0, Math.PI * 2); p.spin[i] = o.spin ?? 0;
    p.r[i] = o.r ?? 1; p.g[i] = o.g ?? 1; p.b[i] = o.b ?? 1;
    p.a0[i] = o.alpha ?? 1;
    p.grav[i] = o.gravity ?? 0; p.drag[i] = o.drag ?? 0;
    p.bounce[i] = o.bounce ?? 0;
    p.stretch[i] = o.stretch ?? 0;
  }

  /** 子弹击中表面：尘雾 + 碎屑 + 火花（金属表面火花多）。 */
  impact(pos, normal, { surface = 'sand', strength = 1 } = {}) {
    const s = this.scale * strength;
    const n = normal;
    const metal = surface === 'metal';
    const wood = surface === 'wood';
    // 尘雾
    const col = surface === 'wood' ? [0.62, 0.48, 0.32] : surface === 'metal' ? [0.55, 0.55, 0.55] : surface === 'stone' ? [0.74, 0.7, 0.62] : [0.8, 0.68, 0.48];
    const count = Math.max(1, Math.round((metal ? 2 : 5) * s));
    for (let i = 0; i < count; i++) {
      const sp = rand(0.6, 2.6);
      this._emit('dust', {
        x: pos.x + n.x * 0.03, y: pos.y + n.y * 0.03, z: pos.z + n.z * 0.03,
        vx: n.x * sp + randGauss() * 0.5, vy: n.y * sp + rand(0.2, 0.9), vz: n.z * sp + randGauss() * 0.5,
        life: rand(0.5, 1.2), size0: rand(0.08, 0.16), size1: rand(0.5, 1.1),
        r: col[0], g: col[1], b: col[2], alpha: rand(0.35, 0.6),
        gravity: -0.3, drag: 2.6, spin: rand(-1, 1),
      });
    }
    // 碎屑
    const dc = Math.round((metal ? 2 : 8) * s);
    for (let i = 0; i < dc; i++) {
      const sp = rand(2, 6.5);
      this._emit('dust', {
        x: pos.x + n.x * 0.02, y: pos.y + n.y * 0.02, z: pos.z + n.z * 0.02,
        vx: n.x * sp + randGauss() * 1.6, vy: n.y * sp + rand(0.5, 2.5), vz: n.z * sp + randGauss() * 1.6,
        life: rand(0.35, 0.8), size0: rand(0.025, 0.06), size1: rand(0.02, 0.05),
        r: col[0] * 0.75, g: col[1] * 0.75, b: col[2] * 0.75, alpha: 1,
        gravity: -9.8, drag: 0.4, bounce: 0.3,
      });
    }
    // 火花
    const sc = Math.round((metal ? 9 : wood ? 0 : 3) * s);
    for (let i = 0; i < sc; i++) {
      const sp = rand(3, 11);
      this._emit('spark', {
        x: pos.x + n.x * 0.02, y: pos.y + n.y * 0.02, z: pos.z + n.z * 0.02,
        vx: n.x * sp + randGauss() * 2.4, vy: n.y * sp + rand(0.5, 3), vz: n.z * sp + randGauss() * 2.4,
        life: rand(0.12, 0.4), size0: rand(0.02, 0.045), size1: 0.005,
        r: 1, g: rand(0.6, 0.85), b: rand(0.2, 0.4), alpha: 1,
        gravity: -9.8, drag: 0.6, bounce: 0.4, stretch: 0.035,
      });
    }
    // 瞬间闪光
    this._emit('muzzle', {
      x: pos.x + n.x * 0.04, y: pos.y + n.y * 0.04, z: pos.z + n.z * 0.04,
      life: 0.07, size0: 0.25, size1: 0.1, r: 1, g: 0.8, b: 0.5, alpha: 0.8,
    });
  }

  /** 血液飞溅（沿命中方向喷出）。 */
  blood(pos, dir, amount = 1) {
    const n = Math.max(2, Math.round(7 * amount * this.scale));
    for (let i = 0; i < n; i++) {
      const sp = rand(1.2, 4.2);
      this._emit('blood', {
        x: pos.x, y: pos.y, z: pos.z,
        vx: dir.x * sp + randGauss() * 0.9, vy: dir.y * sp + rand(0.2, 1.8), vz: dir.z * sp + randGauss() * 0.9,
        life: rand(0.3, 0.65), size0: rand(0.05, 0.13), size1: rand(0.02, 0.07),
        r: rand(0.35, 0.5), g: 0.01, b: 0.01, alpha: 0.95,
        gravity: -9.8, drag: 0.8,
      });
    }
    // 血雾
    this._emit('blood', {
      x: pos.x, y: pos.y, z: pos.z,
      vx: dir.x * 0.8, vy: 0.3, vz: dir.z * 0.8,
      life: 0.32, size0: 0.14, size1: 0.5, r: 0.45, g: 0.02, b: 0.02, alpha: 0.5, drag: 3,
    });
  }

  /** 枪口烟（开枪后缓慢上升）。 */
  muzzleSmoke(pos, dir, amount = 1) {
    const n = Math.max(1, Math.round(2 * amount * this.scale));
    for (let i = 0; i < n; i++) {
      this._emit('smoke', {
        x: pos.x + dir.x * 0.1, y: pos.y + dir.y * 0.1, z: pos.z + dir.z * 0.1,
        vx: dir.x * rand(0.6, 2.2) + randGauss() * 0.2, vy: dir.y * rand(0.6, 2) + rand(0.2, 0.5), vz: dir.z * rand(0.6, 2.2) + randGauss() * 0.2,
        life: rand(0.5, 1.1), size0: rand(0.05, 0.1), size1: rand(0.35, 0.7),
        r: 0.82, g: 0.82, b: 0.82, alpha: rand(0.12, 0.22),
        gravity: 0.35, drag: 3.2, spin: rand(-1.5, 1.5),
      });
    }
  }

  /** 脚下扬尘（跑步、急停、落地）。 */
  footDust(pos, amount = 1) {
    const n = Math.max(1, Math.round(2 * amount * this.scale));
    for (let i = 0; i < n; i++) {
      this._emit('dust', {
        x: pos.x + rand(-0.1, 0.1), y: pos.y + 0.03, z: pos.z + rand(-0.1, 0.1),
        vx: randGauss() * 0.4, vy: rand(0.15, 0.5), vz: randGauss() * 0.4,
        life: rand(0.6, 1.3), size0: rand(0.12, 0.2), size1: rand(0.5, 0.9),
        r: 0.8, g: 0.69, b: 0.5, alpha: rand(0.14, 0.26),
        gravity: -0.05, drag: 2.2, spin: rand(-0.8, 0.8),
      });
    }
  }

  /** 落地冲击：一圈尘土。 */
  landDust(pos, strength = 1) {
    const n = Math.round(10 * strength * this.scale);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.2, 0.2);
      const sp = rand(1.2, 2.6) * strength;
      this._emit('dust', {
        x: pos.x, y: pos.y + 0.04, z: pos.z,
        vx: Math.cos(a) * sp, vy: rand(0.1, 0.5), vz: Math.sin(a) * sp,
        life: rand(0.7, 1.4), size0: rand(0.15, 0.25), size1: rand(0.7, 1.3),
        r: 0.8, g: 0.69, b: 0.5, alpha: rand(0.2, 0.34),
        gravity: -0.1, drag: 2.4, spin: rand(-0.6, 0.6),
      });
    }
  }

  /** 手雷爆炸：闪光 + 火球 + 浓烟 + 火星 + 冲击尘环。 */
  explosion(pos, radius = 6) {
    const s = this.scale;
    this._emit('muzzle', { x: pos.x, y: pos.y + 0.4, z: pos.z, life: 0.16, size0: radius * 1.6, size1: radius * 0.8, r: 1, g: 0.9, b: 0.7, alpha: 1 });
    for (let i = 0; i < Math.round(14 * s); i++) {
      const a = rand(0, Math.PI * 2), e = rand(0, Math.PI / 2), sp = rand(2, 7);
      this._emit('muzzle', {
        x: pos.x, y: pos.y + 0.3, z: pos.z,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 1, vz: Math.sin(a) * Math.cos(e) * sp,
        life: rand(0.18, 0.42), size0: rand(0.6, 1.2), size1: rand(1.4, 2.4),
        r: 1, g: rand(0.45, 0.75), b: rand(0.1, 0.3), alpha: 0.9, drag: 4,
      });
    }
    for (let i = 0; i < Math.round(26 * s); i++) {
      const a = rand(0, Math.PI * 2), e = rand(0.05, Math.PI / 2), sp = rand(1.5, 6);
      const g = rand(0.18, 0.42);
      this._emit('smoke', {
        x: pos.x + Math.cos(a) * 0.3, y: pos.y + 0.3, z: pos.z + Math.sin(a) * 0.3,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp * 0.8 + 0.6, vz: Math.sin(a) * Math.cos(e) * sp,
        life: rand(1.8, 3.6), size0: rand(0.6, 1.2), size1: rand(2.4, 4.2),
        r: g, g: g * 0.95, b: g * 0.9, alpha: rand(0.45, 0.7),
        gravity: 0.25, drag: 1.6, spin: rand(-0.7, 0.7),
      });
    }
    for (let i = 0; i < Math.round(36 * s); i++) {
      const a = rand(0, Math.PI * 2), e = rand(0.1, Math.PI / 2), sp = rand(6, 20);
      this._emit('spark', {
        x: pos.x, y: pos.y + 0.3, z: pos.z,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp,
        life: rand(0.4, 1.0), size0: rand(0.03, 0.07), size1: 0.01,
        r: 1, g: rand(0.55, 0.85), b: rand(0.15, 0.35), alpha: 1,
        gravity: -9.8, drag: 0.8, bounce: 0.35, stretch: 0.04,
      });
    }
    for (let i = 0; i < Math.round(22 * s); i++) {
      const a = (i / 22) * Math.PI * 2, sp = rand(5, 9);
      this._emit('dust', {
        x: pos.x, y: pos.y + 0.08, z: pos.z,
        vx: Math.cos(a) * sp, vy: rand(0.2, 1.0), vz: Math.sin(a) * sp,
        life: rand(1.0, 1.9), size0: rand(0.5, 0.8), size1: rand(2.2, 3.6),
        r: 0.8, g: 0.69, b: 0.5, alpha: rand(0.3, 0.45), drag: 2.6, spin: rand(-0.5, 0.5),
      });
    }
  }

  /** 烟雾弹：持续冒烟（由 game 层每帧调用）。 */
  smokePuff(pos, spread = 1.6, amount = 1) {
    const n = Math.max(1, Math.round(amount * this.scale));
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), r = rand(0, spread * 0.5);
      const g = rand(0.72, 0.86);
      this._emit('smoke', {
        x: pos.x + Math.cos(a) * r, y: pos.y + rand(0, 0.6), z: pos.z + Math.sin(a) * r,
        vx: randGauss() * 0.5, vy: rand(0.15, 0.5), vz: randGauss() * 0.5,
        life: rand(5, 8), size0: rand(0.6, 1.0), size1: rand(2.8, 4.0),
        r: g, g: g, b: g, alpha: rand(0.4, 0.6),
        gravity: 0.02, drag: 0.9, spin: rand(-0.3, 0.3),
      });
    }
  }

  /** 弹壳落地的小尘土。 */
  casingDust(pos) {
    this._emit('dust', {
      x: pos.x, y: pos.y + 0.02, z: pos.z,
      vx: randGauss() * 0.2, vy: 0.25, vz: randGauss() * 0.2,
      life: 0.5, size0: 0.05, size1: 0.25, r: 0.8, g: 0.69, b: 0.5, alpha: 0.25, drag: 3,
    });
  }

  update(dt, camera) {
    _camQ.copy(camera.quaternion);
    for (const k in this.pools) this._updatePool(this.pools[k], dt);
  }

  _updatePool(p, dt) {
    const n = p.cap;
    let w = 0;
    for (let i = 0; i < n; i++) {
      if (p.life[i] <= 0) continue;
      p.life[i] -= dt;
      if (p.life[i] <= 0) continue;
      const d = Math.exp(-p.drag[i] * dt);
      p.vx[i] *= d; p.vz[i] *= d;
      p.vy[i] = p.vy[i] * d + p.grav[i] * dt;
      p.px[i] += p.vx[i] * dt; p.py[i] += p.vy[i] * dt; p.pz[i] += p.vz[i] * dt;
      if (p.bounce[i] > 0 && p.py[i] < this.floorY + 0.02 && p.vy[i] < 0) {
        p.py[i] = this.floorY + 0.02;
        p.vy[i] *= -p.bounce[i];
        p.vx[i] *= 0.6; p.vz[i] *= 0.6;
      }
      p.rot[i] += p.spin[i] * dt;
      const t = 1 - p.life[i] / p.maxLife[i];
      const size = lerp(p.size0[i], p.size1[i], t);
      // 透明度曲线：快速淡入、平滑淡出
      const fadeIn = clamp01(t * 12);
      const fadeOut = 1 - clamp01((t - 0.45) / 0.55);
      const a = p.a0[i] * fadeIn * fadeOut;
      _p.set(p.px[i], p.py[i], p.pz[i]);
      _q.copy(_camQ);
      if (p.stretch[i] > 0) {
        // 火花：把速度变换到相机空间，绕视线轴转到速度方向再拉伸
        _v.set(p.vx[i], p.vy[i], p.vz[i]).applyQuaternion(_qi.copy(_camQ).invert());
        const sp = Math.hypot(_v.x, _v.y);
        if (sp > 0.05) {
          _q.multiply(_qz.setFromAxisAngle(_axisZ, Math.atan2(_v.y, _v.x)));
          _s.set(size + sp * p.stretch[i], size, 1);
        } else _s.set(size, size, 1);
      } else {
        if (p.spin[i] !== 0) _q.multiply(_qz.setFromAxisAngle(_axisZ, p.rot[i]));
        _s.set(size, size, 1);
      }
      _m.compose(_p, _q, _s);
      p.mesh.setMatrixAt(w, _m);
      _c.setRGB(p.r[i] * a, p.g[i] * a, p.b[i] * a);
      p.mesh.setColorAt(w, _c);
      w++;
    }
    p.mesh.count = w;
    if (w > 0) {
      p.mesh.instanceMatrix.needsUpdate = true;
      p.mesh.instanceColor.needsUpdate = true;
    }
  }
}
