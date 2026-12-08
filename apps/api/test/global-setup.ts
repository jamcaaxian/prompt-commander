import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createDb, migrate } from "@pc/db";
import type { TestProject } from "vitest/node";

declare module "vitest" {
    export interface ProvidedContext {
        databaseUrl: string;
        redisUrl: string;
    }
}

// 镜像和部署用的一样，取自 AWS 公共仓库里的 Docker 官方镜像副本
export default async function setup(project: TestProject) {
    const [pg, redis] = await Promise.all([
        new PostgreSqlContainer("public.ecr.aws/docker/library/postgres:17").start(),
        new RedisContainer("public.ecr.aws/docker/library/redis:8-alpine").start()
    ]);
    const { db, pool } = createDb(pg.getConnectionUri(), 1);
    await migrate(db, new URL("../../../packages/db/drizzle", import.meta.url).pathname);
    await pool.end();
    project.provide("databaseUrl", pg.getConnectionUri());
    project.provide("redisUrl", redis.getConnectionUrl());
    return async () => {
        await Promise.all([pg.stop(), redis.stop()]);
    };
}
