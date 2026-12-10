import React from "react";

export const TopBar: React.FC = () => {
  return (
    <header className="bg-[var(--orange-vivid)] border-b border-[var(--black-ink)] px-5 py-3 flex items-center justify-between gap-4">
      <h1 className="font-display font-extrabold text-base sm:text-lg tracking-tight uppercase text-[var(--black-ink)] leading-tight">
        Thermodynamic Analysis for Runners &amp; Cyclists
      </h1>
    </header>
  );
};
