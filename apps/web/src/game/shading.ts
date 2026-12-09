// 地图材质的两处改动：
// 1. 视野：只有本方看得见的地方是亮的，其余压暗、去色（每层一张视野贴图，按世界坐标 xz 采样）。
// 2. 剖开：镜头在地下时，地面层在镜头中心一圈内被挖掉（边缘做抖动渐隐），露出下面一层。
// 这里是 WebGL 的写法（改内置着色器）；WebGPU 用节点材质另写一份（render-webgpu.ts），开局前用 usePatcher 换掉。
import * as THREE from "three";

export const shared = {
    pcMapSize: { value: new THREE.Vector2(1, 1) },
    /** 看不见的地方剩多少亮度 */
    pcDim: { value: 0.2 },
    /** 剖开：圆心 x、z，半径，进度 0–1 */
    pcCut: { value: new THREE.Vector4(0, 0, 0, 0) }
};

export type LevelTextures = { vis: { value: THREE.Texture }; ao: { value: THREE.Texture } };

export type Patch = {
    level: LevelTextures;
    /** 另一层的视野（楼梯坡道两层都算） */
    other?: LevelTextures;
    /** 属于地面层：剖开时会被挖掉 */
    upper?: boolean;
    /** 采样墙脚的环境光遮蔽（只给地面用） */
    ao?: boolean;
    /** 不受视野影响（屋顶：建筑的轮廓一直看得清） */
    always?: boolean;
};

const head = /* glsl */ `
varying vec3 vPcWorld;
uniform sampler2D pcVis;
uniform sampler2D pcVis2;
uniform sampler2D pcAo;
uniform vec2 pcMapSize;
uniform float pcDim;
uniform vec4 pcCut;
// 交错梯度噪声：屏幕空间的抖动阈值，剖口边缘用它渐隐
float pcBayer(vec2 p) {
    return fract(52.9829189 * fract(dot(floor(p), vec2(0.06711056, 0.00583715))));
}
`;

const cut = /* glsl */ `
#ifdef PC_UPPER
if (pcCut.w > 0.001) {
    float pcD = distance(vPcWorld.xz, pcCut.xy);
    float pcR = pcCut.z * pcCut.w;
    float pcKeep = smoothstep(pcR - 3.0, pcR, pcD);
    if (pcKeep < pcBayer(gl_FragCoord.xy)) discard;
}
#endif
`;

const light = /* glsl */ `
#ifndef PC_ALWAYS
vec2 pcUv = vPcWorld.xz / pcMapSize;
float pcV = texture2D(pcVis, pcUv).r;
#ifdef PC_DUAL
pcV = max(pcV, texture2D(pcVis2, pcUv).r);
#endif
#ifdef PC_AO
outgoingLight *= mix(0.32, 1.0, texture2D(pcAo, pcUv).r);
#endif
float pcLum = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
vec3 pcDark = mix(vec3(pcLum), outgoingLight, 0.25) * vec3(0.8, 0.9, 1.12) * pcDim;
outgoingLight = mix(pcDark, outgoingLight * 1.1, pcV);
#endif
#include <opaque_fragment>
`;

/** 给材质装上视野和剖开的一套写法：WebGL 改内置着色器，WebGPU 换成节点材质。 */
export type Patcher = {
    mesh(material: THREE.MeshStandardMaterial, p: Patch): THREE.Material;
    line(material: THREE.LineBasicMaterial): THREE.Material;
};

const glsl: Patcher = { mesh: patchGlsl, line: patchLineGlsl };
let current: Patcher = glsl;

/** 换一套写法；要在生成地图之前调用。不传就换回 WebGL 的写法（WebGPU 画面关掉时）。 */
export function usePatcher(patcher: Patcher = glsl) {
    current = patcher;
}

/** 给地图上的材质装上视野和剖开，返回装好的材质（WebGPU 下是另一个材质）。 */
export const patch = (material: THREE.MeshStandardMaterial, p: Patch) => current.mesh(material, p);

/** 地面层的描边线也要跟着剖开。 */
export const patchLine = (material: THREE.LineBasicMaterial) => current.line(material);

function patchLineGlsl<M extends THREE.LineBasicMaterial>(material: M): M {
    material.defines = { ...material.defines, PC_UPPER: "" };
    material.onBeforeCompile = shader => {
        shader.uniforms.pcCut = shared.pcCut;
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying vec3 vPcWorld;")
            .replace(
                "#include <project_vertex>",
                "#include <project_vertex>\nvPcWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;"
            );
        shader.fragmentShader = shader.fragmentShader
            .replace(
                "#include <common>",
                `#include <common>
varying vec3 vPcWorld;
uniform vec4 pcCut;
float pcBayer(vec2 p) { return fract(52.9829189 * fract(dot(floor(p), vec2(0.06711056, 0.00583715)))); }`
            )
            .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${cut}`);
    };
    return material;
}

function patchGlsl<M extends THREE.MeshStandardMaterial>(material: M, p: Patch): M {
    material.defines = {
        ...material.defines,
        ...(p.upper ? { PC_UPPER: "" } : {}),
        ...(p.ao ? { PC_AO: "" } : {}),
        ...(p.other ? { PC_DUAL: "" } : {}),
        ...(p.always ? { PC_ALWAYS: "" } : {})
    };
    material.onBeforeCompile = shader => {
        shader.uniforms.pcVis = p.level.vis;
        shader.uniforms.pcVis2 = p.other?.vis ?? p.level.vis;
        shader.uniforms.pcAo = p.level.ao;
        shader.uniforms.pcMapSize = shared.pcMapSize;
        shader.uniforms.pcDim = shared.pcDim;
        shader.uniforms.pcCut = shared.pcCut;
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying vec3 vPcWorld;")
            .replace(
                "#include <project_vertex>",
                "#include <project_vertex>\nvPcWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;"
            );
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", `#include <common>\n${head}`)
            .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${cut}`)
            .replace("#include <opaque_fragment>", light);
    };
    return material;
}
