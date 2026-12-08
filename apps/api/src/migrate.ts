import { createDb, migrate } from "@pc/db";

// 部署时在 api 启动前执行一次（compose 里的 migrate 服务）。迁移只加表、加列，旧代码也能接着跑。
const url = process.env.DATABASE_URL;
if (!url) throw new Error("缺少 DATABASE_URL");
const { db, pool } = createDb(url, 1);
await migrate(db, process.env.MIGRATIONS_DIR ?? "drizzle");
await pool.end();
console.log(JSON.stringify({ msg: "migrated" }));
