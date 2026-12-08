import { defineConfig } from "drizzle-kit";

// 只用来从 schema 生成迁移文件，不连数据库。
export default defineConfig({
    dialect: "postgresql",
    schema: "./src/schema.ts",
    out: "./drizzle",
    casing: "snake_case"
});
