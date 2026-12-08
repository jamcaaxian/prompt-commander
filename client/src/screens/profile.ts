// 个人资料：头像（脸 + 颜色）、称号、成就、战绩；改密码。

import { AVATAR_COLORS, AVATAR_COLOR_NAMES, MODE_NAMES } from "../../../shared/constants.ts";
import { ACHIEVEMENTS, ACHIEVEMENT_MAP, FACES } from "../../../shared/profile.ts";
import { MAP_NAMES, type MapTheme, type MatchSummary, type UserPublic, type UserSelf } from "../../../shared/protocol.ts";
import { api, setToken } from "../api.ts";
import { fill, h, modal, svg, toast } from "../dom.ts";
import { faceSvg } from "../look.ts";
import { set, state } from "../store.ts";

export async function openProfile(username: string): Promise<void> {
  let data: { user: UserPublic; recent: MatchSummary[] };
  try {
    data = await api("GET", `/api/users/${encodeURIComponent(username)}`);
  } catch (e) {
    toast((e as Error).message, "error");
    return;
  }
  const isMe = state.user?.username === data.user.username;
  const body = h("div", { class: "profile" });
  const draw = () => {
    const u: UserPublic = isMe && state.user ? state.user : data.user;
    const have = new Set(u.achievements);
    const head = h(
      "div",
      { class: "profile-head" },
      svg(faceSvg(u.face, u.color, 88)),
      h(
        "div",
        {},
        h("div", { class: "profile-name" }, u.username, u.isAdmin && h("span", { class: "badge" }, "管理员")),
        u.title ? h("div", { class: "title-tag big" }, ACHIEVEMENT_MAP[u.title]?.name) : h("div", { class: "muted small" }, "还没有佩戴称号"),
        h(
          "div",
          { class: "stats-line" },
          ...[
            ["积分", u.stats.points],
            ["对局", u.stats.matches],
            ["第一", u.stats.wins],
            ["击杀", u.stats.kills],
            ["拆箱", u.stats.crates],
          ].map(([k, v]) => h("div", {}, h("b", {}, String(v)), h("span", {}, String(k)))),
        ),
      ),
    );
    const editor = isMe && state.user ? editAvatar(state.user, draw) : null;
    const ach = h(
      "div",
      { class: "ach-grid" },
      ...ACHIEVEMENTS.map((a) => {
        const got = have.has(a.id);
        const wearing = u.title === a.id;
        return h(
          "button",
          {
            class: `ach ${got ? "got" : ""} ${wearing ? "wearing" : ""}`,
            disabled: !isMe || !got,
            title: isMe && got ? (wearing ? "点一下摘下称号" : "点一下佩戴为称号") : a.desc,
            onclick: async () => {
              try {
                const r = await api<{ user: UserSelf }>("PATCH", "/api/me", { title: wearing ? "" : a.id });
                set("user", r.user);
                draw();
              } catch (e) {
                toast((e as Error).message, "error");
              }
            },
          },
          h("b", {}, a.name),
          h("span", {}, a.desc),
          wearing && h("i", {}, "佩戴中"),
        );
      }),
    );
    const recent = data.recent.length
      ? h(
          "table",
          { class: "table" },
          h("thead", {}, h("tr", {}, h("th", {}, "时间"), h("th", {}, "模式"), h("th", {}, "地图"), h("th", {}, "名次"), h("th", {}, "击杀"), h("th", {}, "积分"))),
          h(
            "tbody",
            {},
            ...data.recent.map((m) =>
              h(
                "tr",
                {},
                h("td", {}, new Date(m.endedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })),
                h("td", {}, MODE_NAMES[m.mode]),
                h("td", {}, MAP_NAMES[m.map as MapTheme] ?? m.map),
                h("td", {}, m.place === 1 ? "🏆 1" : String(m.place)),
                h("td", {}, String(m.kills)),
                h("td", {}, `+${m.points}`),
              ),
            ),
          ),
        )
      : h("div", { class: "muted" }, "还没打过对局");
    fill(
      body,
      head,
      editor,
      h("h3", {}, `成就（${have.size}/${ACHIEVEMENTS.length}）`, isMe && h("span", { class: "muted small" }, "拿到的成就可以当称号戴")),
      ach,
      h("h3", {}, "最近对局"),
      recent,
      isMe && passwordForm(),
    );
  };
  draw();
  modal(isMe ? "我的资料" : `${data.user.username} 的资料`, body, { wide: true });
}

function editAvatar(u: UserSelf, redraw: () => void): HTMLElement {
  const have = new Set(u.achievements);
  const save = async (patch: Record<string, unknown>) => {
    try {
      const r = await api<{ user: UserSelf }>("PATCH", "/api/me", patch);
      set("user", r.user);
      redraw();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return h(
    "div",
    { class: "avatar-edit" },
    h("h3", {}, "脸"),
    h(
      "div",
      { class: "face-grid" },
      ...FACES.map((f) => {
        const locked = !!f.unlock && !have.has(f.unlock);
        return h(
          "button",
          {
            class: `face-opt ${u.face === f.id ? "on" : ""} ${locked ? "locked" : ""}`,
            title: locked ? `解锁成就「${ACHIEVEMENT_MAP[f.unlock!].name}」后可用` : f.name,
            onclick: () => (locked ? toast(`先拿到成就「${ACHIEVEMENT_MAP[f.unlock!].name}」`) : void save({ face: f.id })),
          },
          svg(faceSvg(f.id, u.color, 44)),
          h("span", {}, locked ? "🔒" : f.name),
        );
      }),
    ),
    h("h3", {}, "颜色"),
    h(
      "div",
      { class: "color-grid" },
      ...AVATAR_COLORS.map((c, i) =>
        h("button", { class: `swatch ${u.color === i ? "on" : ""}`, style: `--c:${c}`, title: AVATAR_COLOR_NAMES[i], onclick: () => void save({ color: i }) }),
      ),
    ),
  );
}

function passwordForm(): HTMLElement {
  const old = h("input", { class: "input", type: "password", placeholder: "原密码", autocomplete: "current-password" });
  const nw = h("input", { class: "input", type: "password", placeholder: "新密码（至少 6 位）", autocomplete: "new-password" });
  const form = h("form", { class: "pw-form" }, h("h3", {}, "改密码"), h("div", { class: "row" }, old, nw, h("button", { class: "btn", type: "submit" }, "保存")));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api<{ token: string }>("POST", "/api/me/password", { old: old.value, new: nw.value });
      setToken(r.token);
      old.value = "";
      nw.value = "";
      toast("密码改好了", "good");
    } catch (e2) {
      toast((e2 as Error).message, "error");
    }
  });
  return form;
}
