import { defineConfig } from "tsdown";

// 打包成 JS 再跑，而不是在镜像里直接跑 TS：工作区里的 @pc/* 包以源码导出，打进产物后运行目录
// 只需要生产依赖，启动也不用等转译。
export default defineConfig({
    entry: ["src/main.ts", "src/migrate.ts"],
    format: "esm",
    platform: "node",
    target: "node24",
    // package.json 是 "type": "module"，产物用 .js，和编排里的启动命令 dist/main.js 一致
    fixedExtension: false,
    noExternal: [/^@pc\//]
});
