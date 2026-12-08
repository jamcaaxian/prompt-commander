import { cn } from "@pc/ui/lib/utils";

export function Brand({ className }: { className?: string }) {
    return (
        <span className={cn("inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-tight", className)}>
            <svg viewBox="0 0 64 64" aria-hidden className="size-7">
                <circle
                    cx="32"
                    cy="33"
                    r="25"
                    fill="var(--card)"
                    stroke="currentColor"
                    strokeOpacity="0.16"
                    strokeWidth="2"
                />
                <rect x="14" y="27" width="36" height="11" rx="5.5" fill="var(--defend)" />
            </svg>
            Prompt Commander
        </span>
    );
}
