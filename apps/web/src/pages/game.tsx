// 对局页（/game）：全屏 3D 画面。开一局新的，或者凭房间号进好友的那一局。
// 界面的骨架由 React 画一次，之后的更新都在 game/ 里直接改 DOM（每秒几十次，不走 React）。
import type { TeamId } from "@pc/protocol";
import { playErrorText } from "@pc/ui/lib/error-text";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { memo, useEffect, useEffectEvent, useState } from "react";
import "../game/game.css";
import type { Entry } from "../game/net";
import { runGame } from "../game/run";
import { membershipQuery } from "../lib/billing";

const route = getRouteApi("/game");

export function GamePage() {
    const search = route.useSearch();
    const navigate = useNavigate();
    const [entry, setEntry] = useState<Entry>(() =>
        search.room ? { kind: "join", room: search.room, team: search.team ?? 0 } : { kind: "create" }
    );
    const [attempt, setAttempt] = useState(0);
    return (
        <Match
            key={attempt}
            entry={entry}
            entered={(room, team) => void navigate({ to: "/game", search: { room, team }, replace: true })}
            again={() => {
                setEntry({ kind: "create" });
                setAttempt(n => n + 1);
                void navigate({ to: "/game", search: {}, replace: true });
            }}
        />
    );
}

type MatchProps = { entry: Entry; entered: (room: string, team: TeamId) => void; again: () => void };

function Match({ entry, entered, again }: MatchProps) {
    // 回调换了也不重新连：只有换了进局方式才重连（“再来一局”时整个组件换 key 重新挂载）
    const onEntered = useEffectEvent(entered);
    const onAgain = useEffectEvent(again);
    const queryClient = useQueryClient();
    // 没有会员的人一进局就把打字框锁上；今天次数用完要等服务端回话才知道（重进同一局不再扣）
    const typingLock = useEffectEvent(() =>
        queryClient
            .fetchQuery(membershipQuery)
            .then(m => (m.quota.limit === 0 ? playErrorText("membership_required") : null))
            .catch(() => null)
    );
    useEffect(
        () =>
            runGame({
                entry,
                entered: (room, team) => onEntered(room, team),
                again: () => onAgain(),
                typingLock: () => typingLock()
            }),
        [entry]
    );
    return <Skeleton />;
}

/** 界面的骨架：只画一次，React 不再碰它。 */
const Skeleton = memo(function Skeleton() {
    return (
        <div id="game">
            <canvas id="scene" aria-label="对局的 3D 画面：左键点地面让你的队员过去，拖动看别处，滚轮缩放" />
            <div id="labels" />
            <div id="grain" />
            <div id="hit" />

            <header id="top" className="glass">
                <div className="squad" id="squadMine" />
                <div className="score" id="scoreMine">
                    0
                </div>
                <div className="mid" id="mid">
                    <b id="clock">0:15</b>
                    <span id="phase">购买阶段</span>
                </div>
                <div className="score" id="scoreThem">
                    0
                </div>
                <div className="squad" id="squadThem" />
            </header>
            <div id="cam" className="glass" />
            <div id="feed" />

            <nav id="roomBar" className="glass" aria-label="房间">
                <Link to="/lobby" className="seg" id="leave">
                    离开
                </Link>
                <span className="sep" />
                <button
                    type="button"
                    className="seg"
                    id="roomTag"
                    title="点一下复制房间号。好友在大厅输入它就能加入这一局"
                >
                    房间 <b id="room">—</b>
                </button>
            </nav>
            <nav id="corner" className="glass" aria-label="设置">
                <button type="button" className="seg on" id="qHigh" title="独显：阴影、光晕、高分辨率">
                    高画质
                </button>
                <button type="button" className="seg" id="qLow" title="核显：关阴影和光晕，降分辨率">
                    省电
                </button>
                <span className="sep" />
                <button type="button" className="seg" id="sound" aria-pressed="false">
                    声音 关
                </button>
                <span id="gpu" className="num">
                    —
                </span>
                <span id="fps" className="num">
                    — fps
                </span>
            </nav>

            <section id="me" className="glass" aria-label="你的队员">
                <div className="row">
                    <span className="who" id="meName">
                        —
                    </span>
                    <span className="money" id="meMoney">
                        $0
                    </span>
                </div>
                <div className="row vitals">
                    <span className="hp" id="meHp">
                        100<small>生命</small>
                    </span>
                    <div className="kit" id="meKit" />
                </div>
                <div className="hpbar">
                    <i id="meBar" style={{ width: "100%" }} />
                </div>
                <div className="order">
                    <span id="meOrder">自主行动：执行队伍计划</span>
                    <button type="button" className="btn" id="release" hidden>
                        改为自主行动
                    </button>
                </div>
            </section>

            <div id="dock" className="glass">
                <div className="bar">
                    <div id="tactics" className="tactics" aria-label="战术" />
                    <form id="sayForm" className="say">
                        <input id="sayInput" maxLength={80} autoComplete="off" aria-label="指令" />
                        <span id="sayState" aria-live="polite">
                            思考中…
                        </span>
                    </form>
                </div>
                <div className="keys">
                    <span>
                        <kbd>左键</kbd>移动
                    </span>
                    <span>
                        <kbd>Shift</kbd>+<kbd>拖动</kbd>画路线
                    </span>
                    <span>
                        <kbd>右键</kbd>标点
                    </span>
                    <span>
                        <kbd>拖动</kbd>平移
                    </span>
                    <span>
                        <kbd>空格</kbd>回到队员
                    </span>
                    <span>
                        <kbd>Tab</kbd>切换楼层
                    </span>
                    <span>
                        <kbd>G</kbd>自主行动
                    </span>
                </div>
            </div>

            <section id="mini" className="glass" aria-label="小地图">
                <div className="tabs">
                    <button type="button" className="seg on" id="lv0">
                        地面层
                    </button>
                    <button type="button" className="seg" id="lv1">
                        地下层
                    </button>
                </div>
                <canvas
                    id="minimap"
                    width={432}
                    height={416}
                    aria-label="小地图：左键镜头跳过去，右键标点，Shift 加拖动画路线"
                />
            </section>

            <section id="buy" className="glass" aria-label="购买">
                <header>
                    <b>购买装备</b>
                    <span id="buyLeft">剩余 15 秒</span>
                </header>
                <div className="guns" id="guns" />
                <div className="gear" id="gear" />
                <footer>
                    本回合买的可以退：换别的枪，或再点一次护甲、拆弹器；上回合留下的不退。未选择时，购买阶段结束后按资金自动购买。
                </footer>
            </section>

            <div id="banner">
                <b id="bannerTitle" />
                <span id="bannerSub" />
            </div>
            <div id="toast" className="glass" />

            <div id="loading">
                <div>
                    <div className="spin" />
                    <b>地下研究所</b>
                    <span id="loadText">正在加载…</span>
                    <Link to="/lobby">返回大厅</Link>
                </div>
            </div>
            <div id="offline" hidden>
                <div>
                    <b>与对局服务的连接已断开</b>
                    <span id="offlineText" />
                    <Link to="/lobby">返回大厅</Link>
                </div>
            </div>
            <div id="end" hidden>
                <div>
                    <span id="endSub">比赛结束</span>
                    <div className="big" id="endScore">
                        0 : 0
                    </div>
                    <b id="endTitle">—</b>
                    <button type="button" className="btn" id="again">
                        再来一局
                    </button>
                    <Link to="/lobby">返回大厅</Link>
                </div>
            </div>
        </div>
    );
});
