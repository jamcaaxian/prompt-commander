import { defineConfig } from "tsdown";

export default defineConfig({
    entry: ["src/main.ts"],
    format: "esm",
    platform: "node",
    target: "node24",
    // package.json 是 "type": "module"，产物用 .js，和编排里的启动命令 dist/main.js 一致
    fixedExtension: false,
    noExternal: [/^@pc\//]
});
