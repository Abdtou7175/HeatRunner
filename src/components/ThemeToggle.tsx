import React, { useEffect, useRef, useState } from "react";

const THEME_STORAGE_KEY = "heatrunner-theme";

function getInitialDark(): boolean {
  if (typeof document !== "undefined") {
    if (document.documentElement.classList.contains("dark")) return true;
  }
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "dark";
  } catch {
    return false;
  }
}

/**
 * Mechanical Solar-Eclipse Aperture switch paired with a full-screen
 * View Transitions API radial clip-path sweep and luminous corona ring
 * radiating directly from the switch center.
 */
export const ThemeToggle: React.FC = () => {
  const [isDark, setIsDark] = useState<boolean>(getInitialDark);
  const [spinning, setSpinning] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const spinTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, isDark ? "dark" : "light");
    } catch {
      // ignore storage errors
    }
  }, [isDark]);

  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        window.clearTimeout(spinTimerRef.current);
      }
    };
  }, []);

  const spawnCoronaRing = (x: number, y: number, endRadius: number, toDark: boolean, duration: number) => {
    const ring = document.createElement("div");
    ring.className = `theme-eclipse-ring ${
      toDark ? "theme-eclipse-ring--to-dark" : "theme-eclipse-ring--to-light"
    }`;
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    document.body.appendChild(ring);

    const diameter = endRadius * 2;
    const anim = ring.animate(
      [
        { width: "0px", height: "0px", opacity: 0.95 },
        { width: `${diameter * 0.35}px`, height: `${diameter * 0.35}px`, opacity: 0.95, offset: 0.25 },
        { width: `${diameter}px`, height: `${diameter}px`, opacity: 0.65, offset: 0.85 },
        { width: `${diameter * 1.06}px`, height: `${diameter * 1.06}px`, opacity: 0 },
      ],
      {
        duration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      }
    );

    anim.onfinish = () => ring.remove();
    window.setTimeout(() => ring.remove(), duration + 200);
  };

  const handleToggle = async () => {
    const nextDark = !isDark;

    setSpinning(true);
    if (spinTimerRef.current !== null) {
      window.clearTimeout(spinTimerRef.current);
    }
    spinTimerRef.current = window.setTimeout(() => setSpinning(false), 680);

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const btn = buttonRef.current;
    const rect = btn?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width * 0.5 : window.innerWidth - 40;
    const y = rect ? rect.top + rect.height * 0.5 : 24;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    const docWithTransition = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> };
    };

    if (reducedMotion || typeof docWithTransition.startViewTransition !== "function") {
      document.documentElement.classList.toggle("dark", nextDark);
      setIsDark(nextDark);
      return;
    }

    const duration = 680;
    const transition = docWithTransition.startViewTransition(() => {
      document.documentElement.classList.toggle("dark", nextDark);
      setIsDark(nextDark);
    });

    try {
      await transition.ready;
      spawnCoronaRing(x, y, endRadius, nextDark, duration);

      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        }
      );
    } catch {
      // If interrupted by rapid double-click, theme state is already applied cleanly
    }
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={handleToggle}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      aria-pressed={isDark}
      title={isDark ? "Light mode" : "Dark mode"}
      className={`group relative h-8 px-2.5 inline-flex items-center gap-1.5 font-mono-tech text-[11px] font-bold whitespace-nowrap cursor-pointer border overflow-hidden transition-colors ${
        isDark
          ? "border-white/15 bg-[#262a33] text-[#e4e1d9] hover:bg-[#313641] hover:border-[#e86231]/60"
          : "border-[#040301]/30 bg-[#f5f5f3]/45 text-[#040301] hover:bg-[#f5f5f3]/80 hover:border-[#040301]/65"
      }`}
    >
      {/* Subtle rotating eclipse shutter SVG */}
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        className="shrink-0 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{
          transform: spinning
            ? `rotate(${isDark ? 180 : 0}deg) scale(1.16)`
            : `rotate(${isDark ? 180 : 0}deg) scale(1)`,
        }}
        aria-hidden="true"
      >
        <defs>
          <mask id="hr-eclipse-mask">
            <rect x="0" y="0" width="24" height="24" fill="white" />
            {/* Sliding shadow disc eclipses the sun core into a crescent moon */}
            <circle
              cx={isDark ? 16 : 26}
              cy={isDark ? 8 : -2}
              r="6.2"
              fill="black"
              style={{
                transition: "cx 460ms cubic-bezier(0.22, 1, 0.36, 1), cy 460ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          </mask>
        </defs>

        {/* Sun rays retract cleanly inward during eclipse */}
        <g
          stroke={isDark ? "#ff7a45" : "#040301"}
          strokeWidth="2"
          strokeLinecap="round"
          style={{
            opacity: isDark ? 0 : 1,
            transformOrigin: "12px 12px",
            transform: isDark ? "scale(0.35) rotate(-45deg)" : "scale(1) rotate(0deg)",
            transition: "opacity 280ms ease, transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <line x1="12" y1="2.2" x2="12" y2="4.4" />
          <line x1="12" y1="19.6" x2="12" y2="21.8" />
          <line x1="2.2" y1="12" x2="4.4" y2="12" />
          <line x1="19.6" y1="12" x2="21.8" y2="12" />
          <line x1="5.1" y1="5.1" x2="6.6" y2="6.6" />
          <line x1="17.4" y1="17.4" x2="18.9" y2="18.9" />
          <line x1="5.1" y1="18.9" x2="6.6" y2="17.4" />
          <line x1="17.4" y1="6.6" x2="18.9" y2="5.1" />
        </g>

        {/* Core sun/moon body shaped by the sliding eclipse mask */}
        <circle
          cx="12"
          cy="12"
          r={isDark ? 7 : 5}
          fill={isDark ? "#efeee8" : "#040301"}
          mask="url(#hr-eclipse-mask)"
          style={{
            transition: "r 420ms cubic-bezier(0.22, 1, 0.36, 1), fill 300ms ease",
          }}
        />

        {/* Two subtle micro-stars appear when eclipsed */}
        <g
          fill="#ff6a33"
          style={{
            opacity: isDark ? 1 : 0,
            transformOrigin: "12px 12px",
            transform: isDark ? "scale(1)" : "scale(0.2)",
            transition: "opacity 320ms ease 120ms, transform 380ms cubic-bezier(0.22, 1, 0.36, 1) 100ms",
          }}
        >
          <circle cx="18.5" cy="5.5" r="1.2" />
          <circle cx="15.2" cy="9.2" r="0.85" />
        </g>
      </svg>

      <span className="hidden sm:inline leading-none">{isDark ? "Light" : "Dark"}</span>
    </button>
  );
};
