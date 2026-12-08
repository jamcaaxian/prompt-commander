import { settings, type Db } from "@pc/db";
import { defaultSiteSettings, siteSettingsSchema, type SiteSettings } from "@pc/protocol";
import { eq } from "drizzle-orm";
import { audit } from "./audit";
import type { Meta } from "./deps";

export async function getSite(db: Db): Promise<SiteSettings> {
    const [row] = await db.select().from(settings).where(eq(settings.key, "site"));
    // 以后加字段时，旧数据缺的字段用默认值补上；存的值坏了就整体回到默认
    const saved = siteSettingsSchema.partial().safeParse(row?.value ?? {});
    return { ...defaultSiteSettings, ...(saved.success ? saved.data : {}) };
}

export async function saveSite(db: Db, actorId: string, input: SiteSettings, meta: Meta) {
    await db.transaction(async tx => {
        await tx
            .insert(settings)
            .values({ key: "site", value: input, updatedBy: actorId })
            .onConflictDoUpdate({
                target: settings.key,
                set: { value: input, updatedBy: actorId, updatedAt: new Date() }
            });
        await audit(tx, { actorId, action: "site.update", detail: input }, meta);
    });
}
