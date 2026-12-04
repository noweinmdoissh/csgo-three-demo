// 关键帧动画引擎：给程序化骨骼（手部/枪械/人体）用的轻量补间层。
// 不依赖 three 的 AnimationMixer —— 我们没有外部动捕数据，动画全部是代码算出来的，
// 这样才能做到「后坐力/速度/持枪姿势实时影响每一帧」而不是播放固定片段。
import { clamp01, lerp, smooth01, smoother01, TAU } from '../core/util.js';

/**
 * 关键帧曲线。keys: [{t, v, ease?}]，v 可以是数或数组（多通道）。
 * 支持每段不同缓动、Catmull-Rom 平滑、以及「事件点」（用来触发换弹的"咔哒"声/抛壳）。
 *
 * @example
 *   const curve = new Curve({ keys: [
 *     { t: 0.0, v: 0 },
 *     { t: 0.2, v: 1, ease: 'outCubic' },
 *     { t: 0.5, v: 1 },
 *     { t: 0.8, v: 0, ease: 'inOutCubic' },
 *   ]});
 *   curve.at(0.3) // -> 1
 */
const EASE = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
  inQuart: (t) => t * t * t * t,
  inOutQuart: (t) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inExpo: (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outBack: (t) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  inBack: (t) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return c3 * t * t * t - c1 * t * t;
  },
  smooth: smooth01,
  smoother: smoother01,
  step: (t) => (t < 1 ? 0 : 1),
  // 轻微过冲后回落：适合"到位"的动作（插弹匣到位、枪栓归位）
  snap: (t) => {
    const s = 1 - Math.pow(1 - t, 4);
    return s + Math.sin(t * Math.PI) * 0.06 * (1 - t);
  },
};
export const ease = EASE;

export class Curve {
  /**
   * @param {{keys: Array<{t:number, v:number|number[], ease?:string}>, duration?: number}} def
   */
  constructor(def) {
    this.keys = def.keys;
    this.duration = def.duration ?? this.keys[this.keys.length - 1].t;
    this.scalar = typeof this.keys[0].v === 'number';
    // 预排序检查
    for (let i = 1; i < this.keys.length; i++) {
      if (this.keys[i].t < this.keys[i - 1].t) throw new Error(`Curve keys out of order at ${i}`);
    }
  }

  /** 取 t 时刻的值。t 会被夹到 [0, duration]。 */
  at(t, out) {
    const ks = this.keys;
    if (t <= ks[0].t) return this._ret(ks[0].v, out);
    const last = ks[ks.length - 1];
    if (t >= last.t) return this._ret(last.v, out);
    // 关键帧数量很少，线性扫描比分查找更快也更清晰
    let i = 1;
    while (ks[i].t < t) i++;
    const a = ks[i - 1], b = ks[i];
    // ease 写在「到达」这一帧上：描述 a→b 这一段的运动
    const fn = EASE[b.ease || 'inOutCubic'];
    const u = fn(clamp01((t - a.t) / (b.t - a.t)));
    if (this.scalar) return lerp(a.v, b.v, u);
    const o = out || new Array(a.v.length);
    for (let c = 0; c < a.v.length; c++) o[c] = lerp(a.v[c], b.v[c], u);
    return o;
  }

  _ret(v, out) {
    if (this.scalar) return v;
    const o = out || new Array(v.length);
    for (let c = 0; c < v.length; c++) o[c] = v[c];
    return o;
  }

  /** 该曲线的缓动函数名序列（调试/可视化用）。 */
  get segments() {
    return this.keys.slice(1).map((k, i) => ({ from: this.keys[i].t, to: k.t, ease: k.ease || 'inOutCubic' }));
  }
}

/**
 * 动作片段 = 一组命名曲线 + 时间事件。
 * 播放时把各曲线当前值写进目标对象的通道里（ChannelSet）。
 *
 * @example
 *   new Clip({
 *     name: 'reload',
 *     duration: 2.2,
 *     curves: { magDrop: {keys:[{t:0,v:0},{t:.4,v:1,ease:'inCubic'}]} },
 *     events: [{ t: 0.42, name: 'magOut' }, { t: 1.4, name: 'magIn' }],
 *   });
 */
export class Clip {
  constructor(def) {
    this.name = def.name;
    this.duration = def.duration;
    this.curves = {};
    for (const k in def.curves) this.curves[k] = new Curve(def.curves[k]);
    this.events = (def.events || []).slice().sort((a, b) => a.t - b.t);
    this.loop = !!def.loop;
  }
}

/**
 * 动作播放器：同一时间只能播一个主片段，但可以叠加多个「叠加层」（加法混合），
 * 这样换弹时仍能叠加后坐力/走路晃动。
 */
export class Animator {
  constructor() {
    this.clip = null;
    this.time = 0;
    this.speed = 1;
    this.weight = 0;       // 当前片段混合权重（淡入淡出）
    this.fadeIn = 0.1;
    this.fadeOut = 0.1;
    this._fadingOut = null;
    this._fadeT = 0;
    this.values = {};      // 通道名 -> 数值（当前主片段）
    this._prevValues = {}; // 淡出中的旧片段
    this._eventsFired = 0;
    this.onEvent = null;   // (name, clip) => void
    this.onDone = null;    // (clip) => void
    this.finished = true;
  }

  play(clip, { fade = 0.08, speed = 1, start = 0 } = {}) {
    if (this.clip && !this.finished) {
      // 把旧片段的值冻结进淡出缓冲
      for (const k in this.values) this._prevValues[k] = this.values[k];
      this._fadingOut = this.clip;
      this._fadeT = 0;
      this.fadeOut = fade;
    }
    this.clip = clip;
    this.time = start;
    this.speed = speed;
    this.fadeIn = fade;
    this.weight = fade > 0 ? 0 : 1;
    this._elapsed = 0; // 自 play() 起经过的真实时间（未乘 speed），用于淡入
    this._eventsFired = 0;
    while (this._eventsFired < clip.events.length && clip.events[this._eventsFired].t < start) {
      this._eventsFired++;
    }
    this.finished = false;
  }

  stop(fade = 0.1) {
    if (!this.clip) return;
    for (const k in this.values) this._prevValues[k] = this.values[k];
    this._fadingOut = this.clip;
    this._fadeT = 0;
    this.fadeOut = fade;
    this.clip = null;
    this.finished = true;
  }

  get playing() { return this.clip !== null && !this.finished; }
  /** 归一化进度 0..1（无片段时为 0）。 */
  get progress() { return this.clip ? clamp01(this.time / this.clip.duration) : 0; }

  update(dt) {
    // 淡出旧片段
    if (this._fadingOut) {
      this._fadeT += dt;
      const w = 1 - clamp01(this._fadeT / Math.max(1e-4, this.fadeOut));
      if (w <= 0) {
        this._fadingOut = null;
        this._prevValues = {};
      } else {
        this._fadeOutWeight = w;
      }
    }
    if (!this.clip) {
      // 没有主片段时，输出淡出缓冲的残余值
      if (this._fadingOut) {
        const w = this._fadeOutWeight;
        for (const k in this._prevValues) this.values[k] = this._prevValues[k] * w;
        this.values.__w = w;
      } else {
        this.values.__w = 0;
      }
      return this.values;
    }

    this.time += dt * this.speed;
    this._elapsed += dt;
    const clip = this.clip;
    if (this.time >= clip.duration) {
      if (clip.loop) {
        this.time %= clip.duration;
        this._eventsFired = 0;
      } else {
        this.time = clip.duration;
        this.finished = true;
      }
    }
    // 事件
    while (this._eventsFired < clip.events.length && clip.events[this._eventsFired].t <= this.time) {
      const ev = clip.events[this._eventsFired++];
      if (this.onEvent) this.onEvent(ev.name, clip, ev);
    }
    // 曲线求值
    const fadeIn = clamp01(this.fadeIn > 0 ? this._elapsed / this.fadeIn : 1);
    const wOut = this._fadingOut ? this._fadeOutWeight : 0;
    this.values.__w = fadeIn;
    for (const k in clip.curves) {
      const v = clip.curves[k].at(this.time);
      const prev = this._fadingOut && k in this._prevValues ? this._prevValues[k] : 0;
      this.values[k] = this._fadingOut ? lerp(prev * wOut, v, fadeIn) : v * fadeIn;
    }
    // 旧片段独有的通道也要淡出
    if (this._fadingOut) {
      for (const k in this._prevValues) {
        if (!(k in clip.curves)) this.values[k] = this._prevValues[k] * wOut;
      }
    }
    if (this.finished && this.onDone) {
      const cb = this.onDone;
      this.onDone = null; // 一次性
      cb(clip);
    }
    return this.values;
  }

}

/** 多通道混合累加器：叠加层（加法）写这里，最后 apply 到目标。 */
export class Blend {
  constructor() {
    this.v = {};
    this.used = new Set();
  }
  begin() { this.used.clear(); }
  /** 加上一个通道值（可正可负）。 */
  add(name, value) {
    this.v[name] = (this.used.has(name) ? this.v[name] : 0) + value;
    this.used.add(name);
  }
  /** 覆盖一个通道值。 */
  set(name, value) {
    this.v[name] = value;
    this.used.add(name);
  }
  get(name) { return this.used.has(name) ? this.v[name] : 0; }
  /** 未被任何层写入的通道归零（每帧 begin 后调用）。 */
  end() {
    for (const k in this.v) if (!this.used.has(k)) this.v[k] = 0;
  }
}

/** 周期性噪声（Perlin 1D 的廉价替代）：呼吸、抖动、镜头漂移。 */
export function wobble(t, seed = 0) {
  return (
    Math.sin(t * 1.0 + seed * 12.9898) * 0.5 +
    Math.sin(t * 2.31 + seed * 78.233) * 0.3 +
    Math.sin(t * 4.17 + seed * 37.719) * 0.2
  );
}

/** 把 0..1 的相位映射成 0→1→0 的一次脉冲（平滑）。 */
export function pulse(phase) {
  const p = phase - Math.floor(phase);
  return Math.sin(p * Math.PI);
}

/** 把 0..1 的相位映射成带冲击感的脉冲：快速起、慢速落。 */
export function impact(phase, sharp = 6) {
  const p = phase - Math.floor(phase);
  return Math.exp(-p * sharp) * smooth01(clamp01(p * 40));
}

export { TAU };
