/**
 * 可复现的随机数：同一个种子永远给出同一串数，对局可以按种子和指令重放。
 * 算法是 sfc32，种子用 splitmix32 展开成四个状态字。
 */
export class Rng {
    private a: number;
    private b: number;
    private c: number;
    private d: number;

    constructor(seed: number) {
        let s = seed >>> 0;
        const next = () => {
            s = (s + 0x9e3779b9) >>> 0;
            let z = s;
            z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
            z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
            return (z ^ (z >>> 16)) >>> 0;
        };
        this.a = next();
        this.b = next();
        this.c = next();
        this.d = next();
    }

    /** [0, 1) 之间的数。 */
    next(): number {
        const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
        this.d = (this.d + 1) >>> 0;
        this.a = this.b ^ (this.b >>> 9);
        this.b = (this.c + (this.c << 3)) >>> 0;
        this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
        this.c = (this.c + t) >>> 0;
        return t / 4294967296;
    }

    range(min: number, max: number): number {
        return min + (max - min) * this.next();
    }

    /** 0 到 n-1 的整数。 */
    int(n: number): number {
        return Math.floor(this.next() * n);
    }

    chance(p: number): boolean {
        return this.next() < p;
    }

    /** 标准正态分布（均值 0、标准差 1）。 */
    normal(): number {
        const u = 1 - this.next(),
            v = this.next();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    pick<T>(items: readonly T[]): T {
        const item = items[this.int(items.length)];
        if (item === undefined) throw new Error("不能从空列表里随机挑");
        return item;
    }

    /** 打乱后的新数组，原数组不动。 */
    shuffle<T>(items: readonly T[]): T[] {
        const out = [...items];
        for (let i = out.length - 1; i > 0; i--) {
            const j = this.int(i + 1);
            const [x, y] = [out[i], out[j]];
            if (x === undefined || y === undefined) continue;
            out[i] = y;
            out[j] = x;
        }
        return out;
    }

    /** 派生一个独立的随机数流（比如给机器人用）；会用掉自己的一个数。 */
    fork(salt: number): Rng {
        return new Rng((Math.floor(this.next() * 4294967296) ^ Math.imul(salt, 0x27d4eb2d)) >>> 0);
    }
}
