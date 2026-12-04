"use client";

import * as React from "react";

/**
 * Lightweight passive scroll detector used to pause non-essential JS typing/streaming
 * timer commits during active wheel/touch scrolling so compositor frames stay smooth.
 */
export function useScrollIdlePause(idleDelayMs = 150): boolean {
  const [isScrolling, setIsScrolling] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined") return undefined;

    let timerId = 0;

    const handleScroll = () => {
      setIsScrolling((prev) => (prev ? prev : true));
      if (timerId) {
        window.clearTimeout(timerId);
      }
      timerId = window.setTimeout(() => {
        setIsScrolling(false);
      }, idleDelayMs);
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      if (timerId) {
        window.clearTimeout(timerId);
      }
    };
  }, [idleDelayMs]);

  return isScrolling;
}
