import type { AvatarInput } from "@pc/protocol";
import { cn } from "cn";

// 头像：一顶头盔加面罩，面罩形状和颜色由玩家选。全部是矢量，不存图片。
const visors: Record<AvatarInput["face"], React.ReactNode> = {
    visor: <rect x="9" y="17" width="22" height="7" rx="3.5" />,
    slit: <rect x="8" y="19" width="24" height="3" rx="1.5" />,
    twin: (
        <>
            <circle cx="15" cy="20.5" r="3.2" />
            <circle cx="25" cy="20.5" r="3.2" />
        </>
    ),
    cross: (
        <>
            <rect x="10" y="19" width="20" height="3" rx="1.5" />
            <rect x="18.5" y="13" width="3" height="15" rx="1.5" />
        </>
    ),
    dot: <circle cx="20" cy="20.5" r="4.2" />,
    bar: <rect x="11" y="15" width="18" height="11" rx="2.5" />
};

export function AvatarMark({ avatar, className }: { avatar: AvatarInput; className?: string }) {
    return (
        <svg viewBox="0 0 40 40" aria-hidden className={cn("size-9 rounded-full", className)}>
            <circle cx="20" cy="20" r="20" fill="var(--secondary)" />
            <circle cx="20" cy="21" r="13" fill="var(--card)" stroke="currentColor" strokeOpacity="0.08" />
            <g fill={avatar.color}>{visors[avatar.face]}</g>
        </svg>
    );
}
