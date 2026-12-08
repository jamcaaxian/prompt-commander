// 排行榜。

import { ACHIEVEMENT_MAP } from "../../../shared/profile.ts";
import type { LeaderRow } from "../../../shared/protocol.ts";
import { api } from "../api.ts";
import { h, modal, svg, toast } from "../dom.ts";
import { faceSvg } from "../look.ts";
import { openProfile } from "./profile.ts";

export async function openLeaderboard(): Promise<void> {
  let rows: LeaderRow[];
  try {
    rows = (await api<{ rows: LeaderRow[] }>("GET", "/api/leaderboard")).rows;
  } catch (e) {
    toast((e as Error).message, "error");
    return;
  }
  const medal = (r: number) => (r === 1 ? "🥇" : r === 2 ? "🥈" : r === 3 ? "🥉" : String(r));
  let close = () => {};
  const body = rows.length
    ? h(
        "table",
        { class: "table leader" },
        h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, "玩家"), h("th", {}, "积分"), h("th", {}, "第一"), h("th", {}, "对局"), h("th", {}, "击杀"))),
        h(
          "tbody",
          {},
          ...rows.map((r) =>
            h(
              "tr",
              { class: "clickable", onclick: () => (close(), void openProfile(r.username)) },
              h("td", { class: "rank" }, medal(r.rank)),
              h(
                "td",
                {},
                h("span", { class: "who" }, svg(faceSvg(r.face, r.color, 28)), r.username, r.title && h("span", { class: "title-tag" }, ACHIEVEMENT_MAP[r.title]?.name ?? "")),
              ),
              h("td", {}, h("b", {}, String(r.points))),
              h("td", {}, String(r.wins)),
              h("td", {}, String(r.matches)),
              h("td", {}, String(r.kills)),
            ),
          ),
        ),
      )
    : h("div", { class: "empty" }, "还没有人打完过对局");
  close = modal("排行榜", h("div", {}, h("p", { class: "muted small" }, "积分：第 1 名 10 分、第 2 名 7 分、第 3 名 5 分、第 4 名 3 分，之后 1 分；每次击杀再加 2 分。"), body), { wide: true });
}
