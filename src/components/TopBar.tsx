import React, { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { ThemeToggle } from "./ThemeToggle";

interface TopBarProps {
  routeName?: string;
  onOpenWrapped?: () => void;
  canOpenWrapped?: boolean;
}

type DesktopSectionId = "route" | "insights" | "acclim" | "share";

const DESKTOP_SECTIONS: Array<{
  id: DesktopSectionId;
  label: string;
  targetId: string | null;
}> = [
  { id: "route", label: "Route", targetId: null },
  { id: "acclim", label: "Fitness", targetId: "sec-heat-acclimatization" },
  { id: "insights", label: "Insights", targetId: "sec-telemetry-channels" },
  { id: "share", label: "Share", targetId: "sec-share-card" },
];

export const TopBar: React.FC<TopBarProps> = ({
  routeName,
  onOpenWrapped,
  canOpenWrapped = false,
}) => {
  const [activeSection, setActiveSection] = useState<DesktopSectionId>("route");
  const shortRoute = routeName
    ? routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim()
    : "";

  useEffect(() => {
    let rafId = 0;

    const updateActiveFromScroll = () => {
      rafId = 0;
      if (window.innerWidth < 768) return;

      const offset = 110;
      const shareEl = document.getElementById("sec-share-card");
      const acclimEl = document.getElementById("sec-heat-acclimatization");
      const insightsEl = document.getElementById("sec-telemetry-channels");

      // If near the bottom of the document, highlight Share
      if (
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 40
      ) {
        setActiveSection("share");
        return;
      }

      if (shareEl && shareEl.getBoundingClientRect().top <= offset) {
        setActiveSection("share");
      } else if (insightsEl && insightsEl.getBoundingClientRect().top <= offset) {
        setActiveSection("insights");
      } else if (acclimEl && acclimEl.getBoundingClientRect().top <= offset) {
        setActiveSection("acclim");
      } else {
        setActiveSection("route");
      }
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateActiveFromScroll);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    updateActiveFromScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const handleJump = (id: DesktopSectionId, targetId: string | null) => {
    setActiveSection(id);
    if (!targetId) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const el = document.getElementById(targetId);
    if (!el) return;
    const headerOffset = 48;
    const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - headerOffset);
    window.scrollTo({ top, behavior: "smooth" });
  };

  return (
    <header className="sticky top-0 z-30 bg-[var(--top-bar-bg)] border-b border-[var(--top-bar-border)] px-4 h-12 md:px-8 flex items-center justify-between gap-3 md:gap-6">
      <div className="flex items-center gap-x-2.5 min-w-0">
        <span
          className="hidden dark:inline-block h-2.5 w-2.5 shrink-0 bg-[var(--orange-vivid)]"
          aria-hidden="true"
        />
        <button
          type="button"
          onClick={() => handleJump("route", null)}
          className="font-display font-extrabold text-lg tracking-tight text-[var(--top-bar-ink)] leading-tight whitespace-nowrap shrink-0 cursor-pointer"
        >
          HeatRunner
        </button>
      </div>

      {/* Desktop navigation + Thermal Eclipse theme switch */}
      <div className="hidden md:flex items-center gap-2 shrink-0">
        <nav aria-label="Page sections" className="flex items-center gap-5 mr-2 shrink-0">
          {DESKTOP_SECTIONS.map(({ id, label, targetId }) => {
            const active = activeSection === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleJump(id, targetId)}
                aria-current={active ? "location" : undefined}
                className={`h-12 px-0.5 inline-flex items-center font-mono-tech text-xs whitespace-nowrap cursor-pointer border-b-2 transition-colors ${
                  active
                    ? "border-[var(--top-bar-ink)] text-[var(--top-bar-ink)] font-bold"
                    : "border-transparent text-[var(--top-bar-ink)]/70 font-semibold hover:text-[var(--top-bar-ink)]"
                }`}
              >
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        {onOpenWrapped && (
          <button
            type="button"
            onClick={onOpenWrapped}
            disabled={!canOpenWrapped}
            className="h-8 px-3.5 inline-flex items-center gap-1.5 font-mono-tech text-xs font-extrabold whitespace-nowrap cursor-pointer border bg-[var(--wrapped-btn-bg)] border-[var(--wrapped-btn-border)] text-[var(--wrapped-btn-fg)] hover:bg-[var(--wrapped-btn-hover-bg)] disabled:opacity-45 transition-colors ml-0.5"
          >
            <Play className="w-3 h-3 shrink-0 fill-current text-[var(--wrapped-btn-icon)]" />
            <span>Run Recap</span>
          </button>
        )}

        <span className="w-px h-5 bg-[var(--top-bar-pill-border)] mx-1" aria-hidden="true" />
        <ThemeToggle />
      </div>

      {/* Mobile single main Run Recap trigger + compact eclipse toggle */}
      <div className="md:hidden flex items-center gap-2 min-w-0">
        {onOpenWrapped ? (
          <button
            type="button"
            onClick={onOpenWrapped}
            disabled={!canOpenWrapped}
            className="h-8 px-2.5 inline-flex items-center gap-1 font-mono-tech text-[11px] font-extrabold whitespace-nowrap cursor-pointer border bg-[var(--wrapped-btn-bg)] border-[var(--wrapped-btn-border)] text-[var(--wrapped-btn-fg)] hover:bg-[var(--wrapped-btn-hover-bg)] disabled:opacity-45 shrink-0"
          >
            <Play className="w-2.5 h-2.5 shrink-0 fill-current text-[var(--wrapped-btn-icon)]" />
            <span>Run Recap</span>
          </button>
        ) : (
          shortRoute && (
            <span className="font-mono-tech text-xs font-bold text-[var(--top-bar-muted)] truncate max-w-[44vw] text-right">
              {shortRoute}
            </span>
          )
        )}
        <ThemeToggle />
      </div>
    </header>
  );
};
