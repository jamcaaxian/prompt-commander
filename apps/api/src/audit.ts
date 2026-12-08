import { auditLogs, type Db } from "@pc/db";
import type { Meta } from "./deps";

export async function audit(
    db: Pick<Db, "insert">,
    entry: { actorId: string | null; action: string; target?: string; detail?: unknown },
    meta: Meta
) {
    await db.insert(auditLogs).values({ ...entry, ip: meta.ip });
}
