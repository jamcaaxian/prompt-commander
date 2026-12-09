// 极简士兵：几块低多边形拼的人（头盔、身体、背包、枪），队伍颜色的灯条在头盔一圈和背包顶上，
// 俯视时一眼认出是哪边。走路、开枪后坐、中弹、倒地都是程序动画。
// 模型朝 +x，右手边是 +z；场景里按 yaw 转（0 朝东，π/2 朝南）。
import type { WeaponId } from "@pc/sim/rules";
import * as THREE from "three";

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
/** 一块投影子的部件，挂到 parent 上 */
const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
};
const geo = {
    leg: box(0.17, 0.86, 0.17).translate(0, -0.43, 0),
    boot: box(0.27, 0.11, 0.17).translate(0.04, -0.86, 0),
    pelvis: box(0.25, 0.2, 0.38),
    vest: box(0.32, 0.5, 0.46),
    pack: box(0.17, 0.4, 0.34),
    strip: box(0.19, 0.035, 0.3),
    head: new THREE.SphereGeometry(0.11, 12, 10),
    helmet: new THREE.SphereGeometry(0.15, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    halo: new THREE.TorusGeometry(0.152, 0.014, 6, 32),
    arm: box(0.09, 0.09, 1).translate(0, 0, 0.5),
    ring: new THREE.RingGeometry(0.46, 0.51, 40),
    pulse: new THREE.RingGeometry(0.58, 0.62, 48)
};
const gunLength: Record<WeaponId, number> = { pistol: 0.22, smg: 0.46, rifle: 0.74, sniper: 0.98 };

const suit = new THREE.MeshStandardMaterial({ color: 0x3a414c, roughness: 0.85 });
const vestMat = new THREE.MeshStandardMaterial({ color: 0x4d5562, roughness: 0.7 });
const packMat = new THREE.MeshStandardMaterial({ color: 0x404651, roughness: 0.8 });
const bootMat = new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.7 });
const skin = new THREE.MeshStandardMaterial({ color: 0x8a7464, roughness: 0.75 });
const helmetMat = new THREE.MeshStandardMaterial({ color: 0x2e333b, roughness: 0.45, metalness: 0.25 });
const gunMat = new THREE.MeshStandardMaterial({ color: 0x131518, roughness: 0.4, metalness: 0.6 });

export type Pose = {
    x: number;
    y: number;
    z: number;
    yaw: number;
    /** 水平速度（米/秒） */
    speed: number;
    alive: boolean;
};

export class Soldier {
    readonly root = new THREE.Group();
    private readonly body = new THREE.Group();
    private readonly legL = new THREE.Group();
    private readonly legR = new THREE.Group();
    private readonly torso = new THREE.Group();
    private readonly gun = new THREE.Group();
    private readonly armL: THREE.Mesh;
    private readonly armR: THREE.Mesh;
    private readonly glowMat: THREE.MeshStandardMaterial;
    private readonly ringMat: THREE.MeshBasicMaterial;
    private readonly pulse: THREE.Mesh | null = null;
    private readonly pulseMat: THREE.MeshBasicMaterial;
    private weapon: WeaponId | null = null;
    private phase = Math.random() * 10;
    private recoil = 0;
    private flinch = 0;
    private fall = 0;
    private fallSide = 0;
    private dead = false;
    readonly muzzle = new THREE.Object3D();

    constructor(color: THREE.ColorRepresentation, mine: boolean) {
        this.glowMat = new THREE.MeshStandardMaterial({
            color: 0x111111,
            emissive: new THREE.Color(color),
            emissiveIntensity: 1.9,
            roughness: 0.4
        });
        this.ringMat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: mine ? 0.8 : 0.34,
            depthWrite: false,
            toneMapped: false
        });

        this.root.add(this.body);
        // 腿：髋关节在 0.92 米
        for (const [leg, z] of [
            [this.legL, -0.11],
            [this.legR, 0.11]
        ] as const) {
            leg.position.set(0, 0.92, z);
            mesh(geo.leg, suit, leg);
            mesh(geo.boot, bootMat, leg);
            this.body.add(leg);
        }
        this.torso.position.y = 0.92;
        this.body.add(this.torso);
        mesh(geo.pelvis, suit, this.torso, 0, 0.06, 0);
        mesh(geo.vest, vestMat, this.torso, 0.01, 0.4, 0);
        mesh(geo.pack, packMat, this.torso, -0.23, 0.42, 0);
        mesh(geo.strip, this.glowMat, this.torso, -0.23, 0.64, 0);
        mesh(geo.head, skin, this.torso, 0.02, 0.76, 0);
        const helmet = mesh(geo.helmet, helmetMat, this.torso, 0.01, 0.78, 0);
        helmet.scale.set(1.05, 0.9, 1);
        const halo = mesh(geo.halo, this.glowMat, this.torso, 0.01, 0.8, 0);
        halo.rotation.x = Math.PI / 2;
        halo.castShadow = false;

        this.gun.position.set(0.16, 0.38, 0.1);
        this.torso.add(this.gun);
        this.armR = mesh(geo.arm, suit, this.torso);
        this.armL = mesh(geo.arm, suit, this.torso);
        this.gun.add(this.muzzle);

        const ring = new THREE.Mesh(geo.ring, this.ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.03;
        ring.renderOrder = 2;
        this.root.add(ring);
        this.pulseMat = this.ringMat.clone();
        if (mine) {
            const pulse = new THREE.Mesh(geo.pulse, this.pulseMat);
            pulse.rotation.x = -Math.PI / 2;
            pulse.position.y = 0.03;
            this.root.add(pulse);
            this.pulse = pulse;
        }
        this.setWeapon("pistol");
    }

    setColor(color: THREE.ColorRepresentation) {
        this.glowMat.emissive.set(color);
        this.ringMat.color.set(color);
        this.pulseMat.color.set(color);
    }

    setWeapon(w: WeaponId) {
        if (this.weapon === w) return;
        this.weapon = w;
        this.gun.clear();
        const len = gunLength[w];
        const body = new THREE.Mesh(box(len, 0.08, 0.06).translate(len / 2, 0, 0), gunMat);
        body.castShadow = true;
        this.gun.add(body);
        if (w !== "pistol") {
            const stock = new THREE.Mesh(box(0.18, 0.1, 0.05).translate(-0.09, -0.02, 0), gunMat);
            const mag = new THREE.Mesh(box(0.06, 0.14, 0.04).translate(len * 0.36, -0.1, 0), gunMat);
            this.gun.add(stock, mag);
        }
        if (w === "sniper") {
            const scope = new THREE.Mesh(
                new THREE.CylinderGeometry(0.03, 0.03, 0.24, 10).rotateZ(Math.PI / 2).translate(len * 0.42, 0.07, 0),
                gunMat
            );
            this.gun.add(scope);
        }
        this.muzzle.position.set(len + 0.02, 0, 0);
        this.gun.add(this.muzzle);
        // 手臂：右手握把，左手托护木（手枪两只手都在握把）
        const shoulderR = new THREE.Vector3(0, 0.56, 0.22),
            shoulderL = new THREE.Vector3(0, 0.56, -0.22);
        const grip = new THREE.Vector3(0.18, 0.36, 0.1);
        const fore =
            w === "pistol" ? new THREE.Vector3(0.36, 0.38, 0.06) : new THREE.Vector3(0.16 + len * 0.55, 0.37, 0.07);
        if (w === "pistol") {
            this.gun.position.set(0.36, 0.4, 0.06);
            grip.set(0.36, 0.38, 0.08);
        } else this.gun.position.set(0.16, 0.38, 0.1);
        this.limb(this.armR, shoulderR, grip);
        this.limb(this.armL, shoulderL, fore);
    }

    private limb(arm: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3) {
        arm.position.copy(from);
        arm.scale.set(1, 1, from.distanceTo(to));
        const dir = to.clone().sub(from).normalize();
        arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    }

    /** 开了一枪：枪往后一顿。 */
    shoot() {
        this.recoil = 1;
    }

    /** 中弹：身体一晃。 */
    hit() {
        this.flinch = 1;
    }

    /** 每帧更新姿势和动画。 */
    update(dt: number, pose: Pose, time: number) {
        this.root.position.set(pose.x, pose.y, pose.z);
        this.root.rotation.y = -pose.yaw;
        if (!pose.alive) {
            if (!this.dead) {
                this.dead = true;
                this.fall = 0;
                this.fallSide = (Math.random() - 0.5) * 0.6;
                this.glowMat.emissiveIntensity = 0.5;
                this.ringMat.opacity = 0;
                if (this.pulse) this.pulse.visible = false;
            }
            this.fall = Math.min(1, this.fall + dt / 0.5);
            // 先快后慢地往后倒，最后轻轻弹一下
            const f = this.fall;
            const ease = 1 - Math.pow(1 - f, 3) + Math.sin(f * Math.PI) * 0.04;
            this.body.rotation.z = ease * (Math.PI / 2) * 0.96;
            this.body.rotation.x = ease * this.fallSide;
            this.body.position.y = -ease * 0.06;
            this.legL.rotation.z = this.legR.rotation.z = 0;
            return;
        }
        if (this.dead) {
            this.dead = false;
            this.body.rotation.set(0, 0, 0);
            this.body.position.y = 0;
            this.glowMat.emissiveIntensity = 1.9;
            this.ringMat.opacity = this.pulse ? 0.8 : 0.34;
            if (this.pulse) this.pulse.visible = true;
        }
        const k = Math.min(1, pose.speed / 4.5);
        this.phase += dt * pose.speed * 2.3;
        const swing = Math.sin(this.phase) * 0.62 * k;
        this.legL.rotation.z = swing;
        this.legR.rotation.z = -swing;
        this.torso.position.y = 0.92 + Math.abs(Math.cos(this.phase)) * 0.035 * k;
        this.torso.rotation.z = -0.08 * k; // 跑起来身体前倾
        this.recoil = Math.max(0, this.recoil - dt * 14);
        this.flinch = Math.max(0, this.flinch - dt * 6);
        this.gun.position.x = (this.weapon === "pistol" ? 0.36 : 0.16) - this.recoil * 0.07;
        this.gun.rotation.z = this.recoil * 0.12;
        this.torso.rotation.x = Math.sin(time * 40) * this.flinch * 0.12;
        if (this.pulse) {
            const t = (time * 0.7) % 1;
            this.pulse.scale.setScalar(1 + t * 0.7);
            this.pulseMat.opacity = 0.7 * (1 - t);
        }
    }
}
