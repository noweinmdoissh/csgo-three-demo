# CS3D · DUST LINE

用 Three.js 在本地渲染的 CS:GO 风格战术射击 demo。**零外部素材**：地图、武器、角色、贴图、音效全部由代码生成。

## 启动

```bash
python3 tools/serve.py 8765        # 或 npm start
# 浏览器打开 http://127.0.0.1:8765/
```

必须通过 HTTP 访问（ES Module + importmap 不能用 `file://` 打开）。

## 操作

| 键 | 作用 |
|---|---|
| W A S D | 移动 |
| 鼠标 | 瞄准 |
| 左键 / 右键 | 开火 / 开镜 · 刀重击 |
| Shift | 静步 |
| Ctrl / C | 下蹲 |
| 空格 | 跳 |
| R | 换弹 |
| 1 2 3 4 5 / Q / 滚轮 | 切枪 · 上一把 · 循环 |
| G | 丢弃武器 |
| E | 安放 / 拆除炸弹 |
| B | 购买菜单（冻结期与开局 20 秒内、己方出生点 12m 内） |
| F | 检视武器 |
| Tab | 计分板 |
| Esc / P | 暂停（设置：灵敏度、音量、画质、FOV） |

## 内容

- **模式**：5v5 回合制（先赢 8 回合，第 8 回合换边）；另有团队死斗与训练场。
- **地图**：原创沙漠小镇三线图（A 大道 / 中路 / B 隧道），A、B 两个包点。
- **武器**：AK-47、M4A1-S、AWP、Glock-18、USP-S、沙漠之鹰、匕首、高爆手雷、闪光弹、烟雾弹、C4。
- **经济**：$800 开局，胜负与连败补偿、击杀奖励、炸弹奖励。
- **Bot**：状态机（移动/交火/追击/搜索/安放/拆除/架枪/撤退/跟随/捡包）+ 团队战术、视野与听觉记忆、反应时间与压枪、掩体与僵持破解。
- **画面**：级联阴影（CSM）、GTAO、泛光、镜头与调色后期、半浮点 HDR、ACES 色调映射。
- **动画**：
  - 第一人称：持枪、步伐晃动、呼吸、惯性、后坐力与枪机/套筒、抛壳、枪口焰、换弹分阶段、切枪、开镜与拉栓、检视、挥刀、投掷。
  - 第三人称：步态（膝盖折叠/脚跟着地/骨盆起伏与扭转/前倾）、待机呼吸、下蹲、跳跃落地、开火后坐、换弹、受击分部位、程序化倒地、头部注视；两段 IK 握持。
- **音频**：全部 WebAudio 合成（枪声按武器区分音色、脚步按材质、爆炸、炸弹滴答加速、混响）。

## 目录

```
index.html            入口（importmap 把 three 映射到 vendor/）
vendor/three/         three.js r0.187.0（本地副本，无 CDN）
src/main.js           游戏主循环：接线所有系统
src/core/             util（数学/随机/事件总线）、audio（音效合成）
src/gfx/              renderer（渲染链/后期）、environment（天空/光照）、textures（程序化贴图）、
                      particles（粒子）、decals（弹孔/血迹）
src/world/            map（地图）、collision（碰撞/射线）、nav（导航网格/A*/掩体点）
src/game/             actor（角色物理/武器状态机）、weapons（武器数据/伤害）、match（回合/经济/弹道结算）、
                      bot（AI）、grenades（投掷物/炸弹）、hitbox（命中体）、input（输入）
src/anim/             weaponModels（枪械建模）、arm（手臂骨架）、viewmodel（第一人称动画）、
                      humanoid（第三人称角色与动画）、springs、keyframe
src/ui/               hud（HUD/菜单/计分板/购买菜单）、style.css
tools/                serve.py（静态服务器）、shot.py（无头截图，开发用）
```

## 画质档位

暂停菜单里切换，实时生效：

| 档位 | MSAA | 阴影贴图 | 级联 | GTAO | 泛光 | 渲染缩放 |
|---|---|---|---|---|---|---|
| 低 | 关 | 1024 | 2 | 关 | 关 | 0.8× |
| 中 | 4× | 2048 | 3 | 开 | 开 | 1× |
| 高 | 8× | 2048 | 4 | 开 | 开 | 1× |
| 极致 | 8× | 4096 | 4 | 开 | 开 | 1.25× |

后处理是离屏渲染，所以抗锯齿开在渲染目标上（`samples`），canvas 的 `antialias` 对它无效。

## 开发期工具

```bash
# 无头截图（需要 playwright + chromium）
python3 tools/shot.py "http://127.0.0.1:8765/index.html" --out shots/a.png --wait 3000
```
