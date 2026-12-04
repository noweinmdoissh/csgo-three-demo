# 模块契约（interfaces）

所有模块都是原生 ESM，浏览器直接加载，**零构建步骤、零外部素材**（贴图 Canvas 程序化生成，音效 WebAudio 实时合成）。
`three` 与 `three/addons/` 通过 index.html 的 importmap 映射到 `vendor/three/`。

约定：
- 坐标：X 东、Y 上、Z 南（three.js 默认右手系）。单位 = 米。
- 所有 `pos` 参数接受 `{x,y,z}` 形式的对象即可（不要求是 THREE.Vector3）。
- 任何模块不得访问网络、不得引入 vendor 之外的文件。

---

## 1. `src/core/audio.js` — 音效系统（全部实时合成）

```js
import { AudioSys } from './core/audio.js';
const audio = new AudioSys();
await audio.resume();                 // 首次用户手势后调用；可重复调用
audio.setMasterVolume(0.8);           // 0..1
audio.setListener(pos, forward, up);  // 每帧调用
audio.update(dt);                     // 每帧调用
```

所有一次性音效都是 `audio.play(name, opts)`，下面的语义化方法是它的语法糖，**必须全部实现**：

| 方法 | opts | 说明 |
|---|---|---|
| `shot(weaponId, {pos, own})` | weaponId: `'ak' \| 'm4' \| 'pistol' \| 'awp'` | `own=true` 表示玩家自己开枪（2D、响、带低频冲击）；否则 3D 定位、随距离衰减 |
| `dryFire({pos})` | | 空仓扣扳机 |
| `reload(weaponId, stage, {pos})` | stage: `'magOut' \| 'magIn' \| 'boltBack' \| 'boltFwd' \| 'boltRelease' \| 'magDrop' \| 'shellInsert' \| 'boltUp' \| 'boltDown' \| 'pinPull' \| 'pinPing' \| 'safetyClick'` | 换弹/拉栓/拔保险销的每个机械动作 |
| `shellCasing({pos, surface})` | surface: `'sand' \| 'stone' \| 'wood' \| 'metal'` | 弹壳落地 |
| `footstep(surface, {pos, run, own})` | | 脚步；`own` 为玩家自己的脚步（2D、略轻） |
| `land({pos, strength})` | strength 0..1 | 落地 |
| `jump({pos})` | | 起跳 |
| `hit(headshot, {pos})` | | 子弹击中身体；爆头音调更高更脆 |
| `hitMarker(headshot)` | | 命中反馈（2D UI 音） |
| `killConfirm()` | | 击杀确认（2D） |
| `hurt({amount})` | | 玩家受伤（2D 闷哼 + 低频冲击） |
| `death({pos})` | | 角色死亡 |
| `bulletImpact(surface, {pos})` | | 子弹打在墙/地上 |
| `bulletWhiz({pos})` | | 子弹从耳边飞过 |
| `knifeSwing({pos})`, `knifeHit({pos})` | | 挥刀 / 刀命中 |
| `grenadeBounce({pos})`, `grenadePin({pos})`, `grenadeThrow({pos})` | | 手雷 |
| `explosion({pos})` | | 手雷爆炸（大动态、低频、混响尾） |
| `bombBeep({pos, urgency})` | urgency 0..1 | 炸弹滴答，越接近爆炸越急 |
| `bombPlant({pos})`, `bombDefuseStart({pos})`, `bombDefused({pos})`, `bombExplode({pos})` | | 安放 / 拆除中滴答 / 拆除成功 / 爆炸 |
| `uiClick()`, `uiHover()`, `buy()`, `buyFail()`, `pickup()` | | 界面音（2D） |
| `roundStart()`, `roundWin()`, `roundLose()`, `matchWin()`, `matchLose()` | | 回合提示音（2D） |
| `countdownTick()` | | 冻结时间最后 3 秒的滴答 |
| `radio(kind)` | kind: `'go' \| 'plant' \| 'defuse' \| 'enemySpotted' \| 'bombDown' \| 'needBackup'` | 无线电：合成短促语音质感（滤波噪声 + 音节包络，不需要真实语音） |
| `ambience(on)` | | 沙漠风声底噪（循环） |

要求：
- 3D 音效用 `PannerNode`（`panningModel: 'HRTF'`，距离模型 inverse，refDistance≈4，rolloff≈1.2），距离越远高频越少（低通）。
- 一条全局合成混响（`ConvolverNode` + 程序生成的脉冲响应，约 1.4s 衰减）作为 send，总线末端带 `DynamicsCompressorNode` 防爆音。
- 同一时刻同名音效要限流（≥ 30ms 内不重复触发），总发声数有上限（> 48 路时丢弃最远/最轻的）。
- 不得抛异常：AudioContext 不可用或未 resume 时所有方法静默 no-op。
- 音色要有区分度：AK 沉闷厚重、M4 清脆紧凑、手枪短促、AWP 巨大轰鸣带长尾；脚步声按材质变化（沙地沙沙、木板咚咚、金属当啷、石头清脆）。

---

## 2. `src/ui/hud.js` — 界面层（DOM + CSS，叠在 WebGL 画布上）

```js
import { HUD } from './ui/hud.js';
const hud = new HUD(document.getElementById('ui'), { audio });   // audio 可选，用于界面音
hud.setMap({ bounds:{minX,minZ,maxX,maxZ}, solids:[{minX,minZ,maxX,maxZ,h}], sites:[{name:'A',x,z,r}] }); // 一次性，绘制雷达底图
hud.update(state, dt);                 // 每帧
```

`state`（每帧快照，字段都可选，缺省时对应元素保持上一帧/隐藏）：

```js
{
  hp: 100, armor: 100, alive: true, money: 800,
  weapon: { id:'ak', name:'AK-47', slot:1, icon:'rifle' },          // 当前武器
  weapons: [ { slot:1, id:'ak', name:'AK-47', icon:'rifle', ammo:{mag:30,reserve:90}, active:true }, ... ],
  grenades: { he:1, flash:0, smoke:1 },
  spread: 0.12,                      // 0..1 当前散布，驱动动态准星张开
  crosshair: true,
  scoped: 0,                         // 0..1 开镜程度（>0.5 时显示瞄准镜遮罩、隐藏准星）
  round: { phase:'freeze'|'live'|'planted'|'over', time: 115, scoreCT: 3, scoreT: 2, round: 6, maxRounds: 15, side:'CT'|'T' },
  bomb: { state:'carried'|'planted'|'dropped'|'defused'|'exploded'|'none', site:'A'|'B', timeLeft: 40, x, z },
  radar: { x, z, yaw, allies:[{x,z,yaw,alive,bomb}], enemies:[{x,z,visible,alive}] },
  prompt: { text:'按住 E 拆除炸弹', progress:0.4 } | null,
  spectating: null | { name:'Bot ivan' },
  fps: 60,
}
```

事件（宿主 → HUD）：

```js
hud.killFeed({ killer:'You', killerTeam:'CT', victim:'Bot vlad', victimTeam:'T', weapon:'ak', headshot:true, wallbang:false });
hud.hitMarker({ headshot:true, kill:false });
hud.damage({ amount: 27, fromAngle: 1.2 });     // fromAngle: 伤害来源相对玩家朝向的弧度（0=正前方，正值=右侧）
hud.announce({ title:'回合胜利', sub:'炸弹已拆除', kind:'win'|'lose'|'info'|'alert', duration: 3.5 });
hud.flash(strength);                             // 0..1 被闪光弹致盲（白屏淡出）
hud.showScoreboard(true|false, rows?);           // rows: [{name, team, kills, deaths, money, alive, ping, isPlayer}]
hud.showBuyMenu(true|false, { money, items, onBuy(id) }); // items: [{id, name, price, slot, icon, owned, afford, desc}]
hud.showPause(true|false, { settings, onChange(key,value), onResume() });
hud.showMenu(true|false, { onStart(mode), onSettings(key,value), settings });  // 主菜单
hud.showDeath({ killer:'Bot vlad', weapon:'ak', headshot:true });             // 死亡提示条
hud.setLoading(progress01, text);                // 启动加载进度（0..1）
hud.hideLoading();
```

要求：
- 风格参考 CS:GO 的信息布局但**原创视觉**：左下生命/护甲、右下弹药与武器列表、顶部居中比分+计时、左上雷达、右上击杀信息、中央动态准星。
- 雷达用 `<canvas>` 2D 绘制：底图（墙体轮廓）缓存到离屏 canvas，每帧只画动态点；支持旋转（玩家朝向朝上）与缩放。
- 准星随 `spread` 张开；命中时出现 hitmarker（爆头为红色）；受伤时屏幕边缘红色方向指示；低血量时屏幕边缘脉动红晕。
- 武器图标用内联 SVG 路径绘制（自绘轮廓，不用外部图片）。
- 所有动画用 CSS transition/keyframes + 少量 JS 补间；`update` 每帧调用必须极轻（只写变化了的 DOM）。
- 界面根节点 `#ui` 是 `position:fixed; inset:0; pointer-events:none`，只有菜单/计分板等交互元素开启 pointer-events。
- 样式写在 `src/ui/style.css`，由 index.html 的 `<link>` 引入；HUD 模块自身不再注入 style。
- 不得引用任何外部字体/图片/网络资源；字体用系统栈 `"Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`。

---

## 3. 全局约定（所有 game/anim 模块共用）

### 角度与方向
- `yaw`：绕 Y 轴旋转，弧度。**yaw = 0 朝 -Z（北）**，正值向左（西）转。
- `pitch`：弧度，**正值向上看**，范围 [-1.55, 1.55]。
- 朝向向量：`dir = (-sin(yaw)·cos(pitch), sin(pitch), -cos(yaw)·cos(pitch))`。
- 右向量：`right = (cos(yaw), 0, -sin(yaw))`。
- 水平前进向量：`fwd = (-sin(yaw), 0, -cos(yaw))`。

### 事件总线（`src/core/util.js` 的 `Bus`）
Game 持有一个 `bus`，各系统通过 `bus.on(name, fn)` 订阅、`bus.emit(name, payload)` 发布。事件名固定如下：

| 事件 | payload | 触发时机 |
|---|---|---|
| `shot` | `{actor, weapon, origin:{x,y,z}, dir:{x,y,z}, hits:[{point, normal, surface, actor?, part?}]}` | 每次开火（含玩家与 Bot；每个弹着点一条 hit） |
| `impact` | `{point:{x,y,z}, normal:{x,y,z}, surface:'sand'\|'stone'\|'wood'\|'metal', by:actor}` | 子弹打在场景上 |
| `hit` | `{victim:actor, attacker:actor, part:'head'\|'chest'\|'stomach'\|'arm'\|'leg', damage, headshot:bool, wallbang:bool, point:{x,y,z}, dir:{x,y,z}, weaponId}` | 子弹命中角色 |
| `kill` | `{victim, attacker, weaponId, headshot, wallbang, assist?}` | 角色死亡 |
| `reload` | `{actor, weapon, stage:'start'\|'magOut'\|'magIn'\|'boltBack'\|'boltFwd'\|'done'}` | 换弹阶段（音效/动画用） |
| `footstep` | `{actor, surface, run:bool}` | 脚步 |
| `jump` / `land` | `{actor, strength}` | 起跳 / 落地 |
| `weaponSwitch` | `{actor, from, to}` | 切枪 |
| `grenadeThrow` | `{actor, kind:'he'\|'flash'\|'smoke'}` | 投掷出手 |
| `grenadeBounce` | `{pos:{x,y,z}, surface}` | 手雷弹跳 |
| `grenadeExplode` | `{kind, pos:{x,y,z}}` | 手雷爆炸（he/flash） |
| `smokeStart` / `smokeEnd` | `{pos, id}` | 烟雾弹生效/消散 |
| `bombPlanted` / `bombDefused` / `bombExploded` | `{site, pos, actor?}` | 炸弹事件 |
| `bombBeep` | `{pos, urgency}` | 炸弹滴答 |
| `roundPhase` | `{phase:'freeze'\|'live'\|'planted'\|'over', round}` | 回合阶段切换 |
| `roundEnd` | `{winner:'T'\|'CT', reason:'elim'\|'bomb'\|'defuse'\|'time', scoreT, scoreCT}` | 回合结束 |
| `buy` | `{actor, itemId, ok:bool}` | 购买 |

### 武器数据（`src/game/weapons.js`）

```js
import { WEAPONS, WEAPON_ORDER } from './game/weapons.js';
WEAPONS.ak // =>
{
  id: 'ak', name: 'AK-47', slot: 1,            // slot: 1 主武器 2 副武器 3 近战 4 投掷物 5 炸弹
  kind: 'rifle',                                // 'rifle'|'sniper'|'pistol'|'knife'|'grenade'|'c4'
  icon: 'rifle',                                // HUD 图标类别
  auto: true, rpm: 600,                         // 全自动
  damage: 36, headMult: 4.0, armorPen: 0.775,   // 护甲穿透 0..1
  falloff: [[0,1.0],[20,0.98],[50,0.85],[100,0.7]], // [距离m, 伤害系数] 分段线性
  magSize: 30, reserve: 90, reloadTime: 2.45, drawTime: 0.85,
  moveSpeed: 0.86,                              // 持枪移动速度系数（1 = 刀）
  spread: { base: 0.0035, crouch: 0.6, walk: 1.6, run: 4.2, air: 9.0, perShot: 0.0030, max: 0.05, recover: 0.14 },
  recoil: { pitch: 0.021, yaw: 0.008, pattern: [...], recover: 0.25, viewKick: 0.55 },
  pellets: 1, range: 300,
  price: 2700, killReward: 300,
  sound: 'ak', tracer: true, penetration: 1.0,   // 穿透力：能打穿多厚的木箱（0..1，1=可穿薄木箱）
}
```

### 角色（`src/game/actor.js`）

玩家和 Bot **都是 Actor**，区别只在谁来填 `cmd`。

```js
import { Actor } from './game/actor.js';
const a = new Actor({ id, name, team:'T'|'CT', isPlayer:bool, bus, col /* Collision */, scene });
a.pos        // {x,y,z} 脚底
a.vel        // {x,y,z}
a.yaw, a.pitch
a.hp, a.armor, a.alive
a.crouch     // 0..1 当前下蹲程度
a.grounded
a.team, a.name, a.id, a.isPlayer
a.money, a.kills, a.deaths, a.assists
a.weapons    // { 1:WeaponInst|null, 2:..., 3:刀, 4:[投掷物…], 5:炸弹|null }
a.active     // 当前 WeaponInst
a.hasBomb    // bool
a.busy       // 当前动作剩余时间（换弹/切枪/投掷/拆除…），>0 时不能开火
a.eyePos(out)   // 眼睛世界坐标（已含下蹲与落地缓冲）
a.aimDir(out)   // 含后坐力偏移的瞄准方向（单位向量）
a.step(dt, cmd) // 推进一帧物理与武器状态机。cmd 见下。
a.applyDamage(amount, info)  // info: {attacker, part, dir:{x,y,z}, weaponId, headshot, wallbang} → 返回实际扣血量；会处理护甲、死亡、发 kill 事件
a.give(itemId)  // 'ak' | 'm4' | 'awp' | 'glock' | 'usp' | 'deagle' | 'he' | 'flash' | 'smoke' | 'c4'；装备/替换到对应槽位
a.resetForRound(spawn)       // 回合开始：满血、弹药补满、回到出生点
a.canSee(other)              // 眼睛到对方胸口是否有视线（用 Collision.lineOfSight）
```

`cmd`（每帧由玩家输入或 Bot AI 填写；字段可缺省）：

```js
{
  moveX: 0, moveZ: 0,   // 局部空间意图：moveX +1=右，moveZ +1=前；各自 -1..1
  yaw, pitch,           // 期望视角（Actor 会做灵敏度/后坐力叠加）
  jump: false, crouch: false, walk: false,   // walk = 静步（慢、无声）
  fire: false,          // 本帧是否扣扳机（自动武器按住为 true）
  fire2: false,         // 副功能：开镜 / 刀重击
  reload: false,        // 本帧按下换弹
  use: false,           // 本帧按住 E（拆除/捡枪/安放）
  switchSlot: 0,        // >0 时切到该槽位（1..5）
  drop: false,          // 丢弃当前武器
  throwKind: null,      // 'he'|'flash'|'smoke'：本帧投掷
  buy: null,            // 购买 itemId
}
```

移动参数（Actor 内部实现，Bot 只需知道）：最大速度 刀 5.2 / 步枪 5.2×moveSpeed m/s；静步 ×0.52；下蹲 ×0.34；空中控制很弱；重力 20 m/s²；跳跃初速 6.2 m/s（跳高约 0.96m，可上 0.9m 的箱子但跳不上 1.3m 木箱——除非走台阶）；碰撞半径 0.36m，站立高 1.75m（眼高 1.62），下蹲高 1.15m（眼高 1.02）。

### 武器实例（WeaponInst）

```js
w.def          // WEAPONS 里的定义
w.mag, w.reserve
w.cooldown     // 距离下次可开火的时间（秒）
w.reloadT, w.reloadDur   // 换弹进度（>0 表示正在换弹）
w.drawT        // 切枪动画剩余时间
w.zoom         // 0..1 开镜程度（仅 awp）
w.spread       // 当前散布（弧度）
w.recoilIdx    // 连发计数（后坐力模式索引）
```

### 导航（`src/world/nav.js`）

```js
nav.path(from{x,y,z}, to{x,y,z}, {avoid?:[{x,z,r,cost}], goalRadius?})  // → [{x,y,z,jump:bool}, ...] | null
nav.nearest(x,y,z,maxDist)      // → 节点索引 | -1（只返回主连通区）
nav.cover                       // [{node,x,y,z,nx,nz,low}]：nx/nz 指向掩体方向；low=true 表示半高掩体可站着打
nav.randomPoint(rand, out), nav.randomNear(x,y,z,radius,rand,out)
Nav.pathLength(path)
```

### 地图数据（`buildLevel()` 返回值）

```js
lvl.sites   // [{name:'A'|'B', x, z, r}]
lvl.spawns  // { T:[{x,z,yaw}], CT:[{x,z,yaw}] }
lvl.named   // { t_spawn, ct_spawn, mid_arch, mid_north, mid_doors, mid_south, mid_ct, a_long_n, a_long, a_long_s, a_long_door, a_site, a_site_w, a_site_e, a_platform, a_short, b_tun_n, b_tun, b_tun_s, b_tun_door, b_site, b_site_w, b_site_e, b_short, ct_a, ct_b } 每个是 {x,y,z}
lvl.bounds  // {minX,maxX,minZ,maxZ}
```

### 回合状态（Match 暴露，Bot 只读）

```js
match.phase        // 'freeze' | 'live' | 'planted' | 'over'
match.round        // 当前回合号
match.timeLeft     // 阶段剩余秒
match.bomb         // { state:'none'|'carried'|'dropped'|'planted'|'defused'|'exploded', site:'A'|'B'|null, pos:{x,y,z}|null, carrier:Actor|null, timeLeft }
match.actors       // 全部 Actor（含玩家）
match.teamAlive(t) // 存活人数
match.canBuy(actor) // 是否在购买时间内且在出生区
match.buy(actor, itemId) // → bool
match.defusing     // {actor, progress01} | null
```
