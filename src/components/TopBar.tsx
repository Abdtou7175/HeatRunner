import React from "react";

export const TopBar: React.FC = () => {
  return (
    <header className="bg-[var(--orange-vivid)] border-b border-[var(--black-ink)] px-5 py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h1 className="font-display font-extrabold text-lg sm:text-xl tracking-tight text-[var(--black-ink)] leading-tight">
          HeatRunner
        </h1>
        <span className="font-mono-tech text-xs sm:text-[13px] font-semibold text-[var(--black-ink)]/80">
          Thermodynamic Analysis for Runners &amp; Cyclists
        </span>
      </div>
    </header>
  );
};
