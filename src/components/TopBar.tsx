import React, { useEffect, useState } from "react";
import { Activity, Flame, Map as MapIcon, Share2 } from "lucide-react";

interface TopBarProps {
  routeName?: string;
}

type DesktopSectionId = "route" | "insights" | "acclim" | "share";

const DESKTOP_SECTIONS: Array<{
  id: DesktopSectionId;
  label: string;
  targetId: string | null;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [
  { id: "route", label: "Route", targetId: null, Icon: MapIcon },
  { id: "acclim", label: "Acclim", targetId: "sec-heat-acclimatization", Icon: Flame },
  { id: "insights", label: "Insights", targetId: "sec-telemetry-channels", Icon: Activity },
  { id: "share", label: "Share", targetId: "sec-share-card", Icon: Share2 },
];

export const TopBar: React.FC<TopBarProps> = ({ routeName }) => {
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
    <header className="md:sticky md:top-0 md:z-30 bg-[var(--orange-vivid)] border-b border-[var(--black-ink)] px-4 py-2.5 md:px-5 md:py-2 flex items-center justify-between gap-3">
      <div className="flex items-baseline gap-x-3 min-w-0">
        <button
          type="button"
          onClick={() => handleJump("route", null)}
          className="font-display font-extrabold text-base md:text-xl tracking-tight text-[var(--black-ink)] leading-tight whitespace-nowrap shrink-0 cursor-pointer"
        >
          HeatRunner
        </button>
        <span className="hidden lg:inline font-mono-tech text-[13px] font-semibold text-[var(--black-ink)]/80 whitespace-nowrap truncate">
          Thermodynamic Analysis for Runners &amp; Cyclists
        </span>
      </div>

      {/* Desktop quick-jump section navigation (mirrors mobile 4-tab layout) */}
      <nav
        aria-label="Page sections"
        className="hidden md:inline-flex items-stretch border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] divide-x divide-[var(--black-ink)] shadow-[2px_2px_0_var(--black-ink)] shrink-0"
      >
        {DESKTOP_SECTIONS.map(({ id, label, targetId, Icon }) => {
          const active = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleJump(id, targetId)}
              aria-current={active ? "location" : undefined}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono-tech text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                active
                  ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                  : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={active ? 2.4 : 2} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {shortRoute && (
        <span className="md:hidden font-mono-tech text-[11px] font-bold text-[var(--black-ink)]/85 truncate max-w-[58%] text-right">
          {shortRoute}
        </span>
      )}
    </header>
  );
};
