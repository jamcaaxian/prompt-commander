// 页面背景：一张若隐若现的战术网格，两角是两支队伍的颜色，中间压暗。纯 CSS，不占主线程。
export function Backdrop() {
    return (
        <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-background">
            <div className="absolute -top-1/3 -right-1/4 size-[70vmax] rounded-full bg-attack/[0.07] blur-[120px]" />
            <div className="absolute -bottom-1/3 -left-1/4 size-[70vmax] rounded-full bg-defend/[0.08] blur-[120px]" />
            <div
                className="absolute inset-0 opacity-[0.35] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]"
                style={{
                    backgroundImage:
                        "linear-gradient(to right, oklch(1 0 0 / 5%) 1px, transparent 1px), linear-gradient(to bottom, oklch(1 0 0 / 5%) 1px, transparent 1px)",
                    backgroundSize: "56px 56px"
                }}
            />
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_40%,var(--background)_100%)]" />
        </div>
    );
}
