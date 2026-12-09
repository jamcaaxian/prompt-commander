// WebGPU 底层：WebGPURenderer + 节点后期（泛光），地图材质换成节点材质，视野和剖开用 TSL 重写一遍，效果和 WebGL 那份一样。
// 只在选了 WebGPU 时才下载（render.ts 里动态 import）。
import * as THREE from "three/webgpu";
import {
    bool,
    dot,
    float,
    floor,
    fract,
    max,
    mix,
    pass,
    positionWorld,
    screenCoordinate,
    smoothstep,
    texture,
    uniform,
    vec2,
    vec3
} from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { look, type View } from "./render";
import { shared, usePatcher, type Patch } from "./shading";

// 和 WebGL 那份共用同一组数值对象：main.ts 改 shared 里的值，两边都跟着变
const mapSize = uniform(shared.pcMapSize.value);
const cut = uniform(shared.pcCut.value);
const dim = uniform(shared.pcDim.value);

/** 交错梯度噪声：屏幕空间的抖动阈值，剖口边缘用它渐隐 */
const bayer = () => fract(float(52.9829189).mul(fract(dot(floor(screenCoordinate.xy), vec2(0.06711056, 0.00583715)))));

/** 剖开时地面层在镜头中心一圈内挖掉：返回 true 的像素留下 */
const keep = () => {
    const d = positionWorld.xz.distance(cut.xy);
    const r = cut.z.mul(cut.w);
    return cut.w.lessThanEqual(0.001).or(smoothstep(r.sub(3), r, d).greaterThanEqual(bayer()));
};

/** 地图材质：标准材质的光照算完以后，按视野压暗、去色（和 WebGL 那份的 opaque_fragment 同一处）。 */
class FieldMaterial extends THREE.MeshStandardNodeMaterial {
    private readonly pc: Patch;

    constructor(source: THREE.MeshStandardMaterial, pc: Patch) {
        super();
        this.pc = pc;
        this.color.copy(source.color);
        this.roughness = source.roughness;
        this.metalness = source.metalness;
        this.map = source.map;
        this.emissive.copy(source.emissive);
        this.emissiveIntensity = source.emissiveIntensity;
        this.emissiveMap = source.emissiveMap;
        this.transparent = source.transparent;
        this.opacity = source.opacity;
        this.side = source.side;
        this.depthWrite = source.depthWrite;
        this.polygonOffset = source.polygonOffset;
        this.polygonOffsetFactor = source.polygonOffsetFactor;
        this.polygonOffsetUnits = source.polygonOffsetUnits;
        this.toneMapped = source.toneMapped;
        this.flatShading = source.flatShading;
        this.vertexColors = source.vertexColors;
        this.name = source.name;
        if (pc.upper) {
            this.maskNode = keep();
            // 阴影不跟着挖：剖开只是为了看下面一层，灯光照不进去
            this.maskShadowNode = bool(true);
        }
    }

    // 节点材质按“类型 + 节点属性”缓存着色器；视野贴图和开关不在节点属性里，要加进缓存键，
    // 不然先编译的那个材质的着色器会被别的层、别的开关的材质拿去用（地下层就会不压暗）
    override customProgramCacheKey() {
        const p = this.pc;
        const flags = [
            p.level.vis.value.uuid,
            p.other?.vis.value.uuid ?? "",
            p.ao ? "ao" : "",
            p.always ? "always" : "",
            p.upper ? "upper" : ""
        ];
        return `${super.customProgramCacheKey()}|${flags.join("|")}`;
    }

    override setupLighting(builder: THREE.NodeBuilder) {
        const base = super.setupLighting(builder);
        // three 的类型声明里 setupLighting 返回不带类型的 Node，实际是光照后的 vec3：按实际类型认一下
        if (this.pc.always || !isVec3(base, builder)) return base;
        const lit = base;
        const uv = positionWorld.xz.div(mapSize);
        let seen = texture(this.pc.level.vis.value, uv).r;
        if (this.pc.other) seen = max(seen, texture(this.pc.other.vis.value, uv).r);
        const light = this.pc.ao ? lit.mul(mix(0.32, 1, texture(this.pc.level.ao.value, uv).r)) : lit;
        const luma = dot(light, vec3(0.299, 0.587, 0.114));
        const dark = mix(vec3(luma), light, 0.25)
            .mul(vec3(0.8, 0.9, 1.12))
            .mul(dim);
        return mix(dark, light.mul(1.1), seen);
    }
}

const isVec3 = (node: THREE.Node, builder: THREE.NodeBuilder): node is THREE.Node<"vec3"> =>
    node.getNodeType(builder) === "vec3";

function fieldLine(source: THREE.LineBasicMaterial): THREE.Material {
    const m = new THREE.LineBasicNodeMaterial();
    m.color.copy(source.color);
    m.transparent = source.transparent;
    m.opacity = source.opacity;
    m.depthWrite = source.depthWrite;
    m.maskNode = keep();
    return m;
}

export async function createWebGPU(
    canvas: HTMLCanvasElement,
    scene: THREE.Scene,
    camera: THREE.Camera,
    reason: string
): Promise<View> {
    const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    await renderer.init();
    // WebGPURenderer 在没有 WebGPU 时会自己退到 WebGL 2；那种情况我们宁可用原来的 WebGL 底层
    if (!(renderer.backend instanceof THREE.WebGPUBackend)) {
        void renderer.dispose();
        throw new Error("WebGPU 后端不可用");
    }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = look.exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = look.shadowType;
    renderer.info.autoReset = false;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), look.environment.sigma);
    scene.environment = environment.texture;
    scene.environmentIntensity = look.environment.intensity;
    pmrem.dispose();

    const pipeline = new THREE.RenderPipeline(renderer);
    const scenePass = pass(scene, camera);
    const color = scenePass.getTextureNode("output");
    const glow = bloom(color, look.bloom.strength, look.bloom.radius, look.bloom.threshold);
    pipeline.outputNode = color.add(glow);

    usePatcher({ mesh: (m, p) => new FieldMaterial(m, p), line: fieldLine });

    return {
        backend: "webgpu",
        canvas,
        reason,
        setShadows: on => {
            renderer.shadowMap.enabled = on;
        },
        resize: (width, height, dpr) => {
            renderer.setPixelRatio(dpr);
            renderer.setSize(width, height, false);
        },
        render: post => {
            renderer.info.reset();
            if (post) pipeline.render();
            else renderer.render(scene, camera);
        },
        compile: async () => {
            await renderer.compileAsync(scene, camera);
        },
        stats: () => ({ calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles }),
        dispose: () => {
            pipeline.dispose();
            environment.dispose();
            void renderer.dispose();
            usePatcher();
        }
    };
}
