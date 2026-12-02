import type { ReactNode } from "react";

type TopNavProps = {
  title: string;
  rightSlot?: ReactNode;
};

export function TopNav({ title, rightSlot }: TopNavProps) {
  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center justify-end bg-[#0a1116] px-6 text-sm text-slate-300 shadow-md">
      {/* <div className="text-slate-400">{title}</div> */}
      <div className="flex items-center gap-6">
        <div>{rightSlot}</div>
      </div>
    </header>
  );
}
