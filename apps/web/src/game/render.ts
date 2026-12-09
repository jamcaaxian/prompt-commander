// 渲染底层：WebGL（WebGLRenderer + EffectComposer）和 WebGPU（WebGPURenderer + 节点后期，按需加载）两套，画面一样。
// 自动选择：浏览器有真的 WebGPU 显卡（不是软件模拟）就用 WebGPU，否则用 WebGL；WebGPU 起不来也退回 WebGL。
// 网址加 ?gpu=webgl 或 ?gpu=webgpu 可以强制指定（测帧率、排查问题用）。
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

export type Backend = "webgpu" | "webgl";

export type View = {
    backend: Backend;
    /** 画在哪张画布上（WebGPU 起不来时会换一张新的） */
    canvas: HTMLCanvasElement;
    /** 为什么用了这个底层（给左上角和排查问题看） */
    reason: string;
    /** 阴影开关（省电画质关掉） */
    setShadows(on: boolean): void;
    resize(width: number, height: number, dpr: number): void;
    /** post：高画质走后期（泛光），省电画质直接画 */
    render(post: boolean): void;
    /** 开局前把材质都编译好 */
    compile(): Promise<void>;
    /** 上一帧画了多少次、多少三角形 */
    stats(): { calls: number; triangles: number };
    /** 离开对局时释放显卡资源 */
    dispose(): void;
};

/** 两套底层共用的设置：色调映射、阴影、环境光贴图、泛光参数。 */
export const look = {
    exposure: 1.2,
    shadowType: THREE.PCFShadowMap,
    environment: { sigma: 0.04, intensity: 0.22 },
    bloom: { strength: 0.42, radius: 0.45, threshold: 0.9 }
};

export function createWebGL(canvas: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.Camera, reason: string): View {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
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

    const target = new THREE.WebGLRenderTarget(1, 1, { samples: 4, type: THREE.HalfFloatType });
    const composer = new EffectComposer(renderer, target);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(
        new THREE.Vector2(1, 1),
        look.bloom.strength,
        look.bloom.radius,
        look.bloom.threshold
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    return {
        backend: "webgl",
        canvas,
        reason,
        setShadows: on => {
            renderer.shadowMap.enabled = on;
        },
        resize: (width, height, dpr) => {
            renderer.setPixelRatio(dpr);
            renderer.setSize(width, height, false);
            composer.setPixelRatio(dpr);
            composer.setSize(width, height);
            bloom.resolution.set(width / 2, height / 2);
        },
        render: post => {
            renderer.info.reset();
            if (post) composer.render();
            else renderer.render(scene, camera);
        },
        compile: async () => {
            renderer.compile(scene, camera);
        },
        stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
        dispose: () => {
            composer.dispose();
            target.dispose();
            environment.dispose();
            renderer.dispose();
        }
    };
}

/** 按浏览器的能力选底层，建好渲染器。WebGPU 的代码只在用到时才下载。 */
export async function createView(canvas: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.Camera): Promise<View> {
    const asked = new URLSearchParams(location.search).get("gpu");
    if (asked === "webgl") return createWebGL(canvas, scene, camera, "网址指定");
    const gpu = "gpu" in navigator ? navigator.gpu : undefined;
    if (!gpu) return createWebGL(canvas, scene, camera, "浏览器不支持 WebGPU");
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
    if (!adapter) return createWebGL(canvas, scene, camera, "无可用的 WebGPU 显卡");
    if (adapter.info.isFallbackAdapter && asked !== "webgpu")
        return createWebGL(canvas, scene, camera, "WebGPU 仅有软件模拟");
    try {
        const { createWebGPU } = await import("./render-webgpu");
        return await createWebGPU(canvas, scene, camera, asked === "webgpu" ? "网址指定" : "自动选择");
    } catch (err) {
        console.warn("WebGPU 启动失败，改用 WebGL", err);
        // WebGPU 的画布上下文已经占用了这个 canvas，换一个新的
        const fresh = canvas.cloneNode(false);
        if (!(fresh instanceof HTMLCanvasElement)) throw err;
        canvas.replaceWith(fresh);
        return createWebGL(fresh, scene, camera, "WebGPU 启动失败");
    }
}
