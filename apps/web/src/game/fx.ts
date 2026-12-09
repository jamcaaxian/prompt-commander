// 交火和提示的特效：枪口火光、飞行中的子弹、命中火花、爆炸、炸弹、指令路线、标点、正在画的路线、敌人最后出现的位置。
// 克制但清楚：都很短、很细，不震屏。子弹飞得慢，画成一小段亮线，看得清从哪来、往哪去，才躲得开。
import * as THREE from "three";
import { glow } from "./textures";

type Flash = { sprite: THREE.Sprite; life: number };
type Spark = {
    points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    position: THREE.BufferAttribute;
    coords: Float32Array;
    velocity: Float32Array;
    life: number;
};
type Ghost = { group: THREE.Group; life: number; mat: THREE.MeshBasicMaterial; lineMat: THREE.LineBasicMaterial };
type Mark = {
    group: THREE.Group;
    ring: Ring;
    beam: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    age: number;
};

/** 标点留多久（秒） */
export const markSeconds = 4;

/** 子弹的亮线：沿 x 轴从 -1 到 0（头在原点，尾巴拖在后面），按长度缩放。 */
const streakGeo = new THREE.BoxGeometry(1, 1, 1).translate(-0.5, 0, 0);
const xAxis = new THREE.Vector3(1, 0, 0);

export type BulletView = {
    id: number;
    x: number;
    y: number;
    z: number;
    dx: number;
    dy: number;
    dz: number;
    speed: number;
    heavy: boolean;
    color: number;
};

type BulletMesh = { streak: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; head: THREE.Sprite };
type Ring = THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

/** 先快后慢的缓动 */
const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, x), 3);

export class Effects {
    readonly group = new THREE.Group();
    private readonly glowTex = glow();
    private readonly bulletMeshes = new Map<number, BulletMesh>();
    private readonly flashes: Flash[] = [];
    private readonly sparks: Spark[] = [];
    private readonly ghosts = new Map<string, Ghost>();
    /** 枪口闪光照亮地面用的两盏灯，常驻场景（灯的数量一变，所有材质都要重新编译） */
    private readonly muzzleLights: { light: THREE.PointLight; life: number }[] = [];
    private readonly bomb: THREE.Group;
    private readonly bombLed: THREE.MeshBasicMaterial;
    private readonly bombLight: THREE.PointLight;
    private blast: { fire: THREE.Sprite; smoke: THREE.Sprite; ring: Ring; at: THREE.Vector3; age: number } | null =
        null;
    private readonly blastLight = new THREE.PointLight(0xffa860, 0, 40, 1.5);
    private readonly order: THREE.Group;
    private readonly orderRing: Ring;
    private readonly path: THREE.Line;
    private readonly pathMat: THREE.LineDashedMaterial;
    private readonly marks: Mark[] = [];
    private readonly draft: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    private draftFade = 0;

    constructor() {
        this.group.add(this.blastLight);
        for (let i = 0; i < 2; i++) {
            const light = new THREE.PointLight(0xffc98a, 0, 9, 2);
            this.group.add(light);
            this.muzzleLights.push({ light, life: 0 });
        }

        // 炸弹：一个小箱子加一颗会闪的红灯
        this.bomb = new THREE.Group();
        const caseMesh = new THREE.Mesh(
            new THREE.BoxGeometry(0.42, 0.18, 0.3),
            new THREE.MeshStandardMaterial({ color: 0x3a3226, roughness: 0.6, metalness: 0.3 })
        );
        caseMesh.position.y = 0.09;
        caseMesh.castShadow = true;
        this.bombLed = new THREE.MeshBasicMaterial({ color: 0xff3b3b, toneMapped: false });
        const led = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), this.bombLed);
        led.position.set(0.1, 0.2, 0);
        this.bombLight = new THREE.PointLight(0xff3030, 0, 7, 2);
        this.bombLight.position.y = 0.6;
        this.bomb.add(caseMesh, led, this.bombLight);
        this.bomb.visible = false;
        this.group.add(this.bomb);

        // 指令：目标点的圈和沿导航网格的虚线
        this.order = new THREE.Group();
        this.orderRing = new THREE.Mesh(
            new THREE.RingGeometry(0.5, 0.62, 40),
            new THREE.MeshBasicMaterial({
                color: 0xffffff,
                transparent: true,
                opacity: 0.9,
                toneMapped: false,
                depthWrite: false
            })
        );
        this.orderRing.rotation.x = -Math.PI / 2;
        const dot = new THREE.Mesh(
            new THREE.CircleGeometry(0.12, 20),
            new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
        );
        dot.rotation.x = -Math.PI / 2;
        this.order.add(this.orderRing, dot);
        this.order.visible = false;
        this.pathMat = new THREE.LineDashedMaterial({
            color: 0xffffff,
            dashSize: 0.5,
            gapSize: 0.35,
            transparent: true,
            opacity: 0.75,
            depthTest: false
        });
        this.path = new THREE.Line(new THREE.BufferGeometry(), this.pathMat);
        this.path.renderOrder = 5;
        this.path.visible = false;
        this.group.add(this.order, this.path);

        // Shift 加拖动画的路线：一条实线，松手后淡掉
        this.draft = new THREE.Line(
            new THREE.BufferGeometry(),
            new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false })
        );
        this.draft.renderOrder = 6;
        this.draft.visible = false;
        this.group.add(this.draft);
    }

    /** 正在画的路线；fade 为 true 时是画完了，留一下再淡掉。 */
    setDraft(points: THREE.Vector3[] | null, color: THREE.ColorRepresentation, fade = false) {
        if (!points || points.length < 2) {
            this.draft.visible = false;
            return;
        }
        this.draft.geometry.dispose();
        this.draft.geometry = new THREE.BufferGeometry().setFromPoints(points.map(p => p.clone().setY(p.y + 0.1)));
        this.draft.material.color.set(color);
        this.draft.material.opacity = 0.9;
        this.draft.visible = true;
        this.draftFade = fade ? 1.2 : 0;
    }

    /** 标点：地上一圈往外扩的环，加一根竖着的光柱，几秒后消失。 */
    mark(at: THREE.Vector3, color: THREE.ColorRepresentation) {
        const group = new THREE.Group();
        const ring: Ring = new THREE.Mesh(
            new THREE.RingGeometry(0.7, 0.85, 40),
            new THREE.MeshBasicMaterial({
                color,
                transparent: true,
                opacity: 0.95,
                toneMapped: false,
                depthWrite: false
            })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.06;
        const beam = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(0, 5, 0)]),
            new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 })
        );
        group.add(ring, beam);
        group.position.copy(at);
        this.group.add(group);
        this.marks.push({ group, ring, beam, age: 0 });
    }

    private dropMark(m: Mark) {
        m.group.removeFromParent();
        m.ring.geometry.dispose();
        m.ring.material.dispose();
        m.beam.geometry.dispose();
        m.beam.material.dispose();
    }

    /** 开枪：枪口火光，照亮脚下一小片。 */
    muzzle(from: THREE.Vector3, heavy: boolean) {
        const sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
                map: this.glowTex,
                color: 0xffd9a0,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                toneMapped: false
            })
        );
        sprite.position.copy(from);
        sprite.scale.setScalar(heavy ? 1.1 : 0.7);
        this.group.add(sprite);
        this.flashes.push({ sprite, life: 0.06 });

        const slot = this.muzzleLights.reduce((a, b) => (a.life < b.life ? a : b));
        slot.light.position.copy(from);
        slot.light.intensity = heavy ? 30 : 16;
        slot.life = 0.06;
    }

    /** 子弹打中了：打在人身上是一小团白红的火花，打在墙上是橙色的火花。 */
    impact(at: THREE.Vector3, body: boolean) {
        this.spark(at, body ? 0xffd2c8 : 0xffc070, body ? 7 : 10);
    }

    /**
     * 画飞行中的子弹：每颗一段亮线，头上一个很小的亮点，按 id 复用。
     * back 是画面比快照晚多少秒（插值用），子弹沿飞行方向往回退这么多。hidden 返回 true 的不画（被剖口挡住的）。
     */
    bullets(list: readonly BulletView[], back: number, hidden: (b: BulletView) => boolean) {
        const live = new Set<number>();
        for (const b of list) {
            if (hidden(b)) continue;
            live.add(b.id);
            let m = this.bulletMeshes.get(b.id);
            if (!m) {
                const streak = new THREE.Mesh(
                    streakGeo,
                    new THREE.MeshBasicMaterial({
                        color: new THREE.Color(b.color).lerp(new THREE.Color(0xffffff), 0.2),
                        transparent: true,
                        opacity: 0.95,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        toneMapped: false
                    })
                );
                const head = new THREE.Sprite(
                    new THREE.SpriteMaterial({
                        map: this.glowTex,
                        color: new THREE.Color(b.color).lerp(new THREE.Color(0xffffff), 0.45),
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        toneMapped: false
                    })
                );
                // 头上只留一个很小的亮点（比线粗一点），主要看那段短线
                head.scale.setScalar(b.heavy ? 0.2 : 0.13);
                m = { streak, head };
                this.bulletMeshes.set(b.id, m);
                this.group.add(streak, head);
            }
            const step = b.speed * back;
            const x = b.x - b.dx * step,
                y = b.y - b.dy * step,
                z = b.z - b.dz * step;
            const length = Math.min(3.2, b.speed * (b.heavy ? 0.05 : 0.035));
            const width = b.heavy ? 0.075 : 0.04;
            m.streak.position.set(x, y, z);
            m.streak.scale.set(length, width, width);
            m.streak.quaternion.setFromUnitVectors(xAxis, new THREE.Vector3(b.dx, b.dy, b.dz).normalize());
            m.head.position.set(x, y, z);
        }
        for (const [id, m] of this.bulletMeshes) {
            if (live.has(id)) continue;
            m.streak.removeFromParent();
            m.head.removeFromParent();
            m.streak.material.dispose();
            m.head.material.dispose();
            this.bulletMeshes.delete(id);
        }
    }

    private spark(at: THREE.Vector3, color: number, n: number) {
        const pos = new Float32Array(n * 3);
        const vel = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            pos[i * 3] = at.x;
            pos[i * 3 + 1] = at.y;
            pos[i * 3 + 2] = at.z;
            vel[i * 3] = (Math.random() - 0.5) * 5;
            vel[i * 3 + 1] = Math.random() * 3;
            vel[i * 3 + 2] = (Math.random() - 0.5) * 5;
        }
        const geo = new THREE.BufferGeometry();
        const position = new THREE.BufferAttribute(pos, 3);
        geo.setAttribute("position", position);
        const points = new THREE.Points(
            geo,
            new THREE.PointsMaterial({
                color,
                size: 0.09,
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                toneMapped: false
            })
        );
        this.group.add(points);
        this.sparks.push({ points, position, coords: pos, velocity: vel, life: 0.28 });
    }

    /** 炸弹：null 是看不到（被人带着或者我方不知道在哪）。 */
    setBomb(at: THREE.Vector3 | null, planted: boolean, left: number, time: number) {
        this.bomb.visible = at !== null;
        if (!at) {
            this.bombLight.intensity = 0;
            return;
        }
        this.bomb.position.copy(at);
        // 剩的时间越少闪得越快
        const rate = planted ? Math.max(1.2, 8 - left / 6) : 0.8;
        const on = (time * rate) % 1 < 0.25;
        this.bombLed.color.set(on ? 0xff4040 : 0x3a0c0c);
        this.bombLight.intensity = planted && on ? 6 : 0;
    }

    explode(at: THREE.Vector3) {
        if (this.blast) this.endBlast();
        // 火球：柔光贴图叠加，快速胀开再淡掉
        const fire = new THREE.Sprite(
            new THREE.SpriteMaterial({
                map: this.glowTex,
                color: 0xffb066,
                transparent: true,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                depthTest: false,
                toneMapped: false
            })
        );
        fire.renderOrder = 5;
        // 烟：灰色、普通混合，慢慢变大、往上飘
        const smoke = new THREE.Sprite(
            new THREE.SpriteMaterial({
                map: this.glowTex,
                color: 0x50545c,
                transparent: true,
                opacity: 0,
                depthWrite: false,
                depthTest: false
            })
        );
        smoke.renderOrder = 4;
        // 冲击波：地上一圈细环
        const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.975, 1, 128),
            new THREE.MeshBasicMaterial({
                color: 0xffe2b8,
                transparent: true,
                opacity: 0.7,
                depthWrite: false,
                toneMapped: false
            })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(at).add(new THREE.Vector3(0, 0.12, 0));
        this.blastLight.position.copy(at).add(new THREE.Vector3(0, 3, 0));
        this.group.add(smoke, fire, ring);
        this.blast = { fire, smoke, ring, at: at.clone(), age: 0 };
    }

    private endBlast() {
        const b = this.blast;
        if (!b) return;
        b.fire.removeFromParent();
        b.smoke.removeFromParent();
        b.ring.removeFromParent();
        b.fire.material.dispose();
        b.smoke.material.dispose();
        b.ring.geometry.dispose();
        b.ring.material.dispose();
        this.blastLight.intensity = 0;
        this.blast = null;
    }

    /** 你的指令：目标点和要走的路线。 */
    setOrder(to: THREE.Vector3 | null, path: THREE.Vector3[] | null, color: THREE.ColorRepresentation) {
        this.order.visible = to !== null;
        if (to) this.order.position.copy(to).add(new THREE.Vector3(0, 0.05, 0));
        this.orderRing.material.color.set(color);
        this.pathMat.color.set(color);
        if (!path || path.length < 2) {
            this.path.visible = false;
            return;
        }
        this.path.geometry.dispose();
        this.path.geometry = new THREE.BufferGeometry().setFromPoints(path.map(p => p.clone().setY(p.y + 0.08)));
        this.path.computeLineDistances();
        this.path.visible = true;
    }

    /** 敌人刚从视野里消失：在最后看到的地方留一个淡淡的记号，几秒后消失。 */
    ghost(id: string, at: THREE.Vector3, color: THREE.ColorRepresentation) {
        this.ghosts.get(id)?.group.removeFromParent();
        const group = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.6,
            depthWrite: false,
            toneMapped: false
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.5, 4, 1), mat);
        ring.rotation.x = -Math.PI / 2;
        ring.rotation.z = Math.PI / 4;
        ring.position.y = 0.05;
        const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5 });
        const stem = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(0, 1.7, 0)]),
            lineMat
        );
        group.add(ring, stem);
        group.position.copy(at);
        this.group.add(group);
        this.ghosts.set(id, { group, life: 4, mat, lineMat });
    }

    clearGhost(id: string) {
        const g = this.ghosts.get(id);
        if (!g) return;
        g.group.removeFromParent();
        this.ghosts.delete(id);
    }

    clearAll() {
        for (const id of this.ghosts.keys()) this.clearGhost(id);
        for (const m of this.marks.splice(0)) this.dropMark(m);
        this.setOrder(null, null, 0xffffff);
        this.setDraft(null, 0xffffff);
    }

    update(dt: number, time: number) {
        for (let i = this.flashes.length - 1; i >= 0; i--) {
            const f = this.flashes[i];
            if (!f) continue;
            f.life -= dt;
            if (f.life <= 0) {
                f.sprite.removeFromParent();
                f.sprite.material.dispose();
                this.flashes.splice(i, 1);
            }
        }
        for (const m of this.muzzleLights) {
            m.life = Math.max(0, m.life - dt);
            if (m.life === 0) m.light.intensity = 0;
        }
        for (let i = this.sparks.length - 1; i >= 0; i--) {
            const s = this.sparks[i];
            if (!s) continue;
            s.life -= dt;
            const pos = s.position;
            const arr = s.coords;
            for (let k = 0; k < arr.length; k += 3) {
                const vy = (s.velocity[k + 1] ?? 0) - 9.8 * dt;
                s.velocity[k + 1] = vy;
                arr[k] = (arr[k] ?? 0) + (s.velocity[k] ?? 0) * dt;
                arr[k + 1] = (arr[k + 1] ?? 0) + vy * dt;
                arr[k + 2] = (arr[k + 2] ?? 0) + (s.velocity[k + 2] ?? 0) * dt;
            }
            pos.needsUpdate = true;
            s.points.material.opacity = Math.max(0, s.life * 3.5);
            if (s.life <= 0) {
                s.points.removeFromParent();
                s.points.geometry.dispose();
                s.points.material.dispose();
                this.sparks.splice(i, 1);
            }
        }
        for (const [id, g] of this.ghosts) {
            g.life -= dt;
            g.mat.opacity = Math.min(0.6, g.life * 0.3);
            g.lineMat.opacity = Math.min(0.45, g.life * 0.25);
            if (g.life <= 0) this.clearGhost(id);
        }
        if (this.blast) {
            const b = this.blast;
            b.age += dt;
            // 火球 0.6 秒
            const f = b.age / 0.6;
            b.fire.scale.setScalar(3 + 13 * easeOut(f * 1.6));
            b.fire.position.set(b.at.x, b.at.y + 1.2 + f * 1.5, b.at.z);
            b.fire.material.opacity = Math.max(0, 1 - Math.pow(f, 0.8));
            // 烟 2.2 秒
            const m = b.age / 2.2;
            b.smoke.scale.setScalar(6 + 12 * easeOut(m * 1.3));
            b.smoke.position.set(b.at.x, b.at.y + 1.5 + m * 4, b.at.z);
            b.smoke.material.opacity = 0.55 * Math.min(1, b.age / 0.25) * Math.max(0, 1 - m);
            // 冲击波 0.7 秒
            const r = b.age / 0.7;
            b.ring.scale.setScalar(1 + 26 * easeOut(r));
            b.ring.material.opacity = Math.max(0, 0.7 * (1 - r));
            this.blastLight.intensity = Math.max(0, 420 * (1 - b.age / 0.8));
            if (b.age >= 2.2) this.endBlast();
        }
        if (this.order.visible) {
            const s = 1 + Math.sin(time * 5) * 0.08;
            this.orderRing.scale.setScalar(s);
        }
        for (let i = this.marks.length - 1; i >= 0; i--) {
            const m = this.marks[i];
            if (!m) continue;
            m.age += dt;
            // 前一秒里环扩两次，之后停在原处慢慢淡掉
            const pulse = m.age < 1 ? (m.age * 2) % 1 : 1;
            m.ring.scale.setScalar(1 + easeOut(pulse) * 0.8);
            const fade = Math.min(1, (markSeconds - m.age) / 1);
            m.ring.material.opacity = 0.95 * fade * (m.age < 1 ? 1 - pulse * 0.5 : 1);
            m.beam.material.opacity = 0.85 * fade;
            if (m.age >= markSeconds) {
                this.dropMark(m);
                this.marks.splice(i, 1);
            }
        }
        if (this.draftFade > 0) {
            this.draftFade -= dt;
            this.draft.material.opacity = Math.max(0, Math.min(0.9, this.draftFade));
            if (this.draftFade <= 0) this.draft.visible = false;
        }
    }
}
