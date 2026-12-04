// 界面层 HUD —— 纯 DOM + CSS，叠在 WebGL 画布上。
// 零依赖（不 import three、不引用其它模块）、零外部素材；样式全部在 src/ui/style.css，本模块不注入 style。
// 接口契约见 docs/CONTRACTS.md 第 2 节。
//
// 性能约定：update() 每帧调用，只在缓存值变化时写 DOM；
// 不每帧重建 innerHTML、不每帧创建对象。
//
// 雷达朝向约定：yaw 与 three.js 相机 rotation.y 同义（0 = 朝 -Z，正值向左转）。

const TAU = Math.PI * 2;
const CT = '#5b9bd5';
const TE = '#e0a030';
const RED = '#ff5340';
const AMBER = '#ffb020';

const RADAR_RANGE = 30; // 雷达半径对应的世界米数
const RING_R = 18; // 进度环半径（SVG 用户单位）
const RING_C = TAU * RING_R;
const BOMB_MAX = 40; // 炸弹倒计时进度条的满格秒数

const TEAM_NAME = { CT: '反恐精英', T: '恐怖分子' };
const SLOT_NAME = { 1: '主武器', 2: '副武器', 3: '近战', 4: '投掷物', 5: '爆破物' };
const BOMB_TEXT = {
  carried: '携带炸弹',
  planted: '炸弹已安放',
  dropped: '炸弹已掉落',
  defused: '炸弹已拆除',
  exploded: '炸弹已爆炸',
  none: '',
};
const KIND_TEXT = { win: '胜利', lose: '失败', info: '情报', alert: '警告' };
const QUALITY = ['low', 'medium', 'high', 'ultra'];
const QUALITY_TEXT = { low: '低', medium: '中', high: '高', ultra: '极致' };
const UI_FONT = '"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ESC_MAP[ch]);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const teamCls = (t) => (t === 'CT' ? 'ct' : t === 'T' ? 't' : '');

// ───────────────────────── 内联 SVG 图标（全部自绘轮廓） ─────────────────────────
const VB_W = '0 0 96 32'; // 武器类：3:1
const VB_S = '0 0 24 24'; // 小图标

const ICONS = {
  // AK-47：木托 + 机匣 + 导气管 + 前准星 + 弧形弹匣
  rifle: {
    vb: VB_W,
    d:
      '<path d="M2.5 11.5 L17 12.5 V18.5 L3.5 21.5 Z"/>' +
      '<path d="M17 12.5 H45 V19 H17 Z"/>' +
      '<path d="M19 12.5 Q21 9.5 26 9.5 H41.5 V12.5"/>' +
      '<path d="M41.5 12.5 V9.5 M39.5 9.5 H43.5"/>' +
      '<path d="M45 11.5 H62.5 V17 H45 Z"/>' +
      '<path d="M47 17 L48 20.5 H61 L62.5 17"/>' +
      '<path d="M62.5 13.5 H83"/>' +
      '<path d="M62.5 13.5 V8 M60.5 8 H64.5"/>' +
      '<path d="M83 12.5 H89.5 V15.5 H83 Z"/>' +
      '<path d="M25 19 L22.5 28 H28 L30.5 19"/>' +
      '<path d="M30.5 19 Q33 23.5 36.5 19"/>' +
      '<path d="M36.5 19 Q38 26 45 29.5 L49 27.5 Q43.5 24 42.5 19 Z"/>',
  },
  // M4A1：伸缩托 + 导轨 + 三角准星 + 直弹匣
  m4: {
    vb: VB_W,
    d:
      '<path d="M2.5 12 H13.5 V18.5 H2.5 Z"/>' +
      '<path d="M13.5 13.5 H19 M13.5 17 H19"/>' +
      '<path d="M19 11.5 H43 V19 H19 Z"/>' +
      '<path d="M23 11.5 V9 H41 V11.5"/>' +
      '<path d="M43 12 H66 V17.5 H43 Z"/>' +
      '<path d="M45 12 V10.5 H64 V12"/>' +
      '<path d="M66 12 V9.5 L70.5 12"/>' +
      '<path d="M66 14.75 H81"/>' +
      '<path d="M81 13.5 H87 V16 H81 Z"/>' +
      '<path d="M27 19 L25 27.5 H29.5 L31.5 19"/>' +
      '<path d="M31.5 19 Q34 23 37 19"/>' +
      '<path d="M37 19 L38.5 28.5 H44 L42.5 19 Z"/>',
  },
  // AWP：拇指孔枪托 + 瞄准镜 + 长枪管 + 两脚架
  sniper: {
    vb: VB_W,
    d:
      '<path d="M2.5 13 L18 12 V19.5 L9 22.5 L2.5 21 Z"/>' +
      '<path d="M7 12.6 V10.5 H15 V12.3"/>' +
      '<path d="M18 12 H46 V18.5 H18 Z"/>' +
      '<path d="M26 7 H46 V11 H26 Z"/>' +
      '<path d="M46 6 H51.5 V12 H46 Z"/>' +
      '<path d="M21.5 8 H26 V10.5 H21.5 Z"/>' +
      '<path d="M31 11 V12 M41 11 V12"/>' +
      '<path d="M46 14.5 H87"/>' +
      '<path d="M87 13 H93 V16.5 H87 Z"/>' +
      '<path d="M24 18.5 L22 26.5 H26.5 L28.5 18.5"/>' +
      '<path d="M28.5 18.5 Q32.5 22 36.5 18.5"/>' +
      '<path d="M36.5 18.5 V24.5 H43.5 V18.5"/>' +
      '<path d="M50 14.5 V18.5 L63 20.5"/>',
  },
  // 手枪：套筒 + 握把 + 扳机护圈
  pistol: {
    vb: VB_W,
    d:
      '<path d="M31 9 H67 V15.5 H31 Z"/>' +
      '<path d="M34 9 V15.5 M37 9 V15.5"/>' +
      '<path d="M33 15.5 H64 V19 H47"/>' +
      '<path d="M47 19 Q49 24.5 55.5 19"/>' +
      '<path d="M37 19 L33 29.5 H43 L46 19 Z"/>' +
      '<path d="M31 9 L27.5 7.5"/>' +
      '<path d="M33 9 V7.5 M64 9 V7.5"/>',
  },
  // 匕首
  knife: {
    vb: VB_W,
    d:
      '<path d="M52 10.5 L78 11.5 Q86 13.5 90 16 Q82 21.5 68 21 L52 21 Z"/>' +
      '<path d="M52 8.5 V23"/>' +
      '<path d="M52 12 H27 Q22 16.25 27 20.5 H52 Z"/>' +
      '<path d="M33 14 V19 M38 14 V19 M43 14 V19"/>' +
      '<path d="M58 15.5 H76"/>',
  },
  // 高爆手雷
  he: {
    vb: VB_W,
    d:
      '<ellipse cx="48" cy="20" rx="8" ry="9"/>' +
      '<path d="M40.5 17 H55.5 M40.5 23 H55.5"/>' +
      '<path d="M45 11 V7.5 H51 V11"/>' +
      '<path d="M51 7.5 H58 L60.5 17"/>' +
      '<circle cx="41.5" cy="6" r="2.5"/>',
  },
  // 闪光弹
  flash: {
    vb: VB_W,
    d:
      '<path d="M42 11.5 H54 V28 Q48 30.5 42 28 Z"/>' +
      '<path d="M42 15.5 H54 M42 24 H54"/>' +
      '<path d="M44.5 11.5 V8 H51.5 V11.5"/>' +
      '<path d="M51.5 8 H58 L59.5 17"/>' +
      '<circle cx="41" cy="6" r="2.5"/>',
  },
  // 烟雾弹
  smoke: {
    vb: VB_W,
    d:
      '<path d="M41 11.5 H55 V28.5 H41 Z"/>' +
      '<path d="M41 17 H55 M41 23 H55"/>' +
      '<path d="M44.5 11.5 V8 H51.5 V11.5"/>' +
      '<path d="M51.5 8 H58 L59.5 17"/>' +
      '<circle cx="41" cy="6" r="2.5"/>',
  },
  // C4
  bomb: {
    vb: VB_W,
    d:
      '<path d="M33 9.5 H63 V24.5 H33 Z"/>' +
      '<path d="M37 12.5 H50 V18 H37 Z"/>' +
      '<path d="M54.5 13.5 h0.01 M58 13.5 h0.01 M54.5 17 h0.01 M58 17 h0.01" stroke-width="2.6"/>' +
      '<path d="M40 21.5 H56"/>' +
      '<path d="M59 9.5 V4.5"/>',
  },
  // 生命（十字）
  health: {
    vb: VB_S,
    d: '<path d="M9.5 4.5 h5 v5 h5 v5 h-5 v5 h-5 v-5 h-5 v-5 h5 z" fill="currentColor" stroke="none"/>',
  },
  // 护甲（盾）
  armor: {
    vb: VB_S,
    d: '<path d="M12 3.5 L19.5 6.5 V12 Q19.5 17.5 12 20.5 Q4.5 17.5 4.5 12 V6.5 Z"/><path d="M12 7.5 V16.5 M8 11.5 H16" opacity=".55"/>',
  },
  // 爆头（骷髅）
  headshot: {
    vb: VB_S,
    d:
      '<path d="M6.5 12.5 Q5.5 4.5 12 4.5 Q18.5 4.5 17.5 12.5 Q17.3 15.2 15 16.2 V19.5 H9 V16.2 Q6.7 15.2 6.5 12.5 Z"/>' +
      '<circle cx="9.6" cy="11.6" r="1.6" fill="currentColor" stroke="none"/>' +
      '<circle cx="14.4" cy="11.6" r="1.6" fill="currentColor" stroke="none"/>' +
      '<path d="M11 19.5 V17 M13 19.5 V17"/>',
  },
  // 穿墙（子弹穿墙）
  wallbang: {
    vb: VB_S,
    d: '<path d="M2.5 12 H21.5 M17 7.5 L21.5 12 L17 16.5"/><path d="M9 4.5 V9 M9 15 V19.5"/>',
  },
  // 观战（眼睛）
  eye: {
    vb: VB_S,
    d: '<path d="M2.5 12 Q12 4 21.5 12 Q12 20 2.5 12 Z"/><circle cx="12" cy="12" r="3"/>',
  },
};

function svgIcon(name, cls) {
  const ic = ICONS[name] || ICONS.rifle;
  return `<svg class="ico${cls ? ' ' + cls : ''}" viewBox="${ic.vb}" aria-hidden="true">${ic.d}</svg>`;
}

const ICON_ALIAS = {
  rifle: 'rifle', ak: 'rifle', ak47: 'rifle', 'ak-47': 'rifle',
  m4: 'm4', m4a1: 'm4', m4a4: 'm4', carbine: 'm4', smg: 'm4', famas: 'm4', galil: 'm4',
  sniper: 'sniper', awp: 'sniper', scout: 'sniper', ssg: 'sniper',
  pistol: 'pistol', deagle: 'pistol', usp: 'pistol', glock: 'pistol', p250: 'pistol',
  knife: 'knife', bayonet: 'knife',
  he: 'he', grenade: 'he', frag: 'he',
  flash: 'flash', flashbang: 'flash',
  smoke: 'smoke',
  bomb: 'bomb', c4: 'bomb',
};

/** 由武器对象（{id, name, icon}）或武器 id 字符串解析图标名。 */
function iconForWeapon(w) {
  if (!w) return 'rifle';
  if (typeof w === 'string') return ICON_ALIAS[w.toLowerCase()] || ICONS[w] && w || 'rifle';
  if (w.icon && ICONS[w.icon]) return w.icon;
  const id = String(w.id || w.name || '').toLowerCase();
  return ICON_ALIAS[id] || 'rifle';
}

/** 把 "按住 E 拆除炸弹" 里的按键 token 包成 <kbd>。 */
function keycap(text) {
  const s = esc(text);
  const m = /^(\S+)\s+([A-Za-z0-9]{1,4})\s+([\s\S]+)$/.exec(s);
  return m ? `<span class="k">${m[1]}</span><kbd>${m[2]}</kbd><span>${m[3]}</span>` : `<span>${s}</span>`;
}

function pickKey(obj, names, fallback) {
  for (let i = 0; i < names.length; i++) if (obj && obj[names[i]] !== undefined) return names[i];
  return fallback;
}

function clockText(sec) {
  const m = (sec / 60) | 0;
  const x = sec - m * 60;
  return m + ':' + (x < 10 ? '0' : '') + x;
}

// ─────────────────────────────── HUD ───────────────────────────────
export class HUD {
  /**
   * @param {HTMLElement} root  #ui 根节点
   * @param {{audio?: object, playerName?: string}} [opts]
   */
  constructor(root, opts = {}) {
    this.root = root || document.body.appendChild(document.createElement('div'));
    this.root.classList.add('hud-ui');
    this.audio = opts.audio || null;
    this.playerName = opts.playerName || 'You';

    this._c = {}; // 上一帧写入 DOM 的值（缓存）
    this._w = []; // 武器列表行
    this._cur = null; // 当前武器条目
    this._rows = []; // 计分板行
    this._buy = null; // 购买菜单状态
    this._menuOpts = null;
    this._pauseOpts = null;
    this._map = null;
    this._base = null;
    this._basePpm = 6;
    this._radarRange = RADAR_RANGE; // 雷达半径对应的世界米数（可调）
    this._dmgI = 0;
    this._fpsAcc = 0;
    this._tAnn = 0;
    this._hoverEl = null;
    this._dpr = 1;
    this._rpx = 196;
    this._coneGrad = null;
    this._rFont = '';
    this._up = 0; // update() 累计时间（秒），驱动雷达脉冲等周期动效

    this._build();
    this._bind();
    this._resize();
  }

  // ───────────── 构建（一次性 innerHTML，之后只做增量写入） ─────────────
  _build() {
    this.root.innerHTML = `
<div class="hud" data-r="hud">
  <div class="hud-vignette" data-r="vig"></div>
  <div class="hud-hurt" data-r="hurt"></div>
  <div class="hud-dmg" data-r="dmg">
    <div class="dmg-arc"><svg viewBox="-100 -100 200 200"><path class="g" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/><path class="s" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/></svg></div>
    <div class="dmg-arc"><svg viewBox="-100 -100 200 200"><path class="g" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/><path class="s" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/></svg></div>
    <div class="dmg-arc"><svg viewBox="-100 -100 200 200"><path class="g" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/><path class="s" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/></svg></div>
    <div class="dmg-arc"><svg viewBox="-100 -100 200 200"><path class="g" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/><path class="s" d="M -28.4 -87.5 A 92 92 0 0 1 28.4 -87.5"/></svg></div>
  </div>
  <div class="hud-scope" data-r="scope">
    <div class="scope-mask"></div>
    <div class="scope-ring"></div>
    <i class="scope-thin h"></i><i class="scope-thin v"></i>
    <i class="scope-ticks h"></i><i class="scope-ticks v"></i>
    <i class="scope-post l"></i><i class="scope-post r"></i><i class="scope-post b"></i>
  </div>
  <div class="hud-flash" data-r="flash"></div>

  <div class="hud-top">
    <div class="top-bar gl">
      <div class="team ct" data-r="teamCT"><span class="team-score" data-r="scoreCT">0</span><span class="team-meta"><b>反恐精英</b><i data-r="tagCT"></i></span></div>
      <div class="clock" data-r="clock"><div class="clock-time" data-r="time">0:00</div><div class="clock-sub" data-r="round">回合 1/15</div></div>
      <div class="team t" data-r="teamT"><span class="team-meta"><b>恐怖分子</b><i data-r="tagT"></i></span><span class="team-score" data-r="scoreT">0</span></div>
    </div>
    <div class="bomb-ind gl" data-r="bombInd"><span class="bomb-ico">${svgIcon('bomb')}</span><span class="bomb-txt" data-r="bombTxt"></span><span class="bomb-bar"><i data-r="bombBar"></i></span></div>
  </div>

  <div class="hud-radar" data-r="radarBox"><canvas data-r="radar"></canvas><div class="radar-lines"></div><div class="radar-scan"></div></div>
  <div class="hud-fps" data-r="fps"></div>

  <div class="hud-feed" data-r="feed"></div>

  <div class="hud-vitals">
    <div class="money gl" data-r="money">$0</div>
    <div class="vitals-row">
      <div class="vital gl" data-r="hpBox" data-lv="0"><span class="vital-ico">${svgIcon('health')}</span><span class="vital-num" data-r="hp">100</span><span class="vital-lbl">生命</span><span class="vital-bar"><i data-r="hpBar"></i></span></div>
      <div class="vital gl" data-r="arBox" data-lv="0"><span class="vital-ico">${svgIcon('armor')}</span><span class="vital-num" data-r="ar">0</span><span class="vital-lbl">护甲</span><span class="vital-bar"><i data-r="arBar"></i></span></div>
    </div>
  </div>

  <div class="hud-arms">
    <div class="nades">
      <span class="nade none" data-r="nadeHE">${svgIcon('he')}<b>0</b></span>
      <span class="nade none" data-r="nadeFL">${svgIcon('flash')}<b>0</b></span>
      <span class="nade none" data-r="nadeSM">${svgIcon('smoke')}<b>0</b></span>
    </div>
    <div class="arms-row">
      <div class="ammo gl" data-r="ammoBox" data-lv="0">
        <div class="ammo-name" data-r="wName">—</div>
        <div class="ammo-nums"><span class="ammo-mag" data-r="mag"></span><span class="ammo-res" data-r="res"></span></div>
        <div class="ammo-ico" data-r="wIco"></div>
      </div>
      <div class="wlist gl" data-r="wlist"></div>
    </div>
  </div>

  <div class="hud-cross" data-r="cross"><i class="c-t"></i><i class="c-b"></i><i class="c-l"></i><i class="c-r"></i><i class="c-dot"></i></div>
  <div class="hud-hm" data-r="hm"><i></i><i></i><i></i><i></i></div>

  <div class="hud-prompt gl" data-r="prompt">
    <svg class="ring" viewBox="0 0 44 44"><circle class="ring-bg" cx="22" cy="22" r="${RING_R}"/><circle class="ring-fg" data-r="ringFg" cx="22" cy="22" r="${RING_R}"/></svg>
    <span class="prompt-txt" data-r="promptTxt"></span>
  </div>

  <div class="hud-announce" data-r="ann" data-kind="info">
    <div class="ann-kind" data-r="annKind"></div>
    <div class="ann-title" data-r="annTitle"></div>
    <div class="ann-line"></div>
    <div class="ann-sub" data-r="annSub"></div>
  </div>

  <div class="hud-death gl" data-r="death">
    <span class="death-ico">${svgIcon('headshot')}</span>
    <span class="death-txt">你被 <b data-r="deathKiller"></b> 击杀</span>
    <span class="death-wpn" data-r="deathWpn"></span>
    <span class="death-hs" data-r="deathHs">爆头</span>
  </div>
  <div class="hud-spec gl" data-r="spec">${svgIcon('eye')}<span data-r="specTxt"></span></div>
</div>
<div class="hud-board" data-r="board"></div>
<div class="hud-buy" data-r="buy"></div>
<div class="hud-pause" data-r="pause"></div>
<div class="hud-menu" data-r="menu"></div>
<div class="hud-loading" data-r="loading">
  <div class="load-inner">
    <div class="load-title">CS<span>3D</span><em>DUST LINE</em></div>
    <div class="load-bar"><i data-r="loadFill"></i></div>
    <div class="load-txt" data-r="loadTxt">正在加载…</div>
  </div>
</div>`;

    const r = (this.r = {});
    const list = this.root.querySelectorAll('[data-r]');
    for (let i = 0; i < list.length; i++) r[list[i].dataset.r] = list[i];
    this._rg = r.radar.getContext('2d');
    r.ringFg.style.strokeDasharray = RING_C.toFixed(2);
    r.ringFg.style.strokeDashoffset = RING_C.toFixed(2);
    // 加载层默认不显示：只有宿主调用 setLoading() 时才出现，避免盖住从未调用它的宿主页面
  }

  _bind() {
    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);

    this._onKey = (e) => {
      if (!this._c.buyOn) return;
      const code = e.keyCode;
      const n = code >= 49 && code <= 57 ? code - 48 : code >= 97 && code <= 105 ? code - 96 : 0;
      if (!n || !this._buy) return;
      const it = this._buy.items[n - 1];
      if (it) this._buyItem(it, n - 1);
    };
    window.addEventListener('keydown', this._onKey);

    // 界面音：只对 HUD 自己触发的交互发声（hover / click / 购买）
    const over = (e) => {
      const b = e.target.closest ? e.target.closest('button, .buy-item') : null;
      if (b !== this._hoverEl) {
        this._hoverEl = b;
        if (b) this._snd('uiHover');
      }
    };
    const click = (e) => {
      const b = e.target.closest ? e.target.closest('button') : null;
      if (b && !b.disabled) this._snd('uiClick');
    };
    this.root.addEventListener('mouseover', over);
    this.root.addEventListener('click', click);

    // 购买菜单：事件委托
    this.r.buy.addEventListener('click', (e) => {
      const row = e.target.closest('.buy-item');
      if (!row || !this._buy) return;
      const i = +row.dataset.i;
      const it = this._buy.items[i];
      if (it) this._buyItem(it, i);
    });

    // 主菜单
    this.r.menu.addEventListener('click', (e) => {
      const b = e.target.closest('.mbtn');
      if (b && this._menuOpts && this._menuOpts.onStart) this._menuOpts.onStart(b.dataset.mode);
    });

    // 暂停菜单
    this.r.pause.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'resume' && this._pauseOpts && this._pauseOpts.onResume) this._pauseOpts.onResume();
    });
  }

  _snd(name, a) {
    const au = this.audio;
    if (au && typeof au[name] === 'function') {
      try {
        au[name](a);
      } catch (_) {
        /* 界面音失败不影响界面 */
      }
    }
  }

  _resize() {
    this._dpr = Math.min(2, window.devicePixelRatio || 1);
    const css = this.r.radarBox.clientWidth || 196;
    this._rpx = Math.max(64, Math.round(css * this._dpr));
    this._coneGrad = null;
    this._rFont = `700 ${Math.round(11 * this._dpr)}px ${UI_FONT}`;
  }

  // ───────────── 缓存写入助手 ─────────────
  _cls(el, key, name, on) {
    if (this._c[key] !== on) {
      this._c[key] = on;
      el.classList.toggle(name, on);
    }
  }

  _attr(el, key, name, v) {
    if (this._c[key] !== v) {
      this._c[key] = v;
      el.setAttribute(name, v);
    }
  }

  /** 重启 CSS 关键帧动画。 */
  _replay(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  _hudVisible(on) {
    this._cls(this.r.hud, 'hudVis', 'off', !on);
  }

  // ───────────── 每帧 ─────────────
  update(s, dt) {
    if (!s) return;
    const c = this._c;
    const r = this.r;
    this._up += dt || 0.016;

    // 存活
    if (s.alive !== undefined && s.alive !== c.alive) {
      const wasDead = c.alive === false;
      c.alive = s.alive;
      r.hud.classList.toggle('dead', !s.alive);
      if (s.alive && wasDead) this.showDeath(null);
    }

    // 生命
    if (s.hp !== undefined && s.hp !== c.hp) {
      c.hp = s.hp;
      const hp = Math.max(0, Math.ceil(s.hp));
      r.hp.textContent = hp;
      const lv = hp > 50 ? 0 : hp > 25 ? 1 : hp > 0 ? 2 : 3;
      if (lv !== c.hpLv) {
        c.hpLv = lv;
        r.hpBox.dataset.lv = lv;
      }
      if (hp !== c.hpW) {
        c.hpW = hp;
        r.hpBar.style.transform = `scaleX(${hp / 100})`;
      }
      const low = hp > 0 && hp <= 30;
      if (low !== c.low) {
        c.low = low;
        r.vig.classList.toggle('low', low);
      }
      const v = low ? Math.round((0.25 + 0.75 * (1 - hp / 30)) * 20) / 20 : 0;
      if (v !== c.vigLv) {
        c.vigLv = v;
        r.vig.style.setProperty('--lv', v);
      }
    }

    // 护甲
    if (s.armor !== undefined && s.armor !== c.armor) {
      c.armor = s.armor;
      const ar = Math.max(0, Math.ceil(s.armor));
      r.ar.textContent = ar;
      if (ar !== c.arW) {
        c.arW = ar;
        r.arBar.style.transform = `scaleX(${Math.min(1, ar / 100)})`;
      }
      const lv = ar > 0 ? 0 : 1;
      if (lv !== c.arLv) {
        c.arLv = lv;
        r.arBox.dataset.lv = lv;
      }
    }

    // 金钱
    if (s.money !== undefined && s.money !== c.money) {
      c.money = s.money;
      r.money.textContent = '$' + s.money;
    }

    // 武器 / 弹药
    if (s.weapons) this._syncWeapons(s.weapons);
    const wn = s.weapon && s.weapon.name ? s.weapon.name : this._cur ? this._cur.name || this._cur.id || '' : '';
    if (wn !== c.wName) {
      c.wName = wn;
      r.wName.textContent = wn || '—';
    }

    // 手雷
    const g = s.grenades;
    if (g) {
      this._nade(r.nadeHE, 'nhe', g.he | 0);
      this._nade(r.nadeFL, 'nfl', g.flash | 0);
      this._nade(r.nadeSM, 'nsm', g.smoke | 0);
    }

    // 开镜 / 准星
    if (s.scoped !== undefined) {
      const on = s.scoped > 0.5;
      if (on !== c.scoped) {
        c.scoped = on;
        r.scope.classList.toggle('on', on);
      }
    }
    if (s.spread !== undefined) {
      const gap = Math.round((3 + clamp01(s.spread) * 26) * 2) / 2;
      if (gap !== c.gap) {
        c.gap = gap;
        r.cross.style.setProperty('--g', gap + 'px');
      }
    }
    const showCross = s.crosshair !== false && !c.scoped && c.alive !== false;
    this._cls(r.cross, 'crossShow', 'hide', !showCross);

    // 回合 / 比分 / 计时
    const rd = s.round;
    if (rd) {
      if (rd.scoreCT !== c.scoreCT) {
        c.scoreCT = rd.scoreCT;
        r.scoreCT.textContent = rd.scoreCT;
      }
      if (rd.scoreT !== c.scoreT) {
        c.scoreT = rd.scoreT;
        r.scoreT.textContent = rd.scoreT;
      }
      if (rd.side !== c.side) {
        c.side = rd.side;
        r.teamCT.classList.toggle('mine', rd.side === 'CT');
        r.teamT.classList.toggle('mine', rd.side === 'T');
        r.tagCT.textContent = rd.side === 'CT' ? '你的阵营' : '';
        r.tagT.textContent = rd.side === 'T' ? '你的阵营' : '';
        r.hud.dataset.side = rd.side || '';
      }
      if (rd.round !== c.round || rd.maxRounds !== c.maxRounds) {
        c.round = rd.round;
        c.maxRounds = rd.maxRounds;
        r.round.textContent = `第 ${rd.round ?? 1} / ${rd.maxRounds ?? 15} 回合`;
      }
      this._attr(r.clock, 'phase', 'data-phase', rd.phase || 'live');
    }

    // 炸弹
    const b = s.bomb;
    let planted = false;
    if (b) {
      const st = b.state || 'none';
      const site = b.site || '';
      planted = st === 'planted';
      if (st !== c.bombState || site !== c.bombSite) {
        c.bombState = st;
        c.bombSite = site;
        r.bombInd.dataset.state = st;
        r.bombTxt.textContent = (BOMB_TEXT[st] || '') + (planted && site ? ` · ${site} 点` : '');
      }
      if (planted && b.timeLeft !== undefined) {
        const q = Math.round(clamp01(b.timeLeft / BOMB_MAX) * 250) / 250;
        if (q !== c.bombW) {
          c.bombW = q;
          r.bombBar.style.transform = `scaleX(${q})`;
        }
      }
    }
    if (rd) {
      const t = planted ? b.timeLeft : rd.time;
      if (t !== undefined) {
        const sec = Math.max(0, Math.ceil(t));
        if (sec !== c.sec) {
          c.sec = sec;
          r.time.textContent = clockText(sec);
          const urgent = planted || (rd.phase === 'live' && sec <= 10);
          if (urgent !== c.urgent) {
            c.urgent = urgent;
            r.clock.classList.toggle('urgent', urgent);
          }
        }
      }
    }

    // 互动提示 + 进度环
    const p = s.prompt;
    if (p !== undefined) {
      const has = !!p;
      if (has !== c.promptOn) {
        c.promptOn = has;
        r.prompt.classList.toggle('on', has);
      }
      if (p) {
        if (p.text !== c.promptTxt) {
          c.promptTxt = p.text;
          r.promptTxt.innerHTML = keycap(p.text || '');
        }
        const q = Math.round(clamp01(p.progress || 0) * 500) / 500;
        if (q !== c.promptP) {
          c.promptP = q;
          r.ringFg.style.strokeDashoffset = (RING_C * (1 - q)).toFixed(2);
        }
      }
    }

    // 观战
    const sp = s.spectating;
    if (sp !== undefined) {
      const name = sp ? sp.name || '' : '';
      if (name !== c.specName) {
        c.specName = name;
        r.spec.classList.toggle('on', !!name);
        if (name) r.specTxt.textContent = '正在观战 ' + name;
      }
    }

    // 帧率（0.5s 采样一次，避免数字抖动）
    if (s.fps !== undefined) {
      this._fpsAcc += dt || 0.016;
      if (c.fps === undefined || this._fpsAcc >= 0.5) {
        this._fpsAcc = 0;
        const f = Math.round(s.fps);
        if (f !== c.fps) {
          c.fps = f;
          r.fps.textContent = f + ' FPS';
        }
      }
    }

    // 雷达
    if (s.radar) this._drawRadar(s.radar, b, c.side);
  }

  _nade(el, key, n) {
    if (this._c[key] !== n) {
      this._c[key] = n;
      el.classList.toggle('none', n <= 0);
      el.lastElementChild.textContent = n;
    }
  }

  /** 武器列表：行增删 + 逐字段增量写入（不重建 innerHTML）。 */
  _syncWeapons(ws) {
    const rows = this._w;
    const r = this.r;
    const c = this._c;
    const n = ws.length;
    while (rows.length < n) rows.push(this._makeWRow());
    let cur = null;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (i >= n) {
        if (!row.hidden) {
          row.hidden = true;
          row.el.hidden = true;
        }
        continue;
      }
      const w = ws[i];
      if (row.hidden) {
        row.hidden = false;
        row.el.hidden = false;
      }
      if (row.id !== w.id) {
        row.id = w.id;
        row.ico.innerHTML = svgIcon(iconForWeapon(w));
        row.name.textContent = w.name || w.id || '';
        row.slot.textContent = w.slot ?? i + 1;
      }
      const a = w.ammo;
      const mag = a ? a.mag : -1;
      const res = a ? a.reserve : -1;
      if (mag !== row.mag || res !== row.res) {
        row.mag = mag;
        row.res = res;
        row.ammo.textContent = a ? mag + ' / ' + res : '';
      }
      const act = !!w.active;
      if (act !== row.active) {
        row.active = act;
        row.el.classList.toggle('active', act);
      }
      if (act) cur = w;
    }
    this._cur = cur;

    const mag = cur && cur.ammo ? cur.ammo.mag : -1;
    const res = cur && cur.ammo ? cur.ammo.reserve : -1;
    if (mag !== c.mag) {
      c.mag = mag;
      r.mag.textContent = mag < 0 ? '' : mag;
    }
    if (res !== c.res) {
      c.res = res;
      r.res.textContent = res < 0 ? '' : res;
    }
    const lv = mag < 0 ? 0 : mag === 0 ? 2 : mag <= Math.max(1, Math.ceil(res * 0.25)) ? 1 : 0;
    this._attr(r.ammoBox, 'magLv', 'data-lv', lv);
    this._cls(r.ammoBox, 'noAmmo', 'noammo', mag < 0);
    const ico = cur ? iconForWeapon(cur) : '';
    if (ico !== c.wIco) {
      c.wIco = ico;
      r.wIco.innerHTML = ico ? svgIcon(ico) : '';
    }
  }

  _makeWRow() {
    const el = document.createElement('div');
    el.className = 'wrow';
    el.innerHTML = '<span class="w-slot"></span><span class="w-ico"></span><span class="w-name"></span><span class="w-ammo"></span>';
    this.r.wlist.appendChild(el);
    return {
      el,
      slot: el.children[0],
      ico: el.children[1],
      name: el.children[2],
      ammo: el.children[3],
      id: undefined,
      mag: undefined,
      res: undefined,
      active: false,
      hidden: false,
    };
  }

  // ───────────── 雷达 ─────────────
  /** 一次性设置地图：墙体/包点底图缓存到离屏 canvas。 */
  setMap(map) {
    this._map = map || null;
    this._buildBase();
  }

  /** 雷达缩放：半径对应的世界米数（默认 30）。 */
  setRadarRange(meters) {
    const v = +meters;
    if (v > 0 && v !== this._radarRange) {
      this._radarRange = v;
      this._coneGrad = null;
    }
  }

  _buildBase() {
    const m = this._map;
    this._base = null;
    if (!m || !m.bounds) return;
    const b = m.bounds;
    const w = Math.max(1, b.maxX - b.minX);
    const h = Math.max(1, b.maxZ - b.minZ);
    let ppm = 6;
    const maxDim = Math.max(w, h);
    if (maxDim * ppm > 2048) ppm = 2048 / maxDim;

    const cv = document.createElement('canvas');
    cv.width = Math.ceil(w * ppm);
    cv.height = Math.ceil(h * ppm);
    const g = cv.getContext('2d');
    g.scale(ppm, ppm);
    g.translate(-b.minX, -b.minZ);

    // 场地
    g.fillStyle = 'rgba(30,42,54,0.62)';
    g.fillRect(b.minX, b.minZ, w, h);
    // 5m 网格
    g.strokeStyle = 'rgba(170,205,235,0.09)';
    g.lineWidth = 1 / ppm;
    g.beginPath();
    for (let x = Math.ceil(b.minX / 5) * 5; x <= b.maxX; x += 5) {
      g.moveTo(x, b.minZ);
      g.lineTo(x, b.maxZ);
    }
    for (let z = Math.ceil(b.minZ / 5) * 5; z <= b.maxZ; z += 5) {
      g.moveTo(b.minX, z);
      g.lineTo(b.maxX, z);
    }
    g.stroke();
    // 边界
    g.strokeStyle = 'rgba(190,220,245,0.5)';
    g.lineWidth = 2.5 / ppm;
    g.strokeRect(b.minX, b.minZ, w, h);

    // 墙体 / 掩体：高墙实心，矮掩体半透明
    const solids = m.solids || [];
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      const sw = s.maxX - s.minX;
      const sh = s.maxZ - s.minZ;
      if (sw <= 0 || sh <= 0) continue;
      const tall = (s.h ?? 3) >= 2;
      g.fillStyle = tall ? 'rgba(176,206,232,0.36)' : 'rgba(176,206,232,0.17)';
      g.fillRect(s.minX, s.minZ, sw, sh);
      g.strokeStyle = tall ? 'rgba(222,238,250,0.78)' : 'rgba(222,238,250,0.36)';
      g.lineWidth = (tall ? 1.4 : 1) / ppm;
      g.strokeRect(s.minX, s.minZ, sw, sh);
    }

    // 包点：虚线圈
    const sites = m.sites || [];
    g.setLineDash([1.4, 1.1]);
    g.lineWidth = 1.4 / ppm;
    for (let i = 0; i < sites.length; i++) {
      const st = sites[i];
      g.fillStyle = 'rgba(224,160,48,0.10)';
      g.strokeStyle = 'rgba(224,160,48,0.75)';
      g.beginPath();
      g.arc(st.x, st.z, st.r || 4, 0, TAU);
      g.fill();
      g.stroke();
    }
    g.setLineDash([]);

    this._base = cv;
    this._basePpm = ppm;
  }

  _drawRadar(rd, bomb, side) {
    const cv = this.r.radar;
    const g = this._rg;
    const u = this._dpr;
    const px = this._rpx;
    if (cv.width !== px) {
      cv.width = px;
      cv.height = px;
    }
    const R = px / 2;
    const k = R / (rd.range > 0 ? rd.range : this._radarRange);
    const yaw = rd.yaw || 0;
    const x0 = rd.x || 0;
    const z0 = rd.z || 0;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const lim = R - 7 * u;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, px, px);
    g.save();
    g.beginPath();
    g.arc(R, R, R - u, 0, TAU);
    g.clip();

    g.fillStyle = 'rgba(9,13,18,0.6)';
    g.fillRect(0, 0, px, px);

    // 底图（旋转：玩家朝向朝上）
    if (this._base) {
      const s = k / this._basePpm;
      g.save();
      g.translate(R, R);
      g.rotate(yaw);
      g.scale(s, s);
      g.translate(-x0, -z0);
      g.drawImage(this._base, 0, 0);
      g.restore();
    }

    // 视野扇形
    if (!this._coneGrad) {
      const cg = g.createRadialGradient(R, R, 0, R, R, R * 0.72);
      cg.addColorStop(0, 'rgba(255,255,255,0.22)');
      cg.addColorStop(1, 'rgba(255,255,255,0)');
      this._coneGrad = cg;
    }
    g.fillStyle = this._coneGrad;
    g.beginPath();
    g.moveTo(R, R);
    g.arc(R, R, R * 0.72, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62);
    g.closePath();
    g.fill();

    // 包点字母（保持正向）
    const m = this._map;
    g.font = this._rFont;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (m && m.sites) {
      g.fillStyle = 'rgba(240,190,90,0.95)';
      for (let i = 0; i < m.sites.length; i++) {
        const st = m.sites[i];
        const dx = st.x - x0;
        const dz = st.z - z0;
        const sx = R + (dx * cs - dz * sn) * k;
        const sy = R + (dx * sn + dz * cs) * k;
        if ((sx - R) * (sx - R) + (sy - R) * (sy - R) < lim * lim) g.fillText(st.name, sx, sy);
      }
    }

    // 队友
    const allyCol = side === 'T' ? TE : CT;
    const al = rd.allies;
    if (al) {
      for (let i = 0; i < al.length; i++) {
        const a = al[i];
        const dx = a.x - x0;
        const dz = a.z - z0;
        let sx = R + (dx * cs - dz * sn) * k;
        let sy = R + (dx * sn + dz * cs) * k;
        const ex = sx - R;
        const ey = sy - R;
        const d = Math.sqrt(ex * ex + ey * ey);
        if (a.alive === false) {
          if (d > lim) continue;
          g.strokeStyle = 'rgba(170,180,190,0.7)';
          g.lineWidth = 1.4 * u;
          const q = 2.6 * u;
          g.beginPath();
          g.moveTo(sx - q, sy - q);
          g.lineTo(sx + q, sy + q);
          g.moveTo(sx + q, sy - q);
          g.lineTo(sx - q, sy + q);
          g.stroke();
          continue;
        }
        if (d > lim) {
          const f = lim / d;
          sx = R + ex * f;
          sy = R + ey * f;
        }
        g.save();
        g.translate(sx, sy);
        g.rotate(yaw - (a.yaw || 0));
        g.beginPath();
        g.moveTo(0, -5 * u);
        g.lineTo(3.8 * u, 4 * u);
        g.lineTo(0, 2.2 * u);
        g.lineTo(-3.8 * u, 4 * u);
        g.closePath();
        g.fillStyle = allyCol;
        g.fill();
        g.lineWidth = u;
        g.strokeStyle = 'rgba(0,0,0,0.6)';
        g.stroke();
        g.restore();
        if (a.bomb) {
          g.fillStyle = AMBER;
          g.fillRect(sx + 4 * u, sy - 7 * u, 3.4 * u, 3.4 * u);
        }
      }
    }

    // 敌人：仅 visible 时显示
    const en = rd.enemies;
    if (en) {
      g.fillStyle = RED;
      g.strokeStyle = 'rgba(0,0,0,0.65)';
      g.lineWidth = u;
      for (let i = 0; i < en.length; i++) {
        const e = en[i];
        if (!e.visible || e.alive === false) continue;
        const dx = e.x - x0;
        const dz = e.z - z0;
        const sx = R + (dx * cs - dz * sn) * k;
        const sy = R + (dx * sn + dz * cs) * k;
        const ex = sx - R;
        const ey = sy - R;
        if (ex * ex + ey * ey > lim * lim) continue;
        g.beginPath();
        g.arc(sx, sy, 3.4 * u, 0, TAU);
        g.fill();
        g.stroke();
      }
    }

    // 炸弹
    if (bomb && bomb.x !== undefined && bomb.z !== undefined) {
      const st = bomb.state;
      if (st === 'planted' || st === 'dropped') {
        const dx = bomb.x - x0;
        const dz = bomb.z - z0;
        let sx = R + (dx * cs - dz * sn) * k;
        let sy = R + (dx * sn + dz * cs) * k;
        const ex = sx - R;
        const ey = sy - R;
        const d = Math.sqrt(ex * ex + ey * ey);
        if (d > lim) {
          const f = lim / d;
          sx = R + ex * f;
          sy = R + ey * f;
        }
        if (st === 'planted') {
          const ph = this._up % 0.9 / 0.9;
          g.strokeStyle = 'rgba(255,83,64,' + (1 - ph).toFixed(2) + ')';
          g.lineWidth = 1.6 * u;
          g.beginPath();
          g.arc(sx, sy, (4 + ph * 9) * u, 0, TAU);
          g.stroke();
          g.fillStyle = RED;
        } else {
          g.fillStyle = AMBER;
        }
        const q = 3.6 * u;
        g.beginPath();
        g.moveTo(sx, sy - q);
        g.lineTo(sx + q, sy);
        g.lineTo(sx, sy + q);
        g.lineTo(sx - q, sy);
        g.closePath();
        g.fill();
        g.lineWidth = u;
        g.strokeStyle = 'rgba(0,0,0,0.7)';
        g.stroke();
      }
    }

    // 自己
    g.beginPath();
    g.moveTo(R, R - 6.5 * u);
    g.lineTo(R + 4.8 * u, R + 5 * u);
    g.lineTo(R, R + 2.6 * u);
    g.lineTo(R - 4.8 * u, R + 5 * u);
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
    g.lineWidth = 1.2 * u;
    g.strokeStyle = 'rgba(0,0,0,0.75)';
    g.stroke();

    // 北向标记（世界 -Z）
    g.fillStyle = 'rgba(210,228,245,0.9)';
    g.fillText('N', R + sn * (R - 10 * u), R - cs * (R - 10 * u));

    g.restore();
  }

  // ───────────── 事件：击杀信息 / 命中 / 受伤 / 公告 / 闪光 ─────────────
  killFeed(k) {
    if (!k) return;
    const feed = this.r.feed;
    const me = this.playerName;
    const killer = k.killer ?? '';
    const victim = k.victim ?? '';
    const isMe = killer === me || victim === me || killer === '你' || victim === '你';
    const iDied = victim === me || victim === '你';

    const el = document.createElement('div');
    el.className = 'kf' + (isMe ? ' me' : '') + (iDied ? ' dead' : '');
    el.innerHTML =
      `<span class="kf-n ${teamCls(k.killerTeam)}">${esc(killer)}</span>` +
      `<span class="kf-w">${svgIcon(iconForWeapon(k.weapon))}</span>` +
      (k.wallbang ? `<span class="kf-x" title="穿墙">${svgIcon('wallbang')}</span>` : '') +
      (k.headshot ? `<span class="kf-hs" title="爆头">${svgIcon('headshot')}</span>` : '') +
      `<span class="kf-n ${teamCls(k.victimTeam)}">${esc(victim)}</span>`;
    feed.appendChild(el);
    while (feed.children.length > 5) feed.removeChild(feed.firstElementChild);
    setTimeout(() => el.classList.add('out'), 6000);
    setTimeout(() => el.remove(), 6400);
  }

  hitMarker(o = {}) {
    const el = this.r.hm;
    el.className = 'hud-hm' + (o.headshot ? ' hs' : '') + (o.kill ? ' kill' : '');
    void el.offsetWidth; // 重启关键帧
    el.classList.add('on');
  }

  damage(d) {
    if (!d) return;
    const arcs = this.r.dmg.children;
    const el = arcs[(this._dmgI = (this._dmgI + 1) % arcs.length)];
    el.style.setProperty('--a', Math.round(((d.fromAngle || 0) * 180) / Math.PI) + 'deg');
    this._replay(el, 'on');

    const h = this.r.hurt;
    h.style.setProperty('--h', Math.min(1, 0.4 + (d.amount || 0) / 70).toFixed(2));
    this._replay(h, 'on');
  }

  announce(a) {
    if (!a) return;
    const r = this.r;
    const kind = KIND_TEXT[a.kind] ? a.kind : 'info';
    r.ann.dataset.kind = kind;
    r.annKind.textContent = KIND_TEXT[kind];
    r.annTitle.textContent = a.title || '';
    r.annSub.textContent = a.sub || '';
    r.ann.classList.remove('show');
    void r.ann.offsetWidth;
    r.ann.classList.add('show');
    clearTimeout(this._tAnn);
    this._tAnn = setTimeout(() => r.ann.classList.remove('show'), (a.duration || 3) * 1000);
  }

  flash(strength = 1) {
    const el = this.r.flash;
    const s = clamp01(strength);
    el.style.transition = 'none';
    el.style.opacity = s;
    void el.offsetWidth;
    el.style.transition = `opacity ${(1.2 + s * 2.8).toFixed(2)}s cubic-bezier(.2,.6,.3,1)`;
    el.style.opacity = 0;
  }

  // ───────────── 事件：死亡 / 观战 ─────────────
  showDeath(info) {
    const r = this.r;
    const on = !!info;
    if (on) {
      r.deathKiller.textContent = info.killer || '未知';
      r.deathWpn.innerHTML = info.weapon ? svgIcon(iconForWeapon(info.weapon)) : '';
      r.deathHs.style.display = info.headshot ? '' : 'none';
    }
    if (on !== this._c.deathOn) {
      this._c.deathOn = on;
      r.death.classList.toggle('on', on);
    }
  }

  // ───────────── 事件：计分板 ─────────────
  showScoreboard(show, rows) {
    if (rows) this._rows = rows;
    const on = !!show;
    const el = this.r.board;
    if (on !== this._c.boardOn) {
      this._c.boardOn = on;
      el.classList.toggle('on', on);
    }
    if (on) el.innerHTML = this._boardHTML();
  }

  _boardHTML() {
    const c = this._c;
    const rows = this._rows || [];
    // MVP：击杀最多的人（并列时取死亡少的；再并列取伤害高的）。双方各算一个，全场最高者加星标。
    let mvp = null;
    for (const x of rows) {
      if (!mvp
        || (x.kills || 0) > (mvp.kills || 0)
        || ((x.kills || 0) === (mvp.kills || 0) && (x.deaths ?? 0) < (mvp.deaths ?? 0))
        || ((x.kills || 0) === (mvp.kills || 0) && (x.deaths ?? 0) === (mvp.deaths ?? 0) && (x.damage || 0) > (mvp.damage || 0))) mvp = x;
    }
    const hasMvp = mvp && (mvp.kills || 0) > 0;
    const team = (side) => {
      const list = rows.filter((x) => x.team === side).sort((a, b) => (b.kills || 0) - (a.kills || 0));
      const alive = list.filter((x) => x.alive !== false).length;
      const body = list.length
        ? list
            .map(
              (x, i) =>
                `<div class="brow${x.isPlayer ? ' me' : ''}${x.alive === false ? ' dead' : ''}${hasMvp && x === mvp ? ' mvp' : ''}">` +
                `<span class="b-rank">${i + 1}</span>` +
                `<span class="b-name">${esc(x.name)}${x.isPlayer ? '<em>你</em>' : ''}${hasMvp && x === mvp ? '<i class="b-mvp">MVP</i>' : ''}</span>` +
                `<span class="b-num">${x.kills ?? 0}</span>` +
                `<span class="b-num">${x.deaths ?? 0}</span>` +
                `<span class="b-num b-money">$${x.money ?? 0}</span>` +
                `<span class="b-num">${x.ping ?? 0}<small>ms</small></span>` +
                `<span class="b-state">${x.alive === false ? '阵亡' : '存活'}</span></div>`,
            )
            .join('')
        : '<div class="b-empty">暂无玩家数据</div>';
      return (
        `<div class="board-team ${side === 'CT' ? 'ct' : 't'}">` +
        `<div class="bt-head"><span class="bt-name">${TEAM_NAME[side]}</span>` +
        `<span class="bt-score">${side === 'CT' ? c.scoreCT ?? 0 : c.scoreT ?? 0}</span>` +
        `<span class="bt-count">${alive} / ${list.length} 存活</span></div>` +
        `<div class="brow bhead"><span class="b-rank">#</span><span class="b-name">玩家</span><span class="b-num">击杀</span>` +
        `<span class="b-num">死亡</span><span class="b-num">金钱</span><span class="b-num">延迟</span><span class="b-state">状态</span></div>` +
        body +
        '</div>'
      );
    };
    return (
      '<div class="board-panel gl">' +
      '<div class="board-head">' +
      '<span class="board-title">计分板</span>' +
      `<span class="board-score"><b class="ct">${c.scoreCT ?? 0}</b><i>:</i><b class="t">${c.scoreT ?? 0}</b></span>` +
      `<span class="board-meta">第 ${c.round ?? 1} / ${c.maxRounds ?? 15} 回合 · ${clockText(c.sec ?? 0)}</span>` +
      '</div>' +
      team('CT') +
      team('T') +
      '</div>'
    );
  }

  // ───────────── 事件：购买菜单 ─────────────
  showBuyMenu(show, opts) {
    const on = !!show;
    const el = this.r.buy;
    if (on !== this._c.buyOn) {
      this._c.buyOn = on;
      el.classList.toggle('on', on);
    }
    if (!on) {
      this._buy = null;
      return;
    }
    const o = opts || {};
    const items = o.items || [];
    this._buy = { items, onBuy: o.onBuy };

    // 按 slot 分组，组内保持传入顺序；数字键 = 全局序号
    const groups = new Map();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const key = it.slot ?? 0;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ it, i });
    }
    const keys = [...groups.keys()].sort((a, b) => a - b);
    let body = '';
    for (const key of keys) {
      body += `<div class="buy-group"><div class="bg-title">${SLOT_NAME[key] || '其它'}</div>`;
      for (const { it, i } of groups.get(key)) {
        const cls = it.owned ? ' owned' : it.afford === false ? ' poor' : '';
        body +=
          `<button class="buy-item${cls}" data-i="${i}"${it.owned ? ' disabled' : ''}>` +
          `<span class="bi-key">${i + 1}</span>` +
          `<span class="bi-ico">${svgIcon(iconForWeapon(it))}</span>` +
          `<span class="bi-main"><b>${esc(it.name)}</b><i>${esc(it.desc || '')}</i></span>` +
          `<span class="bi-price">${it.owned ? '已拥有' : '$' + (it.price ?? 0)}</span>` +
          '</button>';
      }
      body += '</div>';
    }
    el.innerHTML =
      '<div class="buy-panel gl">' +
      `<div class="buy-head"><span class="buy-title">购买菜单</span><span class="buy-money">$${o.money ?? 0}</span></div>` +
      `<div class="buy-body">${body || '<div class="b-empty">暂无可购买物品</div>'}</div>` +
      '<div class="buy-foot">数字键 1–9 快速购买 · 点击条目购买 · 按 B 关闭</div>' +
      '</div>';
  }

  _buyItem(it, i) {
    if (!this._buy) return;
    const rows = this.r.buy.querySelectorAll('.buy-item');
    const row = rows[i];
    if (it.owned) {
      this._snd('buyFail');
      if (row) this._replay(row, 'shake');
      return;
    }
    if (it.afford === false) {
      this._snd('buyFail');
      if (row) this._replay(row, 'shake');
    } else {
      this._snd('buy');
      if (row) this._replay(row, 'bought');
    }
    if (this._buy.onBuy) this._buy.onBuy(it.id);
  }

  // ───────────── 事件：暂停菜单 ─────────────
  showPause(show, opts) {
    const on = !!show;
    const el = this.r.pause;
    this._pauseOpts = on ? opts || {} : null;
    if (on !== this._c.pauseOn) {
      this._c.pauseOn = on;
      el.classList.toggle('on', on);
    }
    if (!on) return;
    el.innerHTML =
      '<div class="pause-panel gl">' +
      '<div class="pause-title">已暂停</div>' +
      '<div class="pause-sub">调整设置后点击继续，返回对局</div>' +
      '<div class="set-host"></div>' +
      '<div class="pause-actions"><button class="btn primary" data-act="resume">继续游戏</button></div>' +
      '</div>';
    const o = opts || {};
    this._buildSettings(el.querySelector('.set-host'), o.settings, o.onChange);
  }

  // ───────────── 事件：主菜单 ─────────────
  showMenu(show, opts) {
    const on = !!show;
    const el = this.r.menu;
    this._menuOpts = on ? opts || {} : null;
    if (on !== this._c.menuOn) {
      this._c.menuOn = on;
      el.classList.toggle('on', on);
    }
    this._hudVisible(!on);
    if (!on) return;
    const o = opts || {};
    el.innerHTML =
      '<div class="menu-bg"></div>' +
      '<div class="menu-wrap">' +
      '<div class="menu-hero">' +
      '<div class="menu-logo">CS<span>3D</span><em>DUST LINE</em></div>' +
      '<div class="menu-tag">Three.js 战术射击 Demo · 零外部素材</div>' +
      '<div class="menu-btns">' +
      '<button class="mbtn primary" data-mode="classic"><b>开始对局</b><i>5v5 炸弹模式 · 人机对战</i></button>' +
      '<button class="mbtn" data-mode="dm"><b>团队死斗</b><i>无限重生 · 练枪</i></button>' +
      '<button class="mbtn" data-mode="practice"><b>训练场</b><i>熟悉地图与弹道</i></button>' +
      '</div>' +
      '<div class="menu-foot">选择模式开始 · 对局中按 Esc 暂停</div>' +
      '</div>' +
      '<div class="menu-side">' +
      '<div class="mp"><div class="mp-title">设置</div><div class="set-host"></div></div>' +
      '<div class="mp"><div class="mp-title">操作说明</div>' +
      '<div class="keys">' +
      '<div><span class="kk"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span><span>移动</span></div>' +
      '<div><span class="kk"><kbd>鼠标</kbd></span><span>瞄准 · 左键开火</span></div>' +
      '<div><span class="kk"><kbd>R</kbd></span><span>换弹</span></div>' +
      '<div><span class="kk"><kbd>1</kbd>–<kbd>5</kbd><kbd>Q</kbd></span><span>切换武器</span></div>' +
      '<div><span class="kk"><kbd>G</kbd></span><span>投掷手雷</span></div>' +
      '<div><span class="kk"><kbd>E</kbd></span><span>互动 · 拆除炸弹</span></div>' +
      '<div><span class="kk"><kbd>B</kbd></span><span>购买菜单</span></div>' +
      '<div><span class="kk"><kbd>Tab</kbd></span><span>计分板</span></div>' +
      '<div><span class="kk"><kbd>Esc</kbd></span><span>暂停</span></div>' +
      '</div></div>' +
      '</div>' +
      '</div>';
    this._buildSettings(el.querySelector('.set-host'), o.settings, o.onSettings);
  }

  // ───────────── 设置表单（暂停菜单与主菜单共用） ─────────────
  _buildSettings(host, settings, onChange) {
    const s = settings || {};
    const kSens = pickKey(s, ['sensitivity', 'sens', 'mouseSensitivity'], 'sensitivity');
    const kVol = pickKey(s, ['volume', 'masterVolume', 'vol'], 'volume');
    const kQ = pickKey(s, ['quality', 'graphics', 'gfx'], 'quality');
    const kFov = pickKey(s, ['fov', 'viewFov', 'fieldOfView'], 'fov');
    const volScale = typeof s[kVol] === 'number' && s[kVol] > 1 ? 100 : 1;
    const qNum = typeof s[kQ] === 'number';
    const qIdx = qNum ? Math.max(0, Math.min(3, s[kQ] | 0)) : Math.max(0, QUALITY.indexOf(s[kQ]));
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    const sens = Math.max(0.1, Math.min(5, num(s[kSens], 1)));
    const vol = Math.max(0, Math.min(volScale, num(s[kVol], volScale === 100 ? 80 : 0.8)));
    const fov = Math.max(60, Math.min(110, num(s[kFov], 90)));

    host.innerHTML =
      '<div class="set-list">' +
      `<label class="set-row"><span class="set-lbl">鼠标灵敏度</span><input class="set-range" type="range" min="0.1" max="5" step="0.05" value="${sens}"><output class="set-val"></output></label>` +
      `<label class="set-row"><span class="set-lbl">主音量</span><input class="set-range" type="range" min="0" max="${volScale}" step="${volScale / 100}" value="${vol}"><output class="set-val"></output></label>` +
      `<div class="set-row"><span class="set-lbl">画质档位</span><div class="set-seg">${QUALITY.map(
        (q, i) => `<button type="button" data-q="${i}"${i === qIdx ? ' class="on"' : ''}>${QUALITY_TEXT[q]}</button>`,
      ).join('')}</div><output class="set-val"></output></div>` +
      `<label class="set-row"><span class="set-lbl">视野 FOV</span><input class="set-range" type="range" min="60" max="110" step="1" value="${fov}"><output class="set-val"></output></label>` +
      '</div>';

    const emit = (key, value) => {
      if (onChange) onChange(key, value);
    };
    const ranges = host.querySelectorAll('.set-range');
    // 与滑块一一对应：灵敏度 / 主音量 / FOV（画质是分段按钮，不走这里）
    const fmt = [(v) => v.toFixed(2), (v) => Math.round(v * (volScale === 100 ? 1 : 100)) + '%', (v) => Math.round(v) + '°'];
    const keys = [kSens, kVol, kFov];
    ranges.forEach((inp, i) => {
      const out = inp.nextElementSibling;
      const sync = () => {
        const v = +inp.value;
        out.textContent = fmt[i](v);
        const f = ((v - +inp.min) / (+inp.max - +inp.min)) * 100;
        inp.style.setProperty('--fill', f.toFixed(1) + '%');
      };
      sync();
      inp.addEventListener('input', () => {
        sync();
        emit(keys[i], +inp.value);
      });
    });
    const seg = host.querySelector('.set-seg');
    const qOut = seg.nextElementSibling;
    const qSync = (i) => {
      qOut.textContent = QUALITY_TEXT[QUALITY[i]];
    };
    qSync(qIdx);
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const i = +b.dataset.q;
      for (const x of seg.children) x.classList.toggle('on', x === b);
      qSync(i);
      emit(kQ, qNum ? i : QUALITY[i]);
    });
  }

  // ───────────── 事件：加载 ─────────────
  setLoading(progress01, text) {
    const r = this.r;
    const p = clamp01(progress01 || 0);
    const q = Math.round(p * 1000) / 10;
    if (q !== this._c.loadP) {
      this._c.loadP = q;
      r.loadFill.style.transform = `scaleX(${q / 100})`;
    }
    if (text !== undefined && text !== this._c.loadTxt) {
      this._c.loadTxt = text;
      r.loadTxt.textContent = text;
    }
    if (!this._c.loadOn) {
      this._c.loadOn = true;
      r.loading.classList.add('on');
      this._hudVisible(false);
    }
  }

  hideLoading() {
    if (this._c.loadOn !== false) {
      this._c.loadOn = false;
      this.r.loading.classList.remove('on');
      if (!this._c.menuOn) this._hudVisible(true);
    }
  }

  /** 卸载：移除监听。 */
  dispose() {
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('keydown', this._onKey);
    clearTimeout(this._tAnn);
    this.root.innerHTML = '';
  }
}
