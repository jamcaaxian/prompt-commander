import { Crown } from "lucide-react";
import { cn } from "cn";

/** 名字旁的会员标识（会员标识权益）。 */
export function MemberBadge({ className }: { className?: string }) {
    return (
        <span
            title="会员"
            className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-300/12 px-1.5 py-0.5 text-[11px] leading-none font-medium text-amber-200 ring-1 ring-amber-200/20",
                className
            )}
        >
            <Crown className="size-3" />
            会员
        </span>
    );
}
