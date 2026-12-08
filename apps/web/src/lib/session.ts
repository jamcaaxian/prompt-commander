import { ApiFailure, getJson, siteSettingsSchema, userView } from "@pc/protocol";
import { queryOptions } from "@tanstack/react-query";

/** 当前登录的人；没登录是 null，不是错误。 */
export const meQuery = queryOptions({
    queryKey: ["me"],
    queryFn: async () => {
        try {
            return await getJson("/me", userView);
        } catch (error) {
            if (error instanceof ApiFailure && error.status === 401) return null;
            throw error;
        }
    },
    staleTime: 60_000
});

export const siteQuery = queryOptions({
    queryKey: ["site"],
    queryFn: () => getJson("/site", siteSettingsSchema),
    staleTime: 300_000
});
