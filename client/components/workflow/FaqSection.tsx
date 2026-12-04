"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  History,
  MessageSquare,
} from "lucide-react";
import {
  FAQ_QUESTIONS,
  type FaqQuestionId,
} from "./workspaces-faq-fixture";
import styles from "./FaqSection.module.scss";

interface FaqEvidenceVisualProps {
  questionId: FaqQuestionId;
  citationExcerptOpen: boolean;
  onToggleCitationExcerpt: () => void;
}

function FaqEvidenceVisual({
  questionId,
  citationExcerptOpen,
  onToggleCitationExcerpt,
}: FaqEvidenceVisualProps) {
  if (questionId === "conflict") {
    return (
      <div className={styles.evidenceVisualBox}>
        <div className={styles.priceCompareGrid}>
          {/* Current Approved Agreement */}
          <div className={styles.agreementCardActive}>
            <span className={styles.recordStatusApplied}>
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>Copied to sample draft</span>
            </span>
            <h4 className={styles.recordTitle}>
              Current approved agreement
            </h4>
            <p className={styles.effectiveDateLine}>
              Narmada Tier-1 Rate ·{" "}
              <u className={styles.effectiveDateUnderline}>
                Effective 01 Nov 2026
              </u>
            </p>
            <span className={styles.eligibleRateHighlight}>
              ₹1,200 / unit
            </span>
            <p className={styles.recordSubNote}>
              Active approved customer price list takes precedence at draft
              calculation.
            </p>
          </div>

          {/* Older Historical Quotation */}
          <div className={styles.historyOfferCard}>
            <span className={styles.recordStatusHistory}>
              <History size={12} aria-hidden="true" />
              <span>Previous offer · History only</span>
            </span>
            <h4 className={styles.recordTitle}>Older quotation #QT-3814</h4>
            <p className={styles.effectiveDateLine}>
              Offered 14 Aug 2026 · Expired 30 Sep 2026
            </p>
            <span className={styles.historicalRateQuiet}>₹1,140 / unit</span>
            <p className={styles.recordSubNote}>
              Retained visibly in customer history so teams can see prior
              pricing without over-writing current rules.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (questionId === "missing") {
    return (
      <div className={styles.evidenceVisualBox}>
        <div className={styles.partialRequestCard}>
          <div className={styles.partialHeader}>
            <span className={styles.partialTitle}>
              Partial request · Kiran Logistics
            </span>
            <span className={styles.partialStateBadge}>Needs site detail</span>
          </div>

          <div className={styles.partialRows}>
            <div className={styles.knownFieldRow}>
              <span className={styles.knownFieldLabel}>Client record</span>
              <span className={styles.knownFieldValue}>
                <CheckCircle2
                  size={13}
                  className={styles.knownCheckIcon}
                  aria-hidden="true"
                />
                <span>Kiran Logistics (Matched)</span>
              </span>
            </div>

            <div className={styles.knownFieldRow}>
              <span className={styles.knownFieldLabel}>Requested work</span>
              <span className={styles.knownFieldValue}>
                <CheckCircle2
                  size={13}
                  className={styles.knownCheckIcon}
                  aria-hidden="true"
                />
                <span>12 × Valve inspection · Thursday</span>
              </span>
            </div>

            <div className={styles.missingFieldPair}>
              <div className={styles.missingFieldBox}>
                <span className={styles.missingFieldLabel}>
                  <AlertTriangle
                    size={11}
                    style={{ display: "inline", marginRight: 4 }}
                    aria-hidden="true"
                  />
                  Missing field · Site
                </span>
                <span className={styles.missingFieldVal}>
                  Destination site left unspecified
                </span>
              </div>

              <div className={styles.targetedChatPrompt}>
                <span className={styles.chatPromptSender}>
                  <MessageSquare
                    size={11}
                    style={{ display: "inline", marginRight: 4 }}
                    aria-hidden="true"
                  />
                  proxipilot asks
                </span>
                <p className={styles.chatPromptQuestion}>
                  &ldquo;Which site should we use for this visit?&rdquo;
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (questionId === "source") {
    return (
      <div className={styles.evidenceVisualBox}>
        <div className={styles.citationProofCard}>
          <p className={styles.citationAnswerLine}>
            Aarna has 30 days to pay from the invoice date.
          </p>

          <button
            type="button"
            aria-expanded={citationExcerptOpen}
            aria-controls="faq-source-citation-excerpt"
            onClick={onToggleCitationExcerpt}
            className={styles.citationToggleBtn}
          >
            <FileText size={14} aria-hidden="true" />
            <span>Client agreement · page 2</span>
            <ChevronDown
              size={14}
              style={{
                transform: citationExcerptOpen ? "rotate(180deg)" : undefined,
              }}
              aria-hidden="true"
            />
          </button>

          {citationExcerptOpen ? (
            <div
              id="faq-source-citation-excerpt"
              className={styles.citationExcerptPaper}
            >
              <div className={styles.excerptMetaHead}>
                <span>Client agreement.pdf · page 2</span>
                <span>Clause 4.2</span>
              </div>
              <p className={styles.excerptContextMuted}>
                4.1 Billing schedule — Retainer milestones are invoiced on
                delivery sign-off.
              </p>
              <p className={styles.excerptSentenceActive}>
                4.2 Invoices —{" "}
                <mark className={styles.evidenceHighlight}>
                  Payment is due within 30 days of the invoice date.
                </mark>
              </p>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.evidenceVisualBox}>
      <div className={styles.meetingPreviewCard}>
        <div className={styles.agreedWindowRow}>
          <span>
            <Calendar
              size={13}
              style={{ display: "inline", marginRight: 5 }}
              aria-hidden="true"
            />
            Agreed window from brief:{" "}
            <strong className={styles.monoInline}>
              Tuesdays, 2:00–4:00 pm IST
            </strong>
          </span>
        </div>

        <div className={styles.proposedSlotBox}>
          <div className={styles.slotDetails}>
            <span className={styles.slotTimeLabel}>
              Tue · 2:30–3:00 pm IST
            </span>
            <span className={styles.slotSourceSub}>
              30-minute slot inside Aarna’s agreed review window
            </span>
          </div>

          <span className={styles.proposedBadge}>
            <Clock size={12} aria-hidden="true" />
            <span>Proposed</span>
          </span>
        </div>

        <p className={styles.noAutoInviteNote}>
          Calendar invites are never dispatched automatically; booking requires
          explicit manual confirmation outside this sample workspace.
        </p>
      </div>
    </div>
  );
}

export function FaqSection() {
  // Open "Which price is used when two records disagree?" first by default
  const [selectedId, setSelectedId] =
    React.useState<FaqQuestionId>("conflict");
  // Mobile disclosure toggle: tracks whether the selected item on mobile is expanded
  const [mobileExpandedId, setMobileExpandedId] =
    React.useState<FaqQuestionId | null>("conflict");
  const [citationExcerptOpen, setCitationExcerptOpen] = React.useState(false);

  const btnRefs = React.useRef<
    Partial<Record<FaqQuestionId, HTMLButtonElement | null>>
  >({});

  const activeFaq =
    FAQ_QUESTIONS.find((q) => q.id === selectedId) ?? FAQ_QUESTIONS[0];

  const handleSelectQuestion = (id: FaqQuestionId) => {
    setSelectedId(id);
    setMobileExpandedId((prev) => (prev === id ? null : id));
    if (id !== "source") {
      setCitationExcerptOpen(false);
    }
  };

  const handleQuestionKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      const next = FAQ_QUESTIONS[(index + 1) % FAQ_QUESTIONS.length];
      setSelectedId(next.id);
      setMobileExpandedId(next.id);
      btnRefs.current[next.id]?.focus();
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      const prev =
        FAQ_QUESTIONS[
          (index - 1 + FAQ_QUESTIONS.length) % FAQ_QUESTIONS.length
        ];
      setSelectedId(prev.id);
      setMobileExpandedId(prev.id);
      btnRefs.current[prev.id]?.focus();
    }
  };

  return (
    <section
      id="faq"
      className={styles.sectionRoot}
      aria-labelledby="faq-heading"
    >
      <div className={styles.container}>
        <header className={styles.sectionHeader}>
          <h2 id="faq-heading" className={styles.sectionTitle}>
            What happens when the details get tricky?
          </h2>
          <p className={styles.sectionSubtitle}>
            Inspect how proxipilot handles competing price records, missing
            request details, source verification, and scheduling boundaries.
          </p>
        </header>

        <div className={styles.faqEditorialGrid}>
          {/* Left: Editorial Question List (Desktop Tabs / Mobile Disclosure) */}
          <div
            className={styles.questionListColumn}
            role="tablist"
            aria-label="Practical proxipilot questions"
          >
            {FAQ_QUESTIONS.map((item, idx) => {
              const isSelected = selectedId === item.id;
              const isMobileOpen = mobileExpandedId === item.id;

              return (
                <div key={item.id} className={styles.questionRowWrap}>
                  <button
                    ref={(el) => {
                      btnRefs.current[item.id] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`faq-tab-${item.id}`}
                    aria-selected={isSelected}
                    aria-expanded={isMobileOpen}
                    aria-controls={`faq-panel-${item.id}`}
                    onClick={() => handleSelectQuestion(item.id)}
                    onKeyDown={(e) => handleQuestionKeyDown(e, idx)}
                    className={`${styles.questionRowBtn} ${
                      isSelected ? styles.questionRowBtnActive : ""
                    }`}
                  >
                    <div className={styles.questionTextCol}>
                      <span className={styles.questionTag}>{item.shortTag}</span>
                      <span className={styles.questionRowTitle}>
                        {item.question}
                      </span>
                    </div>
                    <ArrowRight
                      size={16}
                      className={styles.questionRowArrow}
                      aria-hidden="true"
                    />
                  </button>

                  {/* Mobile Only: Answer + Visual directly beneath active question */}
                  {isMobileOpen ? (
                    <div className={styles.mobileInlinePanel}>
                      <p className={styles.directAnswerText}>{item.answer}</p>
                      <FaqEvidenceVisual
                        questionId={item.id}
                        citationExcerptOpen={citationExcerptOpen}
                        onToggleCitationExcerpt={() =>
                          setCitationExcerptOpen((prev) => !prev)
                        }
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* Right (Desktop): Large Evidence Preview */}
          <div
            id={`faq-panel-${activeFaq.id}`}
            role="tabpanel"
            aria-labelledby={`faq-tab-${activeFaq.id}`}
            className={styles.desktopPreviewColumn}
          >
            <div className={styles.previewHeader}>
              <h3 className={styles.previewQuestionTitle}>
                {activeFaq.question}
              </h3>
              <p className={styles.directAnswerText}>{activeFaq.answer}</p>
            </div>

            <FaqEvidenceVisual
              questionId={activeFaq.id}
              citationExcerptOpen={citationExcerptOpen}
              onToggleCitationExcerpt={() =>
                setCitationExcerptOpen((prev) => !prev)
              }
            />
          </div>
        </div>
      </div>
    </section>
  );
}
