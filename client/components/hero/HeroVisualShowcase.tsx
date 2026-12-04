"use client";

import * as React from "react";
import Image from "next/image";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  FileCheck2,
  Paperclip,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Zap,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  HERO_MEDIA,
  PILOT_SCENARIOS,
  type PilotScenarioId,
} from "./hero-data";
import { useScrollIdlePause } from "@/lib/use-scroll-activity";
import styles from "./HeroSection.module.scss";

type AnimationPhase = "typing" | "reasoning" | "streaming" | "completed";

const SCENARIO_ORDER: PilotScenarioId[] = [
  "rfqQuote",
  "directIssue",
  "teamOps",
];

export function HeroVisualShowcase() {
  const [scenarioId, setScenarioId] =
    React.useState<PilotScenarioId>("rfqQuote");
  const [phase, setPhase] = React.useState<AnimationPhase>("typing");
  const [typedCount, setTypedCount] = React.useState(0);
  const [reasonedSteps, setReasonedSteps] = React.useState(0);
  const [replyStep, setReplyStep] = React.useState(0);
  const [tasksDoneCount, setTasksDoneCount] = React.useState(0);
  const [isPaused, setIsPaused] = React.useState(false);
  const [userDraft, setUserDraft] = React.useState("");
  const [isInputFocused, setIsInputFocused] = React.useState(false);
  const [isInView, setIsInView] = React.useState(true);
  const isActivelyScrolling = useScrollIdlePause(160);
  const stageRef = React.useRef<HTMLDivElement>(null);

  const prefersReduced = useReducedMotion();
  const scenario = PILOT_SCENARIOS[scenarioId];
  const totalReplyUnits = 1 + scenario.replyBullets.length;

  React.useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) {
          setIsInView(entries[0].isIntersecting);
        }
      },
      { threshold: 0.02 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const jumpToScenario = React.useCallback((nextId: PilotScenarioId) => {
    setScenarioId(nextId);
    setPhase("typing");
    setTypedCount(0);
    setReasonedSteps(0);
    setReplyStep(0);
    setTasksDoneCount(0);
    setIsPaused(false);
  }, []);

  // Relaxed, readable ChatGPT-style live pacing:
  // 1) User types prompt cleanly in composer
  // 2) AI reasons across company databases step-by-step
  // 3) AI formats structured reply + builds Quote PDF
  // 4) Holds 7.5 seconds so visitors can comfortably read the response
  React.useEffect(() => {
    if (
      prefersReduced ||
      isPaused ||
      isInputFocused ||
      !isInView ||
      isActivelyScrolling
    ) {
      return;
    }

    if (phase === "typing") {
      if (typedCount < scenario.prompt.length) {
        const timer = window.setTimeout(() => {
          setTypedCount((c) => Math.min(scenario.prompt.length, c + 4));
        }, 55);
        return () => window.clearTimeout(timer);
      }
      const timer = window.setTimeout(() => {
        setPhase("reasoning");
      }, 480);
      return () => window.clearTimeout(timer);
    }

    if (phase === "reasoning") {
      if (reasonedSteps < scenario.reasoningSteps.length) {
        const timer = window.setTimeout(() => {
          setReasonedSteps((s) => s + 1);
        }, 560);
        return () => window.clearTimeout(timer);
      }
      const timer = window.setTimeout(() => {
        setPhase("streaming");
      }, 360);
      return () => window.clearTimeout(timer);
    }

    if (phase === "streaming") {
      if (replyStep < totalReplyUnits) {
        const timer = window.setTimeout(() => {
          setReplyStep((r) => r + 1);
        }, 440);
        return () => window.clearTimeout(timer);
      }
      if (tasksDoneCount < scenario.autopilotTasks.length) {
        const timer = window.setTimeout(() => {
          setTasksDoneCount((t) => t + 1);
        }, 320);
        return () => window.clearTimeout(timer);
      }
      const timer = window.setTimeout(() => {
        setPhase("completed");
      }, 280);
      return () => window.clearTimeout(timer);
    }

    // Hold completed frame for 7.5s so users have ample time to read
    const nextTimer = window.setTimeout(() => {
      const idx = SCENARIO_ORDER.indexOf(scenarioId);
      const nextId = SCENARIO_ORDER[(idx + 1) % SCENARIO_ORDER.length];
      jumpToScenario(nextId);
    }, 7500);

    return () => window.clearTimeout(nextTimer);
  }, [
    prefersReduced,
    isPaused,
    isInputFocused,
    isInView,
    isActivelyScrolling,
    phase,
    typedCount,
    reasonedSteps,
    replyStep,
    tasksDoneCount,
    scenario.prompt.length,
    scenario.reasoningSteps.length,
    totalReplyUnits,
    scenario.autopilotTasks.length,
    scenarioId,
    jumpToScenario,
  ]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = userDraft.trim().toLowerCase();
    let target: PilotScenarioId = "rfqQuote";
    if (
      q.includes("excel") ||
      q.includes("bom") ||
      q.includes("xlsx") ||
      q.includes("sheet")
    ) {
      target = "directIssue";
    } else if (
      q.includes("pending") ||
      q.includes("follow") ||
      q.includes("inbox") ||
      q.includes("overdue") ||
      q.includes("summarize") ||
      q.includes("renew")
    ) {
      target = "teamOps";
    } else if (!q) {
      const idx = SCENARIO_ORDER.indexOf(scenarioId);
      target = SCENARIO_ORDER[(idx + 1) % SCENARIO_ORDER.length];
    }

    setUserDraft("");
    setIsInputFocused(false);
    setScenarioId(target);
    setPhase("reasoning");
    setTypedCount(PILOT_SCENARIOS[target].prompt.length);
    setReasonedSteps(0);
    setReplyStep(0);
    setTasksDoneCount(0);
    setIsPaused(false);
  };

  const handleNextScenario = () => {
    const idx = SCENARIO_ORDER.indexOf(scenarioId);
    const nextId = SCENARIO_ORDER[(idx + 1) % SCENARIO_ORDER.length];
    jumpToScenario(nextId);
  };

  const effectivePhase: AnimationPhase = prefersReduced ? "completed" : phase;
  const effectiveTypedCount = prefersReduced ? scenario.prompt.length : typedCount;
  const effectiveReasonedSteps = prefersReduced
    ? scenario.reasoningSteps.length
    : reasonedSteps;
  const effectiveReplyStep = prefersReduced ? totalReplyUnits : replyStep;
  const effectiveTasksDoneCount = prefersReduced
    ? scenario.autopilotTasks.length
    : tasksDoneCount;

  const isTypingInComposer =
    effectivePhase === "typing" && !isInputFocused && !userDraft;
  const typedSlice = scenario.prompt.slice(0, effectiveTypedCount);
  const isPdfReady =
    effectivePhase === "completed" ||
    effectiveReplyStep >= totalReplyUnits;
  const visibleLinesCount =
    effectivePhase === "typing"
      ? 1
      : effectivePhase === "reasoning"
        ? Math.min(3, effectiveReasonedSteps)
        : 3;

  return (
    <div ref={stageRef} className={styles.showcaseColumn}>
      <div className={styles.pilotStage}>
        {/* Floating Enterprise Verification Pill (Shadcn Card) */}
        <motion.div
          initial={{ opacity: 0, y: -10, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, delay: 0.35 }}
        >
          <Card className={styles.floatingTrustBadge}>
            <span className={styles.trustEmblem} aria-hidden="true">
              <ShieldCheck size={13} strokeWidth={2.2} />
            </span>
            <div className={styles.trustBadgeText}>
              <div className={styles.trustBadgeTop}>
                <span className={styles.trustStars} aria-label="5 stars">
                  <Star size={10} fill="currentColor" strokeWidth={0} />
                  <Star size={10} fill="currentColor" strokeWidth={0} />
                  <Star size={10} fill="currentColor" strokeWidth={0} />
                  <Star size={10} fill="currentColor" strokeWidth={0} />
                  <Star size={10} fill="currentColor" strokeWidth={0} />
                </span>
                <span className={styles.trustScore}>5.0 / 5.0</span>
              </div>
              <span className={styles.trustSub}>
                2.5 hrs → 1.4s · Full Price Provenance
              </span>
            </div>
          </Card>
        </motion.div>

        {/* Main Clean ChatGPT-Style AI Workspace Window (Shadcn Card) */}
        <motion.div
          className={styles.copilotWindowOuter}
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.6, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
        >
          <Card className={styles.copilotWindow}>
            {/* Clean Minimalist Window Header (zero noisy ribbons or colliding labels) */}
            <div className={styles.windowChrome}>
              <div className={styles.chromeLeft}>
                <div className={styles.windowDots} aria-hidden="true">
                  <span className={styles.dotRed} />
                  <span className={styles.dotAmber} />
                  <span className={styles.dotGreen} />
                </div>
                <span className={styles.chromeModelPill}>
                  <span className={styles.livePulseDot} aria-hidden="true" />
                  <span>Company Brain Active</span>
                </span>
              </div>

              <div className={styles.chromeRight}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={handleNextScenario}
                      className={styles.loopControlBtn}
                      aria-label="Next live workflow prompt"
                    >
                      <ArrowRight size={11} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Next prompt example</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => setIsPaused((p) => !p)}
                      className={styles.loopControlBtn}
                      aria-label={
                        isPaused
                          ? "Resume live demo loop"
                          : "Pause live demo loop"
                      }
                    >
                      {isPaused ? (
                        <Play size={11} fill="currentColor" strokeWidth={0} />
                      ) : (
                        <Pause size={11} fill="currentColor" strokeWidth={0} />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {isPaused ? "Resume auto-demo" : "Pause to read"}
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>

            {/* ChatGPT Conversation Stream & Live Prompt Composer */}
            <div className={styles.chatWorkspaceBody}>
              <div className={styles.chatStream}>
                {/* User Message Bubble */}
                <div className={styles.userMessageRow}>
                  <div className={styles.userAvatarWrap}>
                    <Image
                      src={HERO_MEDIA.salesAvatar}
                      alt="Sales operations specialist"
                      width={32}
                      height={32}
                      className={styles.userAvatar}
                    />
                  </div>
                  <div className={styles.userBubble}>
                    <div className={styles.userMetaRow}>
                      <span className={styles.userLabel}>You</span>
                    </div>
                    <p className={styles.userPromptCopy}>
                      {effectivePhase === "typing" ? (
                        <span style={{ color: "var(--text-tertiary)" }}>
                          Writing prompt below...
                        </span>
                      ) : (
                        scenario.prompt
                      )}
                    </p>
                  </div>
                </div>

                {/* proxipilot Reasoning + Formatted ChatGPT Answer */}
                <div className={styles.aiMessageRow}>
                  <div className={styles.aiOrbAvatar} aria-hidden="true">
                    <Image
                      src="/android-chrome-192x192.png"
                      alt=""
                      width={18}
                      height={18}
                    />
                  </div>

                  <div className={styles.aiMessageBody}>
                    {/* Company Data Reasoning Card */}
                    <div className={styles.reasoningCard}>
                      {effectivePhase === "reasoning" ? (
                        <div className={styles.reasoningSweep} />
                      ) : null}

                      <div className={styles.reasoningTopLine}>
                        <span className={styles.reasoningHeading}>
                          <Sparkles size={10} />
                          <span>
                            {effectivePhase === "typing"
                              ? "Ready to reason across company data..."
                              : effectivePhase === "reasoning"
                                ? "Reasoning across company data..."
                                : scenario.reasoningTitle}
                          </span>
                        </span>
                      </div>

                      <div className={styles.reasoningStepsList}>
                        {scenario.reasoningSteps.map((step, idx) => {
                          const done =
                            effectivePhase === "streaming" ||
                            effectivePhase === "completed" ||
                            (effectivePhase === "reasoning" &&
                              effectiveReasonedSteps > idx);
                          const activeNow =
                            effectivePhase === "reasoning" &&
                            effectiveReasonedSteps === idx;

                          return (
                            <div
                              key={step.source}
                              className={`${styles.reasoningStep} ${
                                !done && !activeNow
                                  ? styles.reasoningStepPending
                                  : ""
                              }`}
                            >
                              <span
                                className={styles.stepStatusIcon}
                                aria-hidden="true"
                              >
                                {done ? (
                                  <Check size={9} strokeWidth={3} />
                                ) : (
                                  <span className={styles.stepStatusDot} />
                                )}
                              </span>
                              <span className={styles.stepSourceName}>
                                {step.source}:
                              </span>
                              <span className={styles.stepDetailText}>
                                {step.detail}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* ChatGPT-Style Structured Answer (Intro + Bullets + Actions) */}
                    {effectivePhase === "streaming" ||
                    effectivePhase === "completed" ? (
                      <div className={styles.aiFormattedReply}>
                        {effectiveReplyStep >= 1 ? (
                          <p className={styles.aiReplyIntro}>
                            {scenario.replyIntro}
                            {effectivePhase === "streaming" &&
                            effectiveReplyStep === 1 ? (
                              <span className={styles.typingCaret} />
                            ) : null}
                          </p>
                        ) : null}

                        <ul className={styles.aiReplyBullets}>
                          {scenario.replyBullets.map((bullet, bIdx) => {
                            const visible = effectiveReplyStep >= bIdx + 2;
                            if (!visible) return null;

                            const isStreamingBullet =
                              effectivePhase === "streaming" &&
                              effectiveReplyStep === bIdx + 2;

                            return (
                              <motion.li
                                key={bullet.label}
                                initial={{ opacity: 0, y: 4 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.24 }}
                                className={styles.aiReplyBullet}
                              >
                                <span
                                  className={styles.aiBulletDot}
                                  aria-hidden="true"
                                />
                                <span>
                                  <strong className={styles.aiBulletLabel}>
                                    {bullet.label}:
                                  </strong>{" "}
                                  {bullet.text}
                                  {isStreamingBullet ? (
                                    <span className={styles.typingCaret} />
                                  ) : null}
                                </span>
                              </motion.li>
                            );
                          })}
                        </ul>

                        {effectivePhase === "completed" ? (
                          <div className={styles.aiReplyActions}>
                            <span className={styles.aiReplyActionItem}>
                              <Copy size={10} />
                              <span>Copy</span>
                            </span>
                            <span className={styles.aiReplyActionItem}>
                              <RefreshCw size={10} />
                              <span>Regenerate</span>
                            </span>
                            <span className={styles.aiReplyActionItem}>
                              <FileCheck2 size={10} />
                              <span>Open {scenario.quoteNumber}</span>
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* Bottom ChatGPT Prompt Input — Icon-only Attachment button, zero filename clutter */}
              <form
                onSubmit={handleManualSubmit}
                className={styles.composerWrap}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleNextScenario}
                      className={styles.composerAttachIconBtn}
                      aria-label={scenario.attachmentLabel}
                    >
                      <Paperclip size={13} strokeWidth={2} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {scenario.attachmentLabel} (click to switch)
                  </TooltipContent>
                </Tooltip>

                <div className={styles.composerDisplayField}>
                  <input
                    type="text"
                    value={userDraft}
                    onFocus={() => setIsInputFocused(true)}
                    onBlur={() => setIsInputFocused(false)}
                    onChange={(e) => setUserDraft(e.target.value)}
                    placeholder={
                      isTypingInComposer ? "" : "Message proxipilot..."
                    }
                    aria-label="Prompt proxipilot"
                    className={styles.composerInput}
                  />
                  {isTypingInComposer ? (
                    <span
                      className={styles.composerTypedOverlay}
                      aria-hidden="true"
                    >
                      <span>{typedSlice}</span>
                      <span className={styles.typingCaret} />
                    </span>
                  ) : null}
                </div>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="submit"
                      size="icon"
                      className={`${styles.composerSendBtn} ${
                        isTypingInComposer || userDraft.trim()
                          ? styles.composerSendReady
                          : ""
                      }`}
                      aria-label="Send prompt to AI Pilot"
                    >
                      <ArrowUp size={15} strokeWidth={2.4} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    Send prompt
                  </TooltipContent>
                </Tooltip>
              </form>
            </div>
          </Card>
        </motion.div>

        {/* LAYERED FLOATING CARDS DECK (Absolute multi-plane on desktop, responsive grid on tablet/mobile) */}
        <div className={styles.floatingDeckRow}>
          {/* LAYERED FLOATING CARD #1 — LIVE QUOTE PDF GENERATOR (SHADCN CARD) */}
          <motion.div
            className={styles.floatingPdfCardWrap}
            initial={{ opacity: 0, x: 18, y: 12 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            transition={{ duration: 0.6, delay: 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            <Card className={styles.floatingPdfCard}>
              <div className={styles.pdfHeaderRow}>
                <span className={styles.pdfDocBadge}>
                  <Image
                    src={HERO_MEDIA.pdfBadgeIcon}
                    alt="Verified Quote PDF badge icon"
                    width={22}
                    height={22}
                    className={styles.pdfMiniThumb}
                  />
                  <span>{scenario.quoteNumber}</span>
                </span>
                <span
                  className={`${styles.pdfReadyPill} ${
                    !isPdfReady ? styles.pdfRenderingPill : ""
                  }`}
                >
                  <Sparkles size={9} />
                  <span>{isPdfReady ? scenario.quoteBadge : "Drafting..."}</span>
                </span>
              </div>

              <div className={styles.pdfBuyerRow}>
                <Image
                  src={scenario.cardThumb}
                  alt={scenario.cardThumbAlt}
                  width={34}
                  height={34}
                  className={styles.pdfSkuThumb}
                />
                <div className={styles.pdfBuyerMeta}>
                  <span className={styles.pdfBuyerTitle}>
                    {scenario.buyerName}
                  </span>
                  <span className={styles.pdfBuyerSub}>
                    {scenario.skuName} · {scenario.skuQty}
                  </span>
                </div>
              </div>

              <div className={styles.pdfLines}>
                {scenario.quoteLines.slice(0, visibleLinesCount).map((line) => (
                  <div key={line.label} className={styles.pdfLineRow}>
                    <span>{line.label}</span>
                    <span
                      className={`${styles.pdfLineVal} tabular-nums ${
                        line.tone === "discount" ? styles.pdfDiscountVal : ""
                      }`}
                    >
                      {line.value}
                    </span>
                  </div>
                ))}
              </div>

              <div className={styles.pdfTotalRow}>
                <span className={styles.pdfTotalLabel}>Total Payable</span>
                <span className={`${styles.pdfTotalValue} tabular-nums`}>
                  {effectivePhase === "typing"
                    ? "Calculating..."
                    : scenario.totalPayable}
                </span>
              </div>

              <div className={styles.pdfFooterVerify}>
                <FileCheck2 size={11} />
                <span>{scenario.pdfFootNote}</span>
              </div>
            </Card>
          </motion.div>

          {/* LAYERED FLOATING CARD #2 — MULTI-TEAM AUTOPILOT QUEUE (SHADCN CARD) */}
          <motion.div
            className={styles.floatingAutopilotWrap}
            initial={{ opacity: 0, x: 16, y: 18 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            transition={{ duration: 0.6, delay: 0.34, ease: [0.16, 1, 0.3, 1] }}
          >
            <Card className={styles.floatingAutopilotCard}>
              <div className={styles.autopilotHeader}>
                <span className={styles.autopilotTitle}>
                  <Zap size={12} />
                  <span>Team Autopilot</span>
                </span>
                <span className={styles.autopilotRoiTag}>Hours → 1.4s</span>
              </div>

              <div className={styles.autopilotTaskList}>
                {scenario.autopilotTasks.map((task, idx) => {
                  const taskDone =
                    effectivePhase === "completed" ||
                    (effectivePhase === "streaming" &&
                      effectiveTasksDoneCount > idx);

                  return (
                    <div
                      key={task.team}
                      className={styles.autopilotTaskRow}
                      style={{ opacity: taskDone ? 1 : 0.45 }}
                    >
                      <span className={styles.autopilotTaskLeft}>
                        <CheckCircle2
                          size={11}
                          className={styles.autopilotCheck}
                          aria-hidden="true"
                        />
                        <span className={styles.autopilotTeam}>{task.team}:</span>
                        <span className={styles.autopilotSummary}>
                          {task.summary}
                        </span>
                      </span>
                      <span className={styles.autopilotBadge}>
                        {taskDone ? task.status : "Sync..."}
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
