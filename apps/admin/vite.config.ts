import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 后台挂在 /admin/ 下，和玩家前端同一个域名、同一个登录态。
export default defineConfig({
    base: "/admin/",
    plugins: [react(), tailwindcss()],
    server: { port: 5174, proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } } }
});
