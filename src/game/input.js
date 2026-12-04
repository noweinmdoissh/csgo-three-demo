// 玩家输入：键盘/鼠标 → cmd（给 Actor.step 用），指针锁定、灵敏度、按键状态。
// 所有"按下瞬间"的键都做边沿检测，保证 tap 与 hold 语义正确。

export const DEFAULT_BINDS = {
  forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  jump: ['Space'], crouch: ['ControlLeft', 'KeyC'], walk: ['ShiftLeft', 'ShiftRight'],
  fire: ['Mouse0'], fire2: ['Mouse2'],
  reload: ['KeyR'], use: ['KeyE'], drop: ['KeyG'],
  slot1: ['Digit1'], slot2: ['Digit2'], slot3: ['Digit3'], slot4: ['Digit4'], slot5: ['Digit5'],
  lastWeapon: ['KeyQ'], inspect: ['KeyF'],
  buy: ['KeyB'], score: ['Tab'], pause: ['Escape', 'KeyP'],
};

export class Input {
  /**
   * @param {HTMLElement} el 接收输入的元素（画布）
   * @param {{ sensitivity?: number, onLockChange?: (locked:boolean)=>void }} o
   */
  constructor(el, o = {}) {
    this.el = el;
    this.sensitivity = o.sensitivity ?? 1.35;
    this.onLockChange = o.onLockChange || (() => {});
    this.binds = DEFAULT_BINDS;
    this.down = new Set();          // 当前按住的物理键
    this.pressed = new Set();       // 本帧新按下（边沿）
    this.released = new Set();
    this.wheel = 0;
    this.lookDX = 0; this.lookDY = 0; // 本帧累计的鼠标位移（像素）
    this.locked = false;
    this.enabled = true;
    this.cmd = {
      moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, crouch: false, walk: false,
      fire: false, fire2: false, reload: false, use: false, switchSlot: 0, drop: false, throwKind: null, buy: null,
    };
    this._listeners = [];
    const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); this._listeners.push([target, type, fn, opts]); };

    on(window, 'keydown', (e) => {
      if (e.repeat) { if (this._isGameKey(e.code)) e.preventDefault(); return; }
      this.down.add(e.code); this.pressed.add(e.code);
      if (this._isGameKey(e.code)) e.preventDefault();
    });
    on(window, 'keyup', (e) => { this.down.delete(e.code); this.released.add(e.code); });
    on(el, 'mousedown', (e) => {
      const code = 'Mouse' + e.button;
      this.down.add(code); this.pressed.add(code);
      if (this.locked) e.preventDefault();
    });
    on(window, 'mouseup', (e) => { const code = 'Mouse' + e.button; this.down.delete(code); this.released.add(code); });
    on(window, 'mousemove', (e) => {
      if (!this.locked) return;
      // 个别浏览器在锁定瞬间会给出巨大的位移，丢掉
      if (Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return;
      this.lookDX += e.movementX; this.lookDY += e.movementY;
    });
    on(el, 'wheel', (e) => { this.wheel += Math.sign(e.deltaY); if (this.locked) e.preventDefault(); }, { passive: false });
    on(el, 'contextmenu', (e) => e.preventDefault());
    on(document, 'pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      if (!this.locked) { this.down.clear(); }
      this.onLockChange(this.locked);
    });
    on(window, 'blur', () => { this.down.clear(); });
  }

  _isGameKey(code) {
    for (const k in this.binds) if (this.binds[k].includes(code)) return true;
    return false;
  }

  /** 请求指针锁定（必须在用户手势里调用）。 */
  lock() {
    if (this.locked) return;
    try {
      const p = this.el.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { const q = this.el.requestPointerLock(); if (q && q.catch) q.catch(() => {}); } catch (e) { /* 忽略 */ } });
    } catch (e) {
      try { this.el.requestPointerLock(); } catch (e2) { /* 忽略 */ }
    }
  }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  held(action) { const b = this.binds[action]; if (!b) return false; for (const c of b) if (this.down.has(c)) return true; return false; }
  hit(action) { const b = this.binds[action]; if (!b) return false; for (const c of b) if (this.pressed.has(c)) return true; return false; }

  /**
   * 采集本帧的 cmd。yaw/pitch 由调用方维护（因为要叠加后坐力与观战）。
   * @param {{yaw:number, pitch:number}} view
   * @param {object} actor 玩家 Actor（用于判断当前武器类型）
   */
  sample(view, actor) {
    const c = this.cmd;
    const e = this.enabled;
    c.moveX = e ? (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0) : 0;
    c.moveZ = e ? (this.held('forward') ? 1 : 0) - (this.held('back') ? 1 : 0) : 0;
    c.yaw = view.yaw; c.pitch = view.pitch;
    c.jump = e && this.held('jump');
    c.crouch = e && this.held('crouch');
    c.walk = e && this.held('walk');
    c.fire = e && this.held('fire');
    c.fire2 = e && this.held('fire2');
    c.reload = e && this.hit('reload');
    c.use = e && this.held('use');
    c.drop = e && this.hit('drop');
    c.switchSlot = 0;
    if (e) {
      for (let s = 1; s <= 5; s++) if (this.hit('slot' + s)) c.switchSlot = s;
      if (this.hit('lastWeapon') && actor) {
        // Q：切回上一把武器（主 ↔ 副）
        const cur = actor.active.def.slot;
        c.switchSlot = cur === 1 ? 2 : 1;
      }
      // 滚轮：循环切换主/副/刀/投掷物
      if (this.wheel !== 0 && actor) {
        const order = [1, 2, 3, 4].filter((s) => s === 4 ? actor.weapons[4].length > 0 : !!actor.weapons[s]);
        const cur = order.indexOf(actor.active.def.slot);
        const next = order[(cur + (this.wheel > 0 ? 1 : -1) + order.length) % order.length];
        c.switchSlot = next;
      }
    }
    c.throwKind = null;
    c.buy = null;
    return c;
  }

  /** 把鼠标位移换算成视角增量（弧度）。 */
  lookDelta(out) {
    const k = this.sensitivity * 0.0022;
    out.lookDX = -this.lookDX * k;
    out.lookDY = -this.lookDY * k;
    return out;
  }

  /** 每帧末尾调用：清掉边沿状态。 */
  endFrame() { this.pressed.clear(); this.released.clear(); this.lookDX = 0; this.lookDY = 0; this.wheel = 0; }

  dispose() { for (const [t, type, fn, opts] of this._listeners) t.removeEventListener(type, fn, opts); this._listeners.length = 0; }
}
