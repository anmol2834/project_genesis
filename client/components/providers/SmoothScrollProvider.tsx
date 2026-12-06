"use client";

import * as React from "react";
import { MotionConfig } from "motion/react";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { TooltipProvider } from "@/components/ui/tooltip";

export function SmoothScrollProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <QueryProvider>
      <MotionConfig reducedMotion="user">
        <TooltipProvider delayDuration={120}>{children}</TooltipProvider>
      </MotionConfig>
    </QueryProvider>
  );
}
