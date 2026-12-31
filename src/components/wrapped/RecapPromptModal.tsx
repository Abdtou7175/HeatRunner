import React, { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Play, X } from "lucide-react";
import type { DisciplineMode } from "../../types/telemetry";
import { WRAPPED_EASE } from "./WrappedUI";

interface RecapPromptModalProps {
  open: boolean;
  routeName: string;
  mode: DisciplineMode;
  onConfirm: () => void;
  onDismiss: () => void;
}

export const RecapPromptModal: React.FC<RecapPromptModalProps> = ({
  open,
  routeName,
  mode,
  onConfirm,
  onDismiss,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onDismiss]);

  const activityWord = mode === "cycling" ? "ride's" : "run's";

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recap-prompt-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: WRAPPED_EASE }}
          onClick={onDismiss}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4 py-6"
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.2, ease: WRAPPED_EASE }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[var(--white)] text-[var(--black-ink)] border-2 border-[var(--black-ink)] dark:border-[var(--panel-border)]"
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--black-ink)]/15">
              <div className="flex items-center gap-2">
                <span
                  className="inline-block h-2.5 w-2.5 bg-[var(--orange-safety)] shrink-0"
                  aria-hidden="true"
                />
                <span className="font-mono-tech text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--black-ink)]">
                  Run Recap
                </span>
              </div>
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Close prompt"
                className="w-7 h-7 inline-flex items-center justify-center text-[var(--grey-mid)] hover:text-[var(--black-ink)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={2.2} />
              </button>
            </div>

            <div className="px-5 pt-5 pb-6">
              {routeName && (
                <p className="font-mono-tech text-xs font-semibold text-[var(--grey-mid)] truncate">
                  {routeName}
                </p>
              )}
              <h2
                id="recap-prompt-title"
                className="mt-1.5 font-display font-extrabold text-2xl leading-tight tracking-tight text-[var(--black-ink)]"
              >
                View this {activityWord} Recap?
              </h2>
              <p className="mt-2 text-sm text-[var(--grey-mid)] leading-relaxed">
                See a quick story of your 3D route, heat impact, heart rate, and fitness.
              </p>

              <div className="mt-6 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={onDismiss}
                  className="min-h-[44px] px-4 border border-[var(--black-ink)]/25 bg-[var(--white)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/60 text-[var(--black-ink)] font-mono-tech text-xs font-bold uppercase tracking-[0.06em] cursor-pointer transition-colors"
                >
                  No
                </button>
                <button
                  type="button"
                  onClick={onConfirm}
                  autoFocus
                  className="min-h-[44px] px-4 border border-[var(--orange-safety)] bg-[var(--orange-safety)] hover:bg-[var(--orange-vivid)] text-[var(--fixed-black)] font-mono-tech text-xs font-extrabold uppercase tracking-[0.06em] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                  <span>Yes</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
