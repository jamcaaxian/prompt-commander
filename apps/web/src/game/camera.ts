// 镜头：斜俯视、北在上，跟着一名队员走。拖动看别处（变成自由镜头），滚轮缩放，空格回到队员。
// 镜头远近跟着手里武器的视野走（狙击枪拉得最远），并往队员面朝的方向提前看一段，交火的双方基本都在画面里。
// 看哪一层由跟着的人决定；自由镜头时用 Tab 或小地图换层。看地下层时地面层在镜头中心一圈被剖开。
import * as THREE from "three";

export class CameraRig {
    readonly camera: THREE.PerspectiveCamera;
    /** 镜头看着的点（平滑过的） */
    readonly focus = new THREE.Vector3();
    private readonly goal = new THREE.Vector3();
    distance = 64;
    /** 按武器视野算出来的基础距离，乘上滚轮的缩放 */
    private base = 64;
    private zoomFactor = 1;
    /** 往面朝方向提前看的偏移（平滑过的） */
    private readonly ahead = new THREE.Vector2();
    readonly pitch = (61 * Math.PI) / 180;
    free = false;
    viewLevel = 0;
    /** 剖开的进度 0–1 */
    cut = 0;
    private first = true;

    constructor(aspect: number) {
        this.camera = new THREE.PerspectiveCamera(30, aspect, 0.5, 400);
    }

    /** 视野多远（米）：镜头退到能看全的距离。 */
    fitSight(sight: number) {
        this.base = sight * 2.05;
    }

    /** 跟着的人的位置和朝向；自由镜头时 follow 传 null。levelHeight 是当前看的那层的地面高度。 */
    update(dt: number, follow: THREE.Vector3 | null, yaw: number, levelHeight: number) {
        const lead = this.free || !follow ? 0 : this.distance * 0.2;
        this.ahead.lerp(new THREE.Vector2(Math.cos(yaw) * lead, Math.sin(yaw) * lead), 1 - Math.exp(-dt * 1.8));
        if (follow && !this.free) this.goal.set(follow.x + this.ahead.x, follow.y, follow.z + this.ahead.y);
        this.goal.y = levelHeight;
        if (this.first) {
            this.focus.copy(this.goal);
            this.first = false;
        }
        const k = 1 - Math.exp(-dt * (this.free ? 14 : 6));
        this.focus.lerp(this.goal, k);
        const want = THREE.MathUtils.clamp(this.base * this.zoomFactor, 18, 130);
        this.distance += (want - this.distance) * (1 - Math.exp(-dt * 4));
        const wantCut = this.viewLevel < 0 ? 1 : 0;
        this.cut += (wantCut - this.cut) * (1 - Math.exp(-dt * 7));
        const c = this.camera;
        c.position.set(
            this.focus.x,
            this.focus.y + Math.sin(this.pitch) * this.distance,
            this.focus.z + Math.cos(this.pitch) * this.distance
        );
        c.lookAt(this.focus);
    }

    /** 屏幕上拖了多少像素，镜头就跟着地面移动多少。 */
    pan(dx: number, dy: number, height: number) {
        const perPixel = (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / height;
        this.free = true;
        this.goal.x -= dx * perPixel;
        this.goal.z -= (dy * perPixel) / Math.sin(this.pitch);
    }

    zoom(delta: number) {
        this.zoomFactor = THREE.MathUtils.clamp(this.zoomFactor * Math.exp(delta * 0.0012), 0.35, 1.6);
    }

    jump(x: number, z: number, level: number) {
        this.free = true;
        this.goal.set(x, this.goal.y, z);
        this.viewLevel = level;
    }

    recenter() {
        this.free = false;
    }

    /** 剖开的半径：镜头越远剖得越大。 */
    get cutRadius(): number {
        return THREE.MathUtils.clamp(this.distance * 0.7, 16, 64);
    }

    /** 屏幕上的点（-1 到 1）落在当前这层地面上的位置。 */
    pick(ndc: THREE.Vector2, levelHeight: number): THREE.Vector3 | null {
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, this.camera);
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -levelHeight);
        return ray.ray.intersectPlane(plane, new THREE.Vector3());
    }
}
