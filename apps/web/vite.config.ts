import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 开发时页面和接口同源：/api 转给本机的 api，/play 转给本机的 match，/admin 转给后台，和线上入口的分发一致。
export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        port: 5173,
        proxy: {
            // 不改 Host：api 的同源检查拿 Origin 和 Host 比（简写形式会把 Host 改成 127.0.0.1:8787，局域网打开时拿票据会被拒）
            "/api": { target: "http://127.0.0.1:8787", changeOrigin: false },
            "/play": { target: "ws://127.0.0.1:8788", ws: true },
            // 后台是另一个 Vite（5174，base /admin/），开发时也从这里进，和线上一样同源
            "/admin": { target: "http://127.0.0.1:5174", ws: true }
        }
    }
});
