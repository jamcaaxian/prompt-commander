import { roomCodeSchema, type TeamId } from "@pc/protocol";

export type GameSearch = { room?: string; team?: TeamId };

/**
 * 对局页网址上的房间号和队伍（/game?room=ABCD&team=1）。房间号不合法就当没有，开一局新的。
 * 路由把纯数字的参数读成数字（房间号 "2345"），这里转回字符串。
 */
export function gameSearch(search: Record<string, unknown>): GameSearch {
    const raw = typeof search.room === "number" ? String(search.room) : search.room;
    const room = typeof raw === "string" ? roomCodeSchema.safeParse(raw.toUpperCase()) : null;
    if (!room?.success) return {};
    return { room: room.data, team: search.team === 1 || search.team === "1" ? 1 : 0 };
}
