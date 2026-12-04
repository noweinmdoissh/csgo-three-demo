// 弹孔/血迹贴花：InstancedMesh 环形缓冲，贴在命中表面上，带 polygonOffset 防止 z-fighting。
import * as THREE from '#three';
import { makeDecalTexture, makeBloodTexture } from './textures.js';
import { rand } from '../core/util.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _z = new THREE.Vector3(0, 0, 1);
const _n = new THREE.Vector3();
const _sp = new THREE.Quaternion();

class DecalLayer {
  constructor(scene, tex, cap, opts = {}) {
    this.cap = cap;
    this.head = 0;
    this.count = 0;
    const mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      toneMapped: true, opacity: opts.opacity ?? 0.92,
    });
    // 光照：继承环境光强度，避免贴花比墙面亮太多
    mat.color.setScalar(opts.brightness ?? 0.8);
    const geo = new THREE.PlaneGeometry(1, 1);
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 2;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
  }
  add(pos, normal, size) {
    _n.copy(normal).normalize();
    _q.setFromUnitVectors(_z, _n);
    _q.multiply(_sp.setFromAxisAngle(_z, rand(0, Math.PI * 2)));
    _p.copy(pos).addScaledVector(_n, 0.006);
    _s.set(size, size, 1);
    _m.compose(_p, _q, _s);
    this.mesh.setMatrixAt(this.head, _m);
    this.head = (this.head + 1) % this.cap;
    this.count = Math.min(this.count + 1, this.cap);
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  clear() {
    this.head = 0; this.count = 0; this.mesh.count = 0;
  }
}

export class Decals {
  constructor(scene) {
    this.bullets = new DecalLayer(scene, makeDecalTexture('bullet'), 300);
    this.blood = new DecalLayer(scene, makeBloodTexture(5), 90, { brightness: 0.9, opacity: 0.9 });
  }
  bullet(pos, normal, size = rand(0.09, 0.14)) { this.bullets.add(pos, normal, size); }
  bloodSplat(pos, normal, size = rand(0.35, 0.7)) { this.blood.add(pos, normal, size); }
  clear() { this.bullets.clear(); this.blood.clear(); }
}
