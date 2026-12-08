import { Button } from "@pc/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Backdrop } from "../components/backdrop";
import { Brand } from "../components/brand";
import { siteQuery } from "../lib/session";

const points = [
    { title: "下达战术", body: "冲 A、中路控制、绕 B、架点，一键切换；也可以直接打字告诉它怎么打。" },
    { title: "画路线、标敌人", body: "在地图上画一条路线、点一下可疑的位置，队员会按你画的走。" },
    { title: "5v5 爆破", body: "每回合一条命，先赢 7 回合。空位由机器人补齐，随时开一局。" }
];

export function Landing() {
    const site = useQuery(siteQuery);
    return (
        <div className="relative flex min-h-svh flex-col">
            <Backdrop />
            <header className="flex items-center justify-between px-6 py-5 md:px-10">
                <Brand />
                <Button variant="ghost" render={<Link to="/login" />} nativeButton={false}>
                    登录
                </Button>
            </header>

            <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 py-16 md:px-10">
                <p className="mb-6 inline-flex items-center gap-2 text-xs font-medium tracking-[0.2em] text-muted-foreground uppercase animate-in duration-500 fade-in-0">
                    <span className="size-1.5 rounded-full bg-attack" />
                    战术指挥 · AI 队员
                    <span className="size-1.5 rounded-full bg-defend" />
                </p>
                <h1 className="max-w-3xl text-5xl leading-[1.05] font-semibold tracking-[-0.03em] animate-in duration-700 fade-in-0 slide-in-from-bottom-3 md:text-7xl">
                    动动嘴，
                    <br />
                    <span className="text-muted-foreground">指挥 AI 打赢这一局。</span>
                </h1>
                <p className="mt-7 max-w-xl text-base leading-relaxed text-muted-foreground animate-in duration-700 fade-in-0 md:text-lg">
                    你不亲自开枪。下达战术、画出路线、标出敌人，你的 AI 队员会自己找掩体、架枪、下包。
                </p>
                <div className="mt-10 flex flex-wrap gap-3 animate-in duration-700 fade-in-0">
                    <Button size="lg" render={<Link to="/register" />} nativeButton={false} className="px-6">
                        开始游戏
                    </Button>
                    <Button
                        size="lg"
                        variant="outline"
                        render={<Link to="/login" />}
                        nativeButton={false}
                        className="px-6"
                    >
                        我有账号
                    </Button>
                </div>

                <ul className="mt-20 grid gap-8 border-t border-border pt-10 md:grid-cols-3">
                    {points.map((p, i) => (
                        <li
                            key={p.title}
                            className="animate-in duration-700 fade-in-0 fill-mode-both"
                            style={{ animationDelay: `${200 + i * 120}ms` }}
                        >
                            <p className="text-xs text-muted-foreground tabular">0{i + 1}</p>
                            <h2 className="mt-2 font-medium">{p.title}</h2>
                            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{p.body}</p>
                        </li>
                    ))}
                </ul>
            </main>

            {site.data?.icp && (
                <footer className="px-6 py-6 text-center text-xs text-muted-foreground md:px-10">
                    <a
                        href="https://beian.miit.gov.cn/"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-foreground"
                    >
                        {site.data.icp}
                    </a>
                </footer>
            )}
        </div>
    );
}
