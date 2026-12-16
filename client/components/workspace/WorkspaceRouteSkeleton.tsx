import styles from "./WorkspaceDashboard.module.scss";

export function WorkspaceRouteSkeleton({
  label = "Loading workspace…",
}: {
  label?: string;
}) {
  return (
    <main
      className={styles.centerStage}
      aria-label={label}
      aria-busy="true"
    >
      <div
        className={styles.topFloatingHeader}
        aria-hidden="true"
      >
        <div className={styles.headerLeftGroup}>
          <div className="h-5 w-32 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
        </div>
        <div className={styles.headerRightGroup}>
          <div className="h-7 w-28 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
        </div>
      </div>

      <div className={styles.centerChatFrame}>
        <div className={styles.chatHeroGlowLeft} aria-hidden="true" />
        <div className={styles.chatHeroGlowRight} aria-hidden="true" />
        <div className="relative z-[2] mx-auto flex h-full w-full max-w-[740px] flex-col justify-center gap-6 px-5 py-8">
          <div className="inline-flex w-fit items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-1.5 shadow-[var(--shadow-xs)]">
            <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              {label}
            </span>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/90 p-5 shadow-[var(--shadow-xs)]">
            <div className="flex items-center gap-2.5">
              <div className="h-6 w-6 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
              <div className="h-3 w-28 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
            </div>
            <div className="flex flex-col gap-2.5 pt-1">
              <div className="h-3.5 w-[90%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
              <div className="h-3.5 w-[76%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
              <div className="h-3.5 w-[58%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="h-20 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/70" />
            <div className="h-20 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/70" />
          </div>
        </div>
      </div>
    </main>
  );
}
