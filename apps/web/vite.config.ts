import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 开发时页面和接口同源：/api 转给本机的 api，/play 转给本机的 match，/admin 转给后台，和线上入口的分发一致。
export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        port: 5173,
        proxy: {
            "/api": "http://127.0.0.1:8787",
            "/play": { target: "ws://127.0.0.1:8788", ws: true },
            // 后台是另一个 Vite（5174，base /admin/），开发时也从这里进，和线上一样同源
            "/admin": { target: "http://127.0.0.1:5174", ws: true }
        }
    }
});
