import React from "react";

interface TopBarProps {
  routeName?: string;
}

export const TopBar: React.FC<TopBarProps> = ({ routeName }) => {
  const shortRoute = routeName
    ? routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim()
    : "";

  return (
    <header className="bg-[var(--orange-vivid)] border-b border-[var(--black-ink)] px-4 py-2.5 md:px-5 md:py-3 flex items-center justify-between gap-3">
      <div className="flex items-baseline gap-x-3 min-w-0">
        <h1 className="font-display font-extrabold text-base md:text-xl tracking-tight text-[var(--black-ink)] leading-tight whitespace-nowrap shrink-0">
          HeatRunner
        </h1>
        <span className="hidden md:inline font-mono-tech text-[13px] font-semibold text-[var(--black-ink)]/80 whitespace-nowrap">
          Thermodynamic Analysis for Runners &amp; Cyclists
        </span>
      </div>
      {shortRoute && (
        <span className="md:hidden font-mono-tech text-[11px] font-bold text-[var(--black-ink)]/85 truncate max-w-[58%] text-right">
          {shortRoute}
        </span>
      )}
    </header>
  );
};
