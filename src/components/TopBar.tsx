import React from "react";

interface TopBarProps {
  routeName: string;
  onOpenBenchmarks: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({ routeName, onOpenBenchmarks }) => {
  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <header className="bg-[var(--orange-vivid)] border-b border-[var(--black-ink)] flex flex-wrap items-end justify-between px-5 pt-3 gap-4">
      <div className="pb-2.5 flex items-center gap-3 shrink-0">
        <span className="font-mono-tech bg-[var(--black-ink)] text-[var(--orange-vivid)] px-2 py-0.5 text-xs font-bold tracking-wider whitespace-nowrap">
          WBGT 50M
        </span>
        <span className="font-display font-extrabold text-base tracking-tight uppercase whitespace-nowrap">
          ThermGrid Telemetry
        </span>
      </div>

      <nav className="flex items-end gap-1 overflow-x-auto max-w-full" aria-label="Primary sections">
        <button
          type="button"
          onClick={() => scrollTo("sec-viewport")}
          className="border border-b-0 border-[var(--black-ink)] rounded-t-[10px] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase tracking-wide bg-[var(--white)] text-[var(--black-ink)] hover:-translate-y-0.5 transition-transform whitespace-nowrap shrink-0 cursor-pointer"
        >
          01. Sim Viewport
        </button>
        <button
          type="button"
          onClick={() => scrollTo("sec-overview")}
          className="border border-b-0 border-[var(--black-ink)] rounded-t-[10px] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase tracking-wide bg-[var(--orange-safety)] text-[var(--black-ink)] hover:-translate-y-0.5 transition-transform whitespace-nowrap shrink-0 cursor-pointer"
        >
          02. Run Overview
        </button>
        <button
          type="button"
          onClick={() => scrollTo("sec-matrix")}
          className="border border-b-0 border-[var(--black-ink)] rounded-t-[10px] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase tracking-wide bg-[var(--grey-paper)] text-[var(--black-ink)] hover:-translate-y-0.5 transition-transform whitespace-nowrap shrink-0 cursor-pointer"
        >
          03. 24h Matrix
        </button>
        <button
          type="button"
          onClick={() => scrollTo("sec-dossier")}
          className="border border-b-0 border-[var(--black-ink)] rounded-t-[10px] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase tracking-wide bg-[var(--cobalt)] text-[var(--white)] hover:-translate-y-0.5 transition-transform whitespace-nowrap shrink-0 cursor-pointer"
        >
          04. Telemetry Grid
        </button>
        <button
          type="button"
          onClick={onOpenBenchmarks}
          className="border border-b-0 border-[var(--black-ink)] rounded-t-[10px] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase tracking-wide bg-[var(--cream-tab)] text-[var(--black-ink)] hover:-translate-y-0.5 transition-transform whitespace-nowrap shrink-0 cursor-pointer"
        >
          05. Benchmarks
        </button>
      </nav>

      <div className="pb-2.5 font-mono-tech text-xs font-bold text-[var(--black-ink)] truncate max-w-[260px]">
        {routeName}
      </div>
    </header>
  );
};
