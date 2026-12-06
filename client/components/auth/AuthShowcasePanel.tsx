"use client";

import * as React from "react";
import Image from "next/image";
import {
  AnimatePresence,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { ShieldCheck } from "lucide-react";
import arjunImg from "@/public/images/clients/client-arjun-mehta.jpg";
import priyaImg from "@/public/images/clients/client-priya-nair.jpg";
import rohanImg from "@/public/images/clients/client-rohan-deshmukh.jpg";
import type { AuthShowcaseMode } from "./auth-data";
import styles from "./AuthLayout.module.scss";

interface AuthShowcasePanelProps {
  ariaLabel: string;
  headline: string;
  pillText: string;
  modes: readonly AuthShowcaseMode[];
  tabListLabel: string;
  layoutNamespace: string;
}

const EXPO_EASE = [0.16, 1, 0.3, 1] as const;

export function AuthShowcasePanel({
  ariaLabel,
  headline,
  pillText,
  modes,
  tabListLabel,
  layoutNamespace,
}: AuthShowcasePanelProps) {
  const [activeIndex, setActiveIndex] = React.useState(0);
  const currentMode = modes[activeIndex] ?? modes[0];
  const gradientId = React.useId().replace(/:/g, "");
  const shouldReduceMotion = useReducedMotion();

  // Subtle GPU-composited pointer tilt & spotlight tracking (zero React re-renders)
  const pointerX = useMotionValue(0.5);
  const pointerY = useMotionValue(0.5);
  const smoothX = useSpring(pointerX, { stiffness: 190, damping: 24 });
  const smoothY = useSpring(pointerY, { stiffness: 190, damping: 24 });

  const rotateX = useTransform(smoothY, [0, 1], [3, -3]);
  const rotateY = useTransform(smoothX, [0, 1], [-3.5, 3.5]);
  const spotX = useTransform(smoothX, (val) => `${val * 100}%`);
  const spotY = useTransform(smoothY, (val) => `${val * 100}%`);
  const spotlightBackground = useMotionTemplate`radial-gradient(240px circle at ${spotX} ${spotY}, rgba(134, 87, 255, 0.14), transparent 72%)`;

  const handleCardPointerMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (shouldReduceMotion || event.pointerType !== "mouse") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointerX.set((event.clientX - rect.left) / rect.width);
    pointerY.set((event.clientY - rect.top) / rect.height);
  };

  const handleCardPointerLeave = () => {
    pointerX.set(0.5);
    pointerY.set(0.5);
  };

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      setActiveIndex((index + 1) % modes.length);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveIndex((index - 1 + modes.length) % modes.length);
    }
  };

  return (
    <aside className={styles.showcaseColumn} aria-label={ariaLabel}>
      <motion.div
        className={styles.showcasePanel}
        initial={{ opacity: 0, y: 14, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.6, ease: EXPO_EASE }}
      >
        <div className={styles.auroraOrbTop} aria-hidden="true" />
        <div className={styles.auroraOrbBottom} aria-hidden="true" />

        <motion.h2
          className={styles.showcaseHeading}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.52, delay: 0.08, ease: EXPO_EASE }}
        >
          {headline}
        </motion.h2>

        <motion.span
          className={styles.showcasePill}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.14, ease: EXPO_EASE }}
        >
          <ShieldCheck size={13} aria-hidden="true" />
          <span>{pillText}</span>
        </motion.span>

        <motion.div
          className={styles.verticalSpineLine}
          aria-hidden="true"
          initial={{ scaleY: 0, opacity: 0 }}
          animate={{ scaleY: 1, opacity: 1 }}
          transition={{ duration: 0.45, delay: 0.22, ease: EXPO_EASE }}
        />

        {/* Floating Mini Mode Switcher Chrome */}
        <motion.div
          className={styles.miniControlFrame}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.28, ease: EXPO_EASE }}
        >
          <div className={styles.miniSearchChrome} aria-hidden="true">
            <span className={styles.miniChromeBar} />
            <span className={styles.miniChromeDot} />
          </div>

          <div
            className={styles.miniModeTabs}
            role="tablist"
            aria-label={tabListLabel}
          >
            {modes.map((mode, idx) => {
              const isSelected = activeIndex === idx;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveIndex(idx)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`${styles.miniModeTabBtn} ${
                    isSelected ? styles.miniModeTabBtnActive : ""
                  }`}
                >
                  {isSelected ? (
                    <motion.span
                      layoutId={`${layoutNamespace}-tab-pill`}
                      className={styles.miniModeActivePillBg}
                      transition={{
                        type: "spring",
                        stiffness: 420,
                        damping: 32,
                      }}
                    />
                  ) : null}
                  <span>{mode.tabLabel}</span>
                </button>
              );
            })}
          </div>
        </motion.div>

        {/* Center Stacked Insight Card + Flanking Ghost Wings */}
        <div className={styles.stackedDeckStage}>
          <motion.div
            className={styles.flankingGhostLeft}
            aria-hidden="true"
            initial={{ opacity: 0, x: 26 }}
            animate={{ opacity: 0.45, x: 0 }}
            transition={{ duration: 0.62, delay: 0.36, ease: EXPO_EASE }}
          />
          <motion.div
            className={styles.flankingGhostRight}
            aria-hidden="true"
            initial={{ opacity: 0, x: -26 }}
            animate={{ opacity: 0.45, x: 0 }}
            transition={{ duration: 0.62, delay: 0.36, ease: EXPO_EASE }}
          />

          <motion.div
            className={styles.mainInsightStack}
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.56, delay: 0.34, ease: EXPO_EASE }}
          >
            <motion.div
              className={styles.centerpieceCard}
              style={
                shouldReduceMotion
                  ? undefined
                  : { rotateX, rotateY }
              }
              onPointerMove={handleCardPointerMove}
              onPointerLeave={handleCardPointerLeave}
            >
              <motion.div
                className={styles.cardSpotlightLayer}
                style={{ background: spotlightBackground }}
                aria-hidden="true"
              />

              <div className={styles.cardChromeRow}>
                <span className={styles.windowDots} aria-hidden="true">
                  <span className={styles.windowDot} />
                  <span className={styles.windowDot} />
                  <span className={styles.windowDot} />
                </span>

                <div className={styles.cardTeamHeader}>
                  <div className={styles.avatarStack} aria-hidden="true">
                    <Image
                      src={arjunImg}
                      alt=""
                      width={22}
                      height={22}
                      className={styles.miniAvatar}
                    />
                    <Image
                      src={priyaImg}
                      alt=""
                      width={22}
                      height={22}
                      className={styles.miniAvatar}
                    />
                    <Image
                      src={rohanImg}
                      alt=""
                      width={22}
                      height={22}
                      className={styles.miniAvatar}
                    />
                  </div>
                  <AnimatePresence mode="wait">
                    <motion.span
                      key={currentMode.actionTag}
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={{ duration: 0.2 }}
                      className={styles.miniActionPill}
                    >
                      {currentMode.actionTag}
                    </motion.span>
                  </AnimatePresence>
                </div>
              </div>

              <AnimatePresence mode="wait">
                <motion.div
                  key={currentMode.id}
                  className={styles.modeBodyStack}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.24, ease: EXPO_EASE }}
                >
                  <div className={styles.metricsHeaderRow}>
                    <span className={styles.metricBadgeItem}>
                      <span className={styles.dotPrimary} aria-hidden="true" />
                      <span>{currentMode.primaryMetricLabel}</span>
                      <strong>{currentMode.primaryMetricValue}</strong>
                    </span>

                    <span className={styles.metricBadgeItem}>
                      <span
                        className={styles.dotSecondary}
                        aria-hidden="true"
                      />
                      <span>{currentMode.secondaryMetricLabel}</span>
                      <strong>{currentMode.secondaryMetricValue}</strong>
                    </span>
                  </div>

                  <div className={styles.chartCanvas}>
                    <svg
                      viewBox="0 0 320 76"
                      className={styles.chartSvg}
                      aria-hidden="true"
                    >
                      <defs>
                        <linearGradient
                          id={gradientId}
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="0%"
                            stopColor="#8657ff"
                            stopOpacity="0.18"
                          />
                          <stop
                            offset="100%"
                            stopColor="#8657ff"
                            stopOpacity="0"
                          />
                        </linearGradient>
                      </defs>

                      <motion.path
                        d={currentMode.areaPath}
                        fill={`url(#${gradientId})`}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.45, delay: 0.12 }}
                      />
                      <motion.path
                        d={currentMode.secondaryPath}
                        fill="none"
                        stroke="rgba(134, 87, 255, 0.28)"
                        strokeWidth="1.5"
                        initial={{ pathLength: shouldReduceMotion ? 1 : 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 0.65, ease: EXPO_EASE }}
                      />
                      <motion.path
                        d={currentMode.primaryPath}
                        fill="none"
                        stroke="#763af8"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        initial={{ pathLength: shouldReduceMotion ? 1 : 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{
                          duration: 0.72,
                          delay: 0.05,
                          ease: EXPO_EASE,
                        }}
                      />
                      <motion.circle
                        cx="320"
                        cy={currentMode.endpointY}
                        r="3.5"
                        fill="#763af8"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                        initial={{ scale: 0, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{
                          type: "spring",
                          stiffness: 420,
                          damping: 22,
                          delay: 0.5,
                        }}
                      />
                    </svg>

                    <div className={styles.chartAxisLabels}>
                      {currentMode.axisLabels.map((lbl) => (
                        <span key={lbl}>{lbl}</span>
                      ))}
                    </div>
                  </div>
                </motion.div>
              </AnimatePresence>
            </motion.div>

            <div className={styles.stackShadowLayerOne} aria-hidden="true" />
            <div className={styles.stackShadowLayerTwo} aria-hidden="true" />
          </motion.div>
        </div>
      </motion.div>
    </aside>
  );
}
