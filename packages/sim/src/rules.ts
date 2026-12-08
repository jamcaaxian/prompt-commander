// 爆破模式的规则和数值。数值是起点，试玩和机器人对打的统计出来以后再调。

export const tickRate = 30;
export const dt = 1 / tickRate;

export const rules = {
    buySeconds: 15,
    roundSeconds: 100,
    bombSeconds: 40,
    plantSeconds: 3,
    defuseSeconds: 7,
    defuseKitSeconds: 4,
    postRoundSeconds: 5,
    /** 先赢这么多回合的一方赢下整局 */
    roundsToWin: 7,
    /** 打完这么多回合后攻守互换 */
    halfAfter: 6,
    /** 爆炸半径（米），同一层里离炸弹这么近的人都会死 */
    blastRadius: 18,
    /** 离掉在地上的炸弹这么近（米）的进攻方自动捡起 */
    pickUpRange: 1.2,
    /** 离安放好的炸弹这么近（米）才能拆 */
    defuseRange: 1.5,
    money: {
        start: 800,
        max: 16000,
        win: 3250,
        loss: 1400,
        lossStep: 500,
        lossMax: 3400,
        kill: 300,
        /** 下了包但输了的进攻方，每人额外拿这么多 */
        plantedLoss: 800
    },
    armorPrice: 1000,
    kitPrice: 400
} as const;

export type Rules = typeof rules;

/** 队员的移动、视野和反应。 */
export const tuning = {
    runSpeed: 4.5,
    walkSpeed: 2.2,
    /** 转身速度（弧度/秒） */
    turnRate: 9,
    /** 枪口和目标方向差多少以内才开火（弧度） */
    aimTolerance: (8 * Math.PI) / 180,
    /** 视野半角（弧度）和最远距离（米） */
    fovHalf: (55 * Math.PI) / 180,
    sightRange: 60,
    /** 这么近（米）时视野外也能察觉 */
    nearSense: 3.5,
    /** 刚看到敌人到能开第一枪的反应时间（秒），每人每回合在这个范围里随机 */
    reaction: [0.18, 0.32] as const,
    /** 站定架着枪、敌人正好出现在准星附近（这个角度以内，弧度）时反应快一些 */
    preAim: (20 * Math.PI) / 180,
    holdingReaction: 0.6,
    /** 跑动中发现敌人时反应慢一些 */
    movingReaction: 1.3,
    /** 枪声能传多远（米） */
    hearRange: 35
} as const;

export type WeaponId = "pistol" | "smg" | "rifle" | "sniper";

export type Weapon = {
    name: string;
    price: number;
    damage: number;
    /** 两枪之间的间隔（秒） */
    interval: number;
    /** 站定、近距离时每枪的命中率 */
    accuracy: number;
    /** 有效射程（米）：越远越不准，超过射程不开火 */
    range: number;
    /** 打在护甲上保留的伤害比例 */
    armorPenetration: number;
    /** 拿着它跑步的速度（米/秒） */
    speed: number;
};

export const weapons: Readonly<Record<WeaponId, Weapon>> = {
    pistol: {
        name: "手枪",
        price: 0,
        damage: 30,
        interval: 0.2,
        accuracy: 0.5,
        range: 40,
        armorPenetration: 0.5,
        speed: 4.5
    },
    smg: {
        name: "冲锋枪",
        price: 1250,
        damage: 26,
        interval: 0.085,
        accuracy: 0.45,
        range: 35,
        armorPenetration: 0.6,
        speed: 4.5
    },
    rifle: {
        name: "步枪",
        price: 2900,
        damage: 34,
        interval: 0.1,
        accuracy: 0.6,
        range: 60,
        armorPenetration: 0.78,
        speed: 4.3
    },
    sniper: {
        name: "狙击枪",
        price: 4750,
        damage: 115,
        interval: 1.45,
        accuracy: 0.88,
        range: 90,
        armorPenetration: 0.95,
        speed: 4.0
    }
};

export const headshotMultiplier = 4;

/**
 * 一枪打中的概率：站定近距离时是武器的命中率，越远越低；跑动中开枪、目标躲在矮掩体后面都会更难打中。
 */
export function hitChance(weapon: Weapon, distance: number, moving: boolean, behindLowCover: boolean): number {
    let p = weapon.accuracy * Math.max(0.25, 1 - 0.6 * (distance / weapon.range));
    if (moving) p *= weapon === weapons.sniper ? 0.2 : 0.6;
    if (behindLowCover) p *= 0.55;
    return Math.min(0.95, Math.max(0.03, p));
}

/** 打中后爆头的概率：越准的枪越容易爆头。 */
export const headshotChance = (weapon: Weapon) => 0.1 + 0.15 * weapon.accuracy;
