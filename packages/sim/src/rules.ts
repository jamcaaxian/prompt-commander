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
    /**
     * 护甲价格按攻守分：防守方半价。TTK 拉长后五人抱团的进攻方能集火，分散站位的防守方吃亏，
     * 护甲便宜让防守方每回合都穿得起（见 ADR-0007）。
     */
    armorPrice: { attack: 1000, defend: 500 },
    kitPrice: 400
} as const;

export type Rules = typeof rules;

/** 队员的移动、视野和反应。视野看多远、多宽跟着手里的武器走（Weapon.sight / fovHalf）。 */
export const tuning = {
    runSpeed: 4.5,
    walkSpeed: 2.2,
    /** 转身速度（弧度/秒） */
    turnRate: 9,
    /** 枪口和目标方向差多少以内才开火（弧度） */
    aimTolerance: (8 * Math.PI) / 180,
    /** 这么近（米）时视野外也能察觉 */
    nearSense: 3.5,
    /** 刚看到敌人到能开第一枪的反应时间（秒），每人每回合在这个范围里随机 */
    reaction: [0.18, 0.32] as const,
    /** 站定架着枪、敌人正好出现在准星附近（这个角度以内，弧度）时反应快一些 */
    preAim: (20 * Math.PI) / 180,
    /** 架着枪时反应时间乘多少：1 是不加成（子弹有飞行时间，先开枪的不一定赢，架枪不再额外占便宜） */
    holdingReaction: 1,
    /** 跑动中撞见敌人时反应时间乘多少：小于 1 是主动拉出来的一方先手，进攻方才打得进点 */
    movingReaction: 0.7,
    /** 枪声能传多远（米） */
    hearRange: 35,
    /** 身体的命中半径（米）：子弹从离身体中心这么近的地方飞过就算打中 */
    hitRadius: 0.45,
    /** 子弹飞出射程的多少倍以后消失 */
    bulletReach: 1.3,
    /** 子弹从离身体中心多远的地方出膛（米） */
    muzzle: 0.5,
    /** 子弹离地多高（米），只给画面用 */
    chest: 1.3
} as const;

export type WeaponId = "pistol" | "smg" | "rifle" | "sniper";

export type Weapon = {
    name: string;
    price: number;
    damage: number;
    /** 两枪之间的间隔（秒） */
    interval: number;
    /** 站定、近距离打站着不动的目标时每枪的命中率（打移动的目标靠预判，见 aimSpread） */
    accuracy: number;
    /** 有效射程（米）：越远越不准，超过射程不开火 */
    range: number;
    /** 视野：最远看多远（米）、左右各多大角度（弧度）。狙击枪看得远但窄，冲锋枪近而宽 */
    sight: number;
    fovHalf: number;
    /** 子弹的飞行速度（米/秒）。子弹有飞行时间，移动中的目标能靠走位躲开；狙击枪最慢 */
    bulletSpeed: number;
    /** 打在护甲上保留的伤害比例 */
    armorPenetration: number;
    /** 拿着它跑步的速度（米/秒） */
    speed: number;
};

const deg = (d: number) => (d * Math.PI) / 180;

// 视野和射程按画面定：镜头跟着武器拉远拉近，交火的双方基本都在画面里，不会频繁出现画面外击杀。
// TTK（全打身体、无护甲、从第一枪到倒地）：手枪 4 枪 1.1 秒，冲锋枪 5 枪 0.6 秒，步枪 4 枪 0.75 秒，狙击枪身体一枪倒。
// 交火留出看清子弹、横移躲枪的时间；爆头只多打一截血，除了狙击枪没有一枪爆头（2026-12-09 试玩反馈）。
export const weapons: Readonly<Record<WeaponId, Weapon>> = {
    pistol: {
        name: "手枪",
        price: 0,
        damage: 25,
        interval: 0.38,
        accuracy: 0.75,
        range: 24,
        sight: 26,
        fovHalf: deg(60),
        bulletSpeed: 45,
        armorPenetration: 0.6,
        speed: 4.5
    },
    smg: {
        name: "冲锋枪",
        price: 1250,
        damage: 20,
        interval: 0.16,
        accuracy: 0.65,
        range: 22,
        sight: 24,
        fovHalf: deg(65),
        bulletSpeed: 50,
        armorPenetration: 0.75,
        speed: 4.5
    },
    rifle: {
        name: "步枪",
        price: 2900,
        damage: 25,
        interval: 0.25,
        accuracy: 0.85,
        range: 30,
        sight: 32,
        fovHalf: deg(55),
        bulletSpeed: 60,
        armorPenetration: 0.85,
        speed: 4.3
    },
    sniper: {
        name: "狙击枪",
        price: 4750,
        damage: 115,
        interval: 1.5,
        accuracy: 0.95,
        range: 42,
        sight: 44,
        fovHalf: deg(40),
        bulletSpeed: 35,
        armorPenetration: 0.95,
        speed: 4.0
    }
};

/** 所有武器里最远的视野（米）。 */
export const maxSight = Math.max(...Object.values(weapons).map(w => w.sight));

export const headshotMultiplier = 2;

/**
 * 打站着不动的目标时一枪命中的概率：站定近距离时是武器的命中率，越远越低；跑动中开枪、目标躲在矮掩体后面都更低。
 * 移动的目标另算：子弹要飞一会儿，瞄的是按目标当前速度预判的位置，目标变向、急停就能躲开（见 aimSpread）。
 */
export function aimChance(weapon: Weapon, distance: number, moving: boolean, behindLowCover: boolean): number {
    let p = weapon.accuracy * Math.max(0.25, 1 - 0.4 * (distance / weapon.range));
    if (moving) p *= weapon === weapons.sniper ? 0.2 : 0.75;
    if (behindLowCover) p *= 0.55;
    return Math.min(0.95, Math.max(0.03, p));
}

/**
 * 瞄准的横向误差（米，正态分布的标准差）：误差落在身体半径以内就打中，
 * 所以站着不动的目标正好有 aimChance 的概率被打中。
 */
export function aimSpread(chance: number): number {
    return tuning.hitRadius / (Math.SQRT2 * erfInverse(chance));
}

/** 误差函数的反函数（Winitzki 近似，误差千分之几，够用）。 */
function erfInverse(x: number): number {
    const a = 0.147;
    const ln = Math.log(1 - x * x);
    const b = 2 / (Math.PI * a) + ln / 2;
    return Math.sign(x) * Math.sqrt(Math.sqrt(b * b - ln / a) - b);
}

/** 打中后爆头的概率：越准的枪越容易爆头。 */
export const headshotChance = (weapon: Weapon) => 0.1 + 0.15 * weapon.accuracy;
