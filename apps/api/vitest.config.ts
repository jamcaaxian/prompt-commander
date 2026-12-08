import { defineConfig } from "vitest/config";

// 所有测试文件共用 globalSetup 起的一套 PostgreSQL 和 Redis，所以文件之间串行跑。
export default defineConfig({
    test: { globalSetup: ["test/global-setup.ts"], fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 }
});
