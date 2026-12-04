// 武器数据表。数值的"手感"参考经典战术射击游戏的量级，但都是本项目自己定的。
// 伤害单位：HP（无甲 100）。armorPen = 护甲吸收后剩余比例。

export const WEAPONS = {
  // ───────────── 步枪 ─────────────
  ak: {
    id: 'ak', name: 'AK-47', slot: 1, kind: 'rifle', icon: 'rifle',
    auto: true, rpm: 600,
    damage: 36, headMult: 4.0, armorPen: 0.775,
    falloff: [[0, 1.0], [20, 0.98], [50, 0.85], [100, 0.7]],
    magSize: 30, reserve: 90, reloadTime: 2.45, drawTime: 0.85,
    moveSpeed: 0.86,
    spread: { base: 0.0035, crouch: 0.6, walk: 1.6, run: 4.2, air: 9.0, perShot: 0.0030, max: 0.05, recover: 0.14 },
    recoil: {
      pitch: 0.021, yaw: 0.008, recover: 0.25, viewKick: 0.55,
      // 连发后坐力图案：[俯仰, 偏航]（单位：倍数），第 n 发用第 n 项（超出后循环末段）
      pattern: [
        [1.0, 0.0], [1.25, 0.15], [1.35, -0.25], [1.2, 0.4], [0.9, -0.55], [0.55, 0.6], [0.3, 0.7],
        [0.15, -0.75], [0.1, 0.6], [0.1, -0.5], [0.05, 0.65], [0.05, -0.6],
      ],
    },
    pellets: 1, range: 300, price: 2700, killReward: 300,
    sound: 'ak', tracer: true, penetration: 1.0,
    desc: '威力大、后坐力强。爆头一枪（无头盔）。',
  },
  m4: {
    id: 'm4', name: 'M4A1-S', slot: 1, kind: 'rifle', icon: 'rifle',
    auto: true, rpm: 640,
    damage: 33, headMult: 4.0, armorPen: 0.7,
    falloff: [[0, 1.0], [20, 0.97], [50, 0.82], [100, 0.68]],
    magSize: 25, reserve: 75, reloadTime: 2.3, drawTime: 0.8,
    moveSpeed: 0.9,
    spread: { base: 0.003, crouch: 0.6, walk: 1.5, run: 4.0, air: 9.0, perShot: 0.0024, max: 0.045, recover: 0.16 },
    recoil: {
      pitch: 0.016, yaw: 0.006, recover: 0.22, viewKick: 0.45,
      pattern: [
        [1.0, 0.0], [1.15, -0.1], [1.2, 0.2], [1.05, -0.3], [0.8, 0.4], [0.5, -0.5], [0.3, 0.5],
        [0.15, -0.55], [0.1, 0.5], [0.1, -0.45], [0.05, 0.5], [0.05, -0.5],
      ],
    },
    pellets: 1, range: 300, price: 3100, killReward: 300,
    sound: 'm4', tracer: true, penetration: 0.9,
    desc: '稳定、精准、射速快。后坐力比 AK 小。',
  },
  awp: {
    id: 'awp', name: 'AWP', slot: 1, kind: 'sniper', icon: 'sniper',
    auto: false, rpm: 41,
    damage: 115, headMult: 4.0, armorPen: 0.975,
    falloff: [[0, 1.0], [100, 0.99], [300, 0.97]],
    magSize: 5, reserve: 30, reloadTime: 3.4, drawTime: 1.15,
    moveSpeed: 0.74,
    spread: { base: 0.0008, crouch: 0.7, walk: 2.2, run: 6.5, air: 14.0, perShot: 0.01, max: 0.09, recover: 0.3 },
    recoil: { pitch: 0.075, yaw: 0.012, recover: 0.45, viewKick: 1.3, pattern: [[1, 0]] },
    scopedSpread: 0.0002, scopedSpeed: 0.42, // 开镜后散布与移速系数
    pellets: 1, range: 500, price: 4750, killReward: 100,
    sound: 'awp', tracer: true, penetration: 1.0,
    desc: '栓动狙击步枪。命中躯干以上即击杀；开镜后极准。',
  },

  // ───────────── 手枪 ─────────────
  glock: {
    id: 'glock', name: 'Glock-18', slot: 2, kind: 'pistol', icon: 'pistol',
    auto: false, rpm: 400,
    damage: 30, headMult: 4.0, armorPen: 0.47,
    falloff: [[0, 1.0], [12, 0.92], [30, 0.75], [60, 0.6]],
    magSize: 20, reserve: 120, reloadTime: 2.1, drawTime: 0.5,
    moveSpeed: 0.96,
    spread: { base: 0.0055, crouch: 0.7, walk: 1.3, run: 2.4, air: 6.0, perShot: 0.0042, max: 0.04, recover: 0.22 },
    recoil: { pitch: 0.013, yaw: 0.005, recover: 0.28, viewKick: 0.4, pattern: [[1, 0], [1.05, 0.3], [1.0, -0.35], [0.9, 0.3]] },
    pellets: 1, range: 200, price: 200, killReward: 300,
    sound: 'pistol', tracer: false, penetration: 0.5,
    desc: 'T 阵营初始手枪。弹匣大，射速快。',
  },
  usp: {
    id: 'usp', name: 'USP-S', slot: 2, kind: 'pistol', icon: 'pistol',
    auto: false, rpm: 352,
    damage: 35, headMult: 4.0, armorPen: 0.505,
    falloff: [[0, 1.0], [12, 0.94], [30, 0.8], [60, 0.65]],
    magSize: 12, reserve: 24, reloadTime: 2.2, drawTime: 0.5,
    moveSpeed: 0.96,
    spread: { base: 0.004, crouch: 0.7, walk: 1.3, run: 2.4, air: 6.0, perShot: 0.0048, max: 0.04, recover: 0.22 },
    recoil: { pitch: 0.016, yaw: 0.004, recover: 0.3, viewKick: 0.45, pattern: [[1, 0], [1.1, -0.2], [1.0, 0.25], [0.9, -0.25]] },
    pellets: 1, range: 200, price: 200, killReward: 300,
    sound: 'pistol', tracer: false, penetration: 0.5,
    desc: 'CT 阵营初始手枪。精准，爆头伤害高。',
  },
  deagle: {
    id: 'deagle', name: 'Desert Eagle', slot: 2, kind: 'pistol', icon: 'pistol',
    auto: false, rpm: 267,
    damage: 53, headMult: 4.0, armorPen: 0.932,
    falloff: [[0, 1.0], [15, 0.95], [40, 0.8], [80, 0.65]],
    magSize: 7, reserve: 35, reloadTime: 2.2, drawTime: 0.6,
    moveSpeed: 0.92,
    spread: { base: 0.0035, crouch: 0.65, walk: 1.5, run: 3.5, air: 8.0, perShot: 0.012, max: 0.06, recover: 0.3 },
    recoil: { pitch: 0.05, yaw: 0.012, recover: 0.4, viewKick: 1.0, pattern: [[1, 0], [1.1, 0.4], [1.0, -0.5]] },
    pellets: 1, range: 250, price: 700, killReward: 300,
    sound: 'pistol', tracer: false, penetration: 1.0,
    desc: '大口径手炮。中远距离爆头一枪。',
  },

  // ───────────── 近战 ─────────────
  knife: {
    id: 'knife', name: '匕首', slot: 3, kind: 'knife', icon: 'knife',
    auto: false, rpm: 150, damage: 40, damage2: 65, range: 1.7, backstab: 2.4,
    headMult: 1, armorPen: 0.85, falloff: [[0, 1]], magSize: 0, reserve: 0, reloadTime: 0, drawTime: 0.45,
    moveSpeed: 1.0, spread: { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 },
    recoil: { pitch: 0, yaw: 0, recover: 1, viewKick: 0.25, pattern: [[0, 0]] },
    pellets: 0, price: 0, killReward: 1500, sound: 'knife', tracer: false, penetration: 0,
    desc: '跑得最快。背刺一击致命。',
  },

  // ───────────── 投掷物 ─────────────
  he: {
    id: 'he', name: '高爆手雷', slot: 4, kind: 'grenade', icon: 'grenade',
    spread: { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 },
    recoil: { pitch: 0, yaw: 0, recover: 1, viewKick: 0, pattern: [[0, 0]] },
    price: 300, max: 1, killReward: 300, moveSpeed: 0.98, drawTime: 0.5, sound: 'grenade',
    desc: '炸开掩体后，清理角落。',
  },
  flash: {
    id: 'flash', name: '闪光弹', slot: 4, kind: 'grenade', icon: 'grenade',
    spread: { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 },
    recoil: { pitch: 0, yaw: 0, recover: 1, viewKick: 0, pattern: [[0, 0]] },
    price: 200, max: 2, killReward: 300, moveSpeed: 0.98, drawTime: 0.45, sound: 'grenade',
    desc: '致盲看向它的所有人。',
  },
  smoke: {
    id: 'smoke', name: '烟雾弹', slot: 4, kind: 'grenade', icon: 'grenade',
    spread: { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 },
    recoil: { pitch: 0, yaw: 0, recover: 1, viewKick: 0, pattern: [[0, 0]] },
    price: 300, max: 1, killReward: 300, moveSpeed: 0.98, drawTime: 0.5, sound: 'grenade',
    desc: '遮蔽视线，封锁通道。',
  },

  // ───────────── 炸弹 ─────────────
  c4: {
    id: 'c4', name: 'C4 炸弹', slot: 5, kind: 'c4', icon: 'c4',
    spread: { base: 0, crouch: 1, walk: 1, run: 1, air: 1, perShot: 0, max: 0, recover: 1 },
    recoil: { pitch: 0, yaw: 0, recover: 1, viewKick: 0, pattern: [[0, 0]] },
    price: 0, moveSpeed: 0.98, drawTime: 0.6, sound: 'c4',
    desc: '在包点安放，40 秒后爆炸。',
  },
};

export const WEAPON_ORDER = ['ak', 'm4', 'awp', 'deagle', 'he', 'flash', 'smoke', 'kevlar'];

/** 护甲/头盔 */
export const GEAR = {
  kevlar: { id: 'kevlar', name: '防弹衣 + 头盔', price: 1000, desc: '吸收大部分子弹伤害。' },
};

/** 按距离取伤害系数（分段线性）。 */
export function falloffAt(falloff, dist) {
  if (dist <= falloff[0][0]) return falloff[0][1];
  for (let i = 1; i < falloff.length; i++) {
    if (dist <= falloff[i][0]) {
      const [d0, v0] = falloff[i - 1], [d1, v1] = falloff[i];
      return v0 + ((v1 - v0) * (dist - d0)) / (d1 - d0);
    }
  }
  return falloff[falloff.length - 1][1];
}

/** 计算对某部位的伤害（含护甲）。 */
export function damageAt(def, dist, part, armor, helmet, wallbang = false) {
  let dmg = def.damage * falloffAt(def.falloff, dist);
  const mult = part === 'head' ? def.headMult : part === 'stomach' ? 1.25 : part === 'arm' || part === 'leg' ? 0.75 : 1.0;
  dmg *= mult;
  if (wallbang) dmg *= 0.55;
  const protectedPart = part === 'head' ? helmet : armor > 0;
  if (protectedPart) {
    const absorbed = dmg * (1 - def.armorPen);
    dmg -= absorbed;
    return { damage: dmg, armorDamage: Math.min(absorbed * 0.5, 100) };
  }
  return { damage: dmg, armorDamage: 0 };
}

/** 部位中文名（击杀信息用）。 */
export const PART_NAMES = { head: '头部', chest: '胸部', stomach: '腹部', arm: '手臂', leg: '腿部' };
