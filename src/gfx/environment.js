// 天空与环境光。
//
// 为什么不用 three 自带的 Sky 插件：它在大太阳仰角下输出的线性亮度是 10–30（太阳附近 ~450），
// 而本场景受光面的设计亮度约 0.33。把它烘进环境贴图会让环境光直接把全场顶成纯白。
// 所以这里用自写的天空着色器，亮度直接按"光照预算"标定：
//   天顶 ≈ 0.07/0.17/0.42（线性）  地平线 ≈ 0.55/0.60/0.64  受光沙地 ≈ 0.33  阴影面 ≈ 0.07
// 太阳直射由 CSM 平行光提供，环境贴图里不含太阳圆盘（否则直射被算两遍）。
import * as THREE from '#three';

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 p = projectionMatrix * viewMatrix * vec4(position * 400.0 + cameraPosition, 1.0);
    gl_Position = p.xyww; // 深度恒为远平面，不会被远裁剪面切掉
  }
`;
const SKY_FRAG = /* glsl */ `
  uniform vec3 uSunDir, uZenith, uHorizon, uGround, uSunColor;
  uniform float uSunGlow, uSunDisc;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    // 天空渐变：地平线 → 天顶
    vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.42));
    // 太阳周围的前向散射光晕（三层：宽/中/窄）
    float c = max(dot(d, uSunDir), 0.0);
    float halo = pow(c, 6.0) * 0.16 + pow(c, 40.0) * 0.32 + pow(c, 420.0) * 1.1;
    col += uSunColor * halo * uSunGlow;
    // 地平线尘霾带
    float haze = exp(-abs(h) * 9.0);
    col = mix(col, uHorizon * 1.06, haze * 0.55);
    // 太阳圆盘（只用于可见天空）
    col += uSunColor * uSunDisc * smoothstep(0.99955, 0.99985, c) * 28.0;
    // 地平线以下：远处地面的颜色
    if (h < 0.0) col = mix(col, uGround, pow(clamp(-h * 3.0, 0.0, 1.0), 0.6));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class Environment {
  /** @param {import('./renderer.js').Renderer} R */
  constructor(R, opts = {}) {
    this.R = R;
    this.scene = R.scene;
    const elevation = opts.elevation ?? 40;
    const azimuth = opts.azimuth ?? 138;
    const sun = this.sunDirection = new THREE.Vector3().setFromSphericalCoords(
      1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth)
    );
    R.sunDirection.copy(sun);
    for (const l of R.csm.lights) l.color.setRGB(1.0, 0.93, 0.82);

    const colors = {
      zenith: new THREE.Vector3(0.07, 0.17, 0.42),
      horizon: new THREE.Vector3(0.55, 0.6, 0.64),
      ground: new THREE.Vector3(0.42, 0.36, 0.26),
      sun: new THREE.Vector3(1.0, 0.82, 0.58),
    };
    const makeSky = (glow, disc, ground) => new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sun },
        uZenith: { value: colors.zenith },
        uHorizon: { value: colors.horizon },
        uGround: { value: ground },
        uSunColor: { value: colors.sun },
        uSunGlow: { value: glow },
        uSunDisc: { value: disc },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    // ── 可见天空 ──
    const sky = (this.sky = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 4), makeSky(1, 1, colors.ground)));
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    sky.userData.noAO = true;
    sky.matrixAutoUpdate = false;
    this.scene.add(sky);

    // ── 空气透视：颜色与地平线一致，远处自然融进天空 ──
    this.fogColor = new THREE.Color().setRGB(0.56, 0.57, 0.55);
    this.scene.fog = new THREE.FogExp2(this.fogColor, opts.fogDensity ?? 0.0042);

    // ── 环境贴图：天空（无太阳圆盘、光晕减弱）+ 受光沙地的反弹光 ──
    const envScene = new THREE.Scene();
    const envSky = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), makeSky(0.2, 0, new THREE.Vector3(0.34, 0.24, 0.12)));
    envSky.material.toneMapped = false;
    envSky.frustumCulled = false;
    envScene.add(envSky);
    const pmrem = new THREE.PMREMGenerator(R.gl);
    this.envMap = pmrem.fromScene(envScene, 0.02, 1, 1000).texture;
    pmrem.dispose();
    envSky.geometry.dispose(); envSky.material.dispose();
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = opts.envIntensity ?? 0.75;
  }
}
