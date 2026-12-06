"use client";

import * as React from "react";
import { cn } from "cn";

interface ShimmerTextProps {
  children: React.ReactNode;
  className?: string;
}

export function ShimmerText({ children, className }: ShimmerTextProps) {
  return (
    <span
      data-slot="ai-shimmer"
      className={cn(
        "ai-shimmer-text inline-block text-xs font-semibold tracking-[-0.01em]",
        className
      )}
    >
      {children}
    </span>
  );
}
