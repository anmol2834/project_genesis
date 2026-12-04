"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  FileText,
  Info,
  ListChecks,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AARNA_ONBOARDING_ITEMS,
  AARNA_REVIEW_SLOTS,
  ASSIGNED_WORK_ITEMS,
  NARMADA_QUOTATION_STATES,
  WORKSPACE_TASKS,
  type WorkspaceTaskId,
} from "./workspace-fixture";
import styles from "./UseCasesSection.module.scss";

interface UseCasesSectionProps {
  onExploreDraft: () => void;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;

export function UseCasesSection({ onExploreDraft }: UseCasesSectionProps) {
  const [activeTask, setActiveTask] = React.useState<WorkspaceTaskId>("answer");
  const [selectedStepId, setSelectedStepId] = React.useState<
    "workshop" | "portal"
  >("workshop");
  const [selectedSlotId, setSelectedSlotId] =
    React.useState<string>("slot-1430");
  const [selectedWorkId, setSelectedWorkId] = React.useState<
    "branch" | "approval"
  >("branch");

  const taskBtnRefs = React.useRef<
    Record<WorkspaceTaskId, HTMLButtonElement | null>
  >({
    answer: null,
    quotation: null,
    review: null,
    work: null,
  });

  const currentTask =
    WORKSPACE_TASKS.find((t) => t.id === activeTask) ?? WORKSPACE_TASKS[0];

  const activeOnboardingClause =
    AARNA_ONBOARDING_ITEMS.find((s) => s.id === selectedStepId) ??
    AARNA_ONBOARDING_ITEMS[0];

  const activeSlot =
    AARNA_REVIEW_SLOTS.find((s) => s.id === selectedSlotId) ??
    AARNA_REVIEW_SLOTS[1];

  const activeWorkItem =
    ASSIGNED_WORK_ITEMS.find((w) => w.id === selectedWorkId) ??
    ASSIGNED_WORK_ITEMS[0];

  const draftTotals = NARMADA_QUOTATION_STATES.initial;

  const handleTaskKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number
  ) => {
    const order = WORKSPACE_TASKS.map((t) => t.id);
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      const target = order[(idx + 1) % order.length];
      setActiveTask(target);
      taskBtnRefs.current[target]?.focus();
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      const target = order[(idx - 1 + order.length) % order.length];
      setActiveTask(target);
      taskBtnRefs.current[target]?.focus();
    }
  };

  const handleExploreClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    onExploreDraft();
    const target = document.getElementById("features");
    if (target) {
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
      window.history.replaceState(null, "", "#features");
    }
  };

  return (
    <section
      id="use-cases"
      className={styles.sectionRoot}
      aria-labelledby="use-cases-heading"
    >
      <div className={styles.container}>
        <header className={styles.sectionHeader}>
          <h2 id="use-cases-heading" className={styles.sectionTitle}>
            What would you ask your workspace?
          </h2>
          <p className={styles.sectionSubtitle}>
            One workspace, isolated per client — pick a task to inspect how
            answers, drafts, schedules and queues adapt.
          </p>
        </header>

        <div className={styles.stageGrid}>
          {/* Left Rail: Four Task Selectors */}
          <div
            className={styles.taskRail}
            role="tablist"
            aria-label="Workspace task examples"
          >
            {WORKSPACE_TASKS.map((task, idx) => {
              const isSelected = activeTask === task.id;
              return (
                <button
                  key={task.id}
                  ref={(el) => {
                    taskBtnRefs.current[task.id] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => setActiveTask(task.id)}
                  onKeyDown={(e) => handleTaskKeyDown(e, idx)}
                  className={`${styles.taskTabBtn} ${
                    isSelected ? styles.taskTabBtnActive : ""
                  }`}
                >
                  <span className={styles.taskTabMeta}>
                    <span className={styles.taskOrgLabel}>
                      {task.organization}
                    </span>
                    <span className={styles.taskLabel}>{task.label}</span>
                  </span>
                  <ArrowRight
                    size={15}
                    className={styles.taskArrow}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          {/* Right Stage (Largest Element): Shared Output Stage */}
          <div
            className={styles.outputStage}
            role="tabpanel"
            aria-label={`${currentTask.label} output`}
          >
            {/* Question & Isolated Source Strip */}
            <div className={styles.questionBanner}>
              <div className={styles.questionTextGroup}>
                <span className={styles.questionOrgTag}>
                  {currentTask.organization}
                </span>
                <p className={styles.questionHeading}>
                  &ldquo;{currentTask.question}&rdquo;
                </p>
              </div>
              <span className={styles.isolatedSourceChip}>
                <FileText size={12} aria-hidden="true" />
                <span>{currentTask.sourceFile}</span>
              </span>
            </div>

            {/* SHAPE 1: CHECKLIST + SUPPORTING SCOPE CLAUSE */}
            {activeTask === "answer" ? (
              <div className={styles.answerLayout}>
                <div className={styles.checklistCol}>
                  <span className={styles.artifactEyebrow}>
                    <ListChecks size={13} aria-hidden="true" />
                    <span>Extracted onboarding checklist</span>
                  </span>

                  <div className={styles.checklistGroup}>
                    {AARNA_ONBOARDING_ITEMS.map((step) => {
                      const active = selectedStepId === step.id;
                      return (
                        <button
                          key={step.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedStepId(step.id)}
                          className={`${styles.checklistBtn} ${
                            active ? styles.checklistBtnActive : ""
                          }`}
                        >
                          <span
                            className={styles.checkSquare}
                            aria-hidden="true"
                          >
                            <Check size={12} strokeWidth={2.8} />
                          </span>
                          <span className={styles.checklistTextWrap}>
                            <span className={styles.checklistLabel}>
                              {step.label}
                            </span>
                            <span className={styles.checklistTiming}>
                              {step.timing} · {step.clauseNumber}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className={styles.clauseSupportCard}>
                  <div className={styles.clauseHeaderRow}>
                    <span className={styles.clauseDocName}>
                      Aarna_Scope_of_Work.pdf
                    </span>
                    <span className={styles.clauseRefTag}>
                      {activeOnboardingClause.clauseNumber}
                    </span>
                  </div>
                  <p className={styles.clauseBody}>
                    {activeOnboardingClause.clauseBefore}
                    <mark className={styles.evidenceMark}>
                      {activeOnboardingClause.clauseHighlight}
                    </mark>
                    {activeOnboardingClause.clauseAfter}
                  </p>
                </div>
              </div>
            ) : null}

            {/* SHAPE 2: BRANDED QUOTATION DRAFT */}
            {activeTask === "quotation" ? (
              <div className={styles.quoteDraftOutput}>
                <div className={styles.quoteDraftSheet}>
                  <div className={styles.quoteSheetTop}>
                    <div>
                      <span className={styles.draftWatermark}>
                        DRAFT · WORKING PREVIEW
                      </span>
                      <h3 className={styles.quoteBuyerTitle}>
                        Narmada Engineering
                      </h3>
                      <p className={styles.quoteBuyerSub}>
                        Pune Plant · Agreed contract pricing applied
                      </p>
                    </div>
                    <div className={styles.quoteRateSourceTag}>
                      <FileText size={12} aria-hidden="true" />
                      <span>Narmada_Rate_Agreement.xlsx</span>
                    </div>
                  </div>

                  <div className={styles.quoteSummaryGrid}>
                    <div className={styles.quoteMetricCell}>
                      <span className={styles.metricLabel}>Quantity</span>
                      <span className={styles.metricVal}>
                        {draftTotals.units} units
                      </span>
                    </div>
                    <div className={styles.quoteMetricCell}>
                      <span className={styles.metricLabel}>Agreed rate</span>
                      <span className={styles.metricVal}>
                        {draftTotals.unitRate} / unit
                      </span>
                    </div>
                    <div className={styles.quoteMetricCell}>
                      <span className={styles.metricLabel}>
                        Discount + 18% tax
                      </span>
                      <span className={styles.metricVal}>
                        {draftTotals.discountAmount} · +{draftTotals.taxAmount}
                      </span>
                    </div>
                    <div className={styles.quoteMetricCellTotal}>
                      <span className={styles.metricLabel}>Draft payable</span>
                      <span className={styles.metricTotalVal}>
                        {draftTotals.payableTotal}
                      </span>
                    </div>
                  </div>

                  <div className={styles.quoteSheetFooter}>
                    <span className={styles.quoteFooterNote}>
                      Source verified from Narmada’s contract record · Eligible
                      for direct issue
                    </span>
                    <Button asChild className={styles.exploreDraftBtn}>
                      <a href="#features" onClick={handleExploreClick}>
                        <span>Explore this draft</span>
                        <ArrowRight size={14} aria-hidden="true" />
                      </a>
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* SHAPE 3: WEEKLY CALENDAR (DESKTOP) / DAY AGENDA (MOBILE) */}
            {activeTask === "review" ? (
              <div className={styles.calendarOutput}>
                <div className={styles.calendarConstraintBar}>
                  <span className={styles.constraintSource}>
                    <Calendar size={13} aria-hidden="true" />
                    <span>
                      From{" "}
                      <span className={styles.monoInline}>
                        Aarna_Project_Brief.pdf
                      </span>
                      : “Tuesday, 2:00–4:00 pm IST”
                    </span>
                  </span>

                  <span className={styles.conceptPreviewChip}>
                    <Info size={12} aria-hidden="true" />
                    <span>Concept preview</span>
                  </span>
                </div>

                {/* Desktop 5-Day Weekly Grid */}
                <div className={styles.weeklyCalendarGrid}>
                  {WEEKDAYS.map((day) => {
                    const isTuesday = day === "Tue";
                    return (
                      <div
                        key={day}
                        className={`${styles.weekdayCol} ${
                          isTuesday ? styles.weekdayColTuesday : ""
                        }`}
                      >
                        <div className={styles.weekdayHeader}>
                          <span>{day}</span>
                          {isTuesday ? (
                            <span className={styles.windowBadge}>
                              2–4 pm IST
                            </span>
                          ) : null}
                        </div>

                        {isTuesday ? (
                          <div className={styles.slotsStack}>
                            {AARNA_REVIEW_SLOTS.map((slot) => {
                              const picked = selectedSlotId === slot.id;
                              return (
                                <button
                                  key={slot.id}
                                  type="button"
                                  aria-pressed={picked}
                                  onClick={() => setSelectedSlotId(slot.id)}
                                  className={`${styles.slotBtn} ${
                                    picked ? styles.slotBtnActive : ""
                                  }`}
                                >
                                  <span className={styles.slotTime}>
                                    {slot.timeRange.replace(" IST", "")}
                                  </span>
                                  {picked ? (
                                    <span className={styles.proposedPill}>
                                      Proposed
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className={styles.outsideWindowBox}>
                            <span>Outside brief window</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Mobile Day Agenda View */}
                <div
                  className={styles.mobileDayAgenda}
                  role="region"
                  aria-label="Tuesday agenda slots"
                >
                  <div className={styles.agendaHeader}>
                    <span>Tuesday · 2:00–4:00 pm IST window</span>
                  </div>
                  <div className={styles.agendaList}>
                    {AARNA_REVIEW_SLOTS.map((slot) => {
                      const picked = selectedSlotId === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          aria-pressed={picked}
                          onClick={() => setSelectedSlotId(slot.id)}
                          className={`${styles.agendaSlotBtn} ${
                            picked ? styles.slotBtnActive : ""
                          }`}
                        >
                          <span className={styles.agendaSlotLeft}>
                            <Clock size={13} aria-hidden="true" />
                            <span>{slot.timeRange}</span>
                          </span>
                          <span className={styles.agendaSlotRight}>
                            {picked ? (
                              <span className={styles.proposedPill}>
                                Proposed
                              </span>
                            ) : (
                              <span className={styles.slotNote}>
                                {slot.note}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className={styles.proposalSummaryBar}>
                  <span>
                    <span className={styles.proposedPill}>Proposed</span>{" "}
                    <strong>
                      {activeSlot.day}, {activeSlot.timeRange}
                    </strong>{" "}
                    with Aarna
                  </span>
                  <span className={styles.conceptHintText}>
                    Calendar sync planned post-MVP (concept preview)
                  </span>
                </div>
              </div>
            ) : null}

            {/* SHAPE 4: ASSIGNED WORK QUEUE + FIELD/REVISION INSPECTOR */}
            {activeTask === "work" ? (
              <div className={styles.workQueueLayout}>
                <div className={styles.workRowsCol}>
                  {ASSIGNED_WORK_ITEMS.map((item) => {
                    const isSelected = selectedWorkId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedWorkId(item.id)}
                        className={`${styles.workRowBtn} ${
                          isSelected ? styles.workRowBtnActive : ""
                        }`}
                      >
                        <span className={styles.workRowAccount}>
                          {item.account}
                        </span>
                        <span className={styles.amberReasonPill}>
                          <AlertTriangle size={12} aria-hidden="true" />
                          <span>{item.reason}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className={styles.workInspectorCard}>
                  <div className={styles.inspectorHeader}>
                    <span className={styles.inspectorEyebrow}>
                      Needs attention
                    </span>
                    <span className={styles.inspectorCode}>
                      {activeWorkItem.metaTag}
                    </span>
                  </div>
                  <h3 className={styles.inspectorTitle}>
                    {activeWorkItem.detailTitle}
                  </h3>
                  <p className={styles.inspectorCopy}>
                    {activeWorkItem.detailBody}
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
