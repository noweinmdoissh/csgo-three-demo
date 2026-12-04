// 渲染管线：WebGLRenderer + CSM 级联阴影 + HDR 后处理链（AO → 泛光 → 镜头模糊 → 调色 → 输出）。
// 第一人称武器用独立场景与相机渲染（避免贴墙穿模），作为叠加层进入同一条后处理链。
import * as THREE from '#three';
import { EffectComposer } from '#three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '#three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '#three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from '#three/addons/postprocessing/GTAOPass.js';
import { ShaderPass } from '#three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from '#three/addons/postprocessing/OutputPass.js';
import { CSM } from '#three/addons/csm/CSM.js';

export const QUALITY = {
  low: { shadow: 1024, cascades: 2, maxFar: 70, ao: false, bloom: false, pixelRatio: 0.8, particles: 0.5, msaa: 0 },
  medium: { shadow: 2048, cascades: 3, maxFar: 90, ao: true, aoSamples: 8, bloom: true, pixelRatio: 1, particles: 1, msaa: 4 },
  high: { shadow: 2048, cascades: 4, maxFar: 120, ao: true, aoSamples: 16, bloom: true, pixelRatio: 1, particles: 1, msaa: 8 },
  ultra: { shadow: 4096, cascades: 4, maxFar: 150, ao: true, aoSamples: 16, bloom: true, pixelRatio: 1.25, particles: 1.5, msaa: 8 },
};

/** 最终调色：径向模糊、色差、暗角、濒死去色、受击红晕、胶片颗粒、闪光弹白屏。 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.38 },
    uGrain: { value: 0.03 },
    uDamage: { value: 0 },
    uLowHp: { value: 0 },
    uFlash: { value: 0 },
    uDesat: { value: 0 },
    uBlur: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uVignette, uGrain, uDamage, uLowHp, uFlash, uDesat, uBlur;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec3 col;
      if (uBlur > 0.001) {
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 6; i++) acc += texture2D(tDiffuse, c * (1.0 - uBlur * 0.09 * float(i)) + 0.5).rgb;
        col = acc / 6.0;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }
      float ca = 0.0014 + uBlur * 0.004 + uDamage * 0.002;
      col.r = mix(col.r, texture2D(tDiffuse, c * (1.0 - ca) + 0.5).r, 0.6);
      col.b = mix(col.b, texture2D(tDiffuse, c * (1.0 + ca) + 0.5).b, 0.6);

      float vig = smoothstep(0.95, 0.12, r2 * 1.9);
      col *= mix(1.0, vig, uVignette);

      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, vec3(l), uDesat * 0.85);

      float edge = smoothstep(0.06, 0.5, r2 * 1.6);
      float pulse = 0.65 + 0.35 * sin(uTime * 5.5);
      float red = clamp(uDamage * 0.9 + uLowHp * 0.5 * pulse, 0.0, 1.0) * edge;
      col = mix(col, vec3(0.75, 0.02, 0.0) * (0.35 + l * 0.9), red);

      float g = hash(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 97.0) - 0.5;
      col += g * uGrain * (0.6 + l * 0.8);
      col = mix(col, vec3(1.0), clamp(uFlash, 0.0, 1.0));
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/** 镜头模糊：开镜边缘 / 死亡 / 菜单背景。 */
const LensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uBlur: { value: 0 },
    uEdge: { value: 0 },   // 0 = 全屏均匀模糊；1 = 仅边缘模糊（开镜）
  },
  vertexShader: GradeShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uBlur, uEdge; varying vec2 vUv;
    void main() {
      vec3 col;
      float amount = uBlur;
      if (uEdge > 0.5) {
        vec2 c = vUv - 0.5;
        amount *= smoothstep(0.08, 0.3, dot(c, c));
      }
      if (amount > 0.001) {
        vec2 d = vec2(1.0 / 1920.0, 1.0 / 1080.0) * amount * 5.0;
        col = vec3(0.0); float w = 0.0;
        for (int i = -4; i <= 4; i++) {
          float f = 1.0 - abs(float(i)) / 5.0;
          col += texture2D(tDiffuse, vUv + d * float(i)).rgb * f; w += f;
        }
        col /= w;
      } else col = texture2D(tDiffuse, vUv).rgb;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class Renderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.qualityName = opts.quality || 'medium';
    this.q = QUALITY[this.qualityName];

    const r = (this.gl = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    }));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(74, 16 / 9, 0.08, 600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    // 第一人称武器：独立场景 + 独立相机（不同 FOV / near），独立打光
    this.viewModelCamera = new THREE.PerspectiveCamera(54, 16 / 9, 0.01, 10);
    this.viewModelScene = new THREE.Scene();
    this.viewModelScene.add(this.viewModelCamera);

    this.sunDirection = new THREE.Vector3(-0.42, 0.62, 0.52).normalize(); // 指向太阳
    this.csm = null;
    this.composer = null;
    this.materials = new Set(); // 注册到 CSM 的材质
    this.time = 0;
    /** 屏幕效果参数，由 game 层每帧写入。 */
    this.fx = { damage: 0, lowHp: 0, flash: 0, desat: 0, blur: 0, lensBlur: 0, lensEdge: 0 };

    this._setupCSM();
    this._setupComposer();
    this.resize();
  }

  _setupCSM() {
    if (this.csm) {
      this.csm.remove();
      this.csm.dispose();
    }
    const q = this.q;
    this.csm = new CSM({
      maxFar: q.maxFar,
      cascades: q.cascades,
      mode: 'practical',
      parent: this.scene,
      shadowMapSize: q.shadow,
      lightDirection: this.sunDirection.clone().negate(),
      camera: this.camera,
      lightIntensity: 3.0,
      lightNear: 1,
      lightFar: 500,
      lightMargin: 120,
      shadowBias: -0.00015,
    });
    this.csm.fade = true;
    for (const l of this.csm.lights) {
      l.color.set(0xfff0da);
      l.shadow.normalBias = 0.04;
    }
  }

  /** 让材质参与级联阴影（否则只会被最后一个级联照到/不受级联影响）。 */
  setupMaterial(material) {
    if (!material) return material;
    this.csm.setupMaterial(material);
    this.materials.add(material);
    return material;
  }

  _setupComposer() {
    const r = this.gl, q = this.q;
    if (this.composer) this.composer.dispose?.();
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    // 后处理链是离屏渲染的：canvas 的 antialias 对它无效，必须在渲染目标上开 MSAA，
    // 否则角色/枪械边缘全是锯齿（半浮点 HDR 目标同样支持多重采样）。
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      samples: q.msaa || 0,
    });
    const c = (this.composer = new EffectComposer(r, rt));

    c.addPass(new RenderPass(this.scene, this.camera));

    // 武器叠加层：不清颜色、只清深度
    this.vmPass = new RenderPass(this.viewModelScene, this.viewModelCamera);
    this.vmPass.clear = false;
    this.vmPass.clearDepth = true;
    this.vmPass.enabled = false;
    c.addPass(this.vmPass);

    if (q.ao) {
      const ao = (this.ao = new GTAOPass(this.scene, this.camera, size.x, size.y));
      ao.updateGtaoMaterial({
        radius: 0.5, distanceExponent: 1.4, thickness: 1.2,
        scale: 1.2, samples: q.aoSamples, distanceFallOff: 1, screenSpaceRadius: false,
      });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 8 });
      ao.blendIntensity = 0.85;
      // GTAO 会用 overrideMaterial 把整个场景重画一遍来求法线/深度：
      // 半透明物体（粒子、贴花、天空）不能参与，否则它们会像实心墙一样产生 AO 黑边。
      const ov = ao._overrideVisibility.bind(ao), rs = ao._restoreVisibility.bind(ao);
      const transparent = new Set();
      ao._overrideVisibility = () => {
        ov();
        const cache = ao._visibilityCache;
        this.scene.traverse((o) => {
          if (!o.visible) return;
          const m = o.material;
          const skip = o.isPoints || o.isLine || o.isSprite || o.userData.noAO || (m && (m.transparent || m.depthWrite === false));
          if (skip) { o.visible = false; cache.push(o); transparent.add(o); }
        });
      };
      ao._restoreVisibility = () => {
        rs();
        for (const o of transparent) o.visible = true;
        transparent.clear();
      };
      c.addPass(ao);
    } else this.ao = null;

    this.bloom = q.bloom
      ? new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.28, 0.5, 0.95)
      : null;
    if (this.bloom) c.addPass(this.bloom);

    this.lens = new ShaderPass(LensShader);
    c.addPass(this.lens);
    this.grade = new ShaderPass(GradeShader);
    c.addPass(this.grade);
    c.addPass(new OutputPass());
  }

  setQuality(name) {
    if (!QUALITY[name] || name === this.qualityName) return;
    this.qualityName = name;
    this.q = QUALITY[name];
    // 立刻把当前帧画完，再重建管线：切档发生在两帧之间时，旧的 composer/CSM
    // 若在渲染中途被 dispose，会让还在飞的 uniform 变成 undefined。
    try { this.gl.getContext().finish(); } catch (e) { /* 忽略 */ }
    this._setupCSM();
    this._setupComposer();
    this.resize();
    // 材质要按新的级联数重新编译（needsUpdate 强制重编，否则沿用旧 program 会读到失效的贴图槽）
    for (const m of this.materials) {
      try {
        this.csm.setupMaterial(m);
        m.needsUpdate = true;
      } catch (e) { /* 单个材质失败不影响整体 */ }
    }
    // 重建后第一帧不做 AO（GTAO 的深度/法线缓冲刚换过）
    if (this.ao) this.ao.enabled = true;
  }

  _pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, 1.5) * this.q.pixelRatio;
  }

  resize(w = window.innerWidth, h = window.innerHeight) {
    this.width = w;
    this.height = h;
    const pr = this._pixelRatio();
    this.gl.setPixelRatio(pr);
    this.gl.setSize(w, h, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(Math.round(w * pr), Math.round(h * pr));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewModelCamera.aspect = w / h;
    this.viewModelCamera.updateProjectionMatrix();
    this.csm.updateFrustums();
  }

  setViewModelVisible(v) { this.vmPass.enabled = v; }

  setFov(fov) {
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.csm.updateFrustums();
    }
  }

  render(dt) {
    this.time += dt;
    this.csm.update();
    const u = this.grade.uniforms, f = this.fx;
    u.uTime.value = this.time;
    u.uDamage.value = f.damage;
    u.uLowHp.value = f.lowHp;
    u.uFlash.value = f.flash;
    u.uDesat.value = f.desat;
    u.uBlur.value = f.blur;
    this.lens.uniforms.uBlur.value = f.lensBlur;
    this.lens.uniforms.uEdge.value = f.lensEdge;
    this.gl.info.reset();
    this.composer.render(dt);
  }

  get stats() {
    const i = this.gl.info;
    return { calls: i.render.calls, tris: i.render.triangles, geos: i.memory.geometries, tex: i.memory.textures };
  }
}
