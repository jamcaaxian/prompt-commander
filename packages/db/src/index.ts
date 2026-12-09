import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as runMigrations } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema";

export * from "./schema";
export { schema };

export function createDb(url: string, max = 10) {
    const pool = new Pool({ connectionString: url, max });
    const db = drizzle({ client: pool, schema, casing: "snake_case" });
    return { db, pool };
}

export type Db = ReturnType<typeof createDb>["db"];

/** 执行迁移。`folder` 指向 drizzle 生成的目录：开发时在包里，镜像里随产物一起拷到运行目录。 */
export async function migrate(db: Db, folder: string) {
    await runMigrations(db, { migrationsFolder: path.resolve(folder) });
}
export { Secrets } from "./secrets";
export * from "./model";
export * from "./membership";
