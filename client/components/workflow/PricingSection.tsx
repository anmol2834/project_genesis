"use client";

import * as React from "react";
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Layers,
  Network,
  Star,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  PROXIPILOT_PRICING_PLANS,
  type BillingCycle,
  type WorkspaceTierPlan,
} from "./pricing-config";
import styles from "./PricingSection.module.scss";

function renderPlanIcon(planId: WorkspaceTierPlan["id"]) {
  switch (planId) {
    case "growth":
      return <Layers size={15} aria-hidden="true" />;
    case "scale":
      return <Network size={15} aria-hidden="true" />;
    default:
      return <FileText size={15} aria-hidden="true" />;
  }
}

export function PricingSection() {
  const [cycle, setCycle] = React.useState<BillingCycle>("yearly");
  const isYearly = cycle === "yearly";

  return (
    <section
      id="pricing"
      className={styles.sectionRoot}
      aria-labelledby="pricing-heading"
    >
      <div className={styles.container}>
        <header className={styles.headerCentered}>
          <h2 id="pricing-heading" className={styles.sectionTitle}>
            You pay per{" "}
            <span className={styles.highlightedWord}>workspace</span>.
          </h2>

          <p className={styles.sectionSubtitle}>
            Plans follow your company knowledge and workflow volume, so sales,
            finance, and support teams all work in proxipilot at no extra seat
            cost.
          </p>

          <div
            className={styles.billingTogglePill}
            role="group"
            aria-label="Billing interval"
          >
            <button
              type="button"
              aria-pressed={!isYearly}
              onClick={() => setCycle("monthly")}
              className={`${styles.billingBtn} ${
                !isYearly ? styles.billingBtnActive : ""
              }`}
            >
              Monthly
            </button>

            <button
              type="button"
              aria-pressed={isYearly}
              onClick={() => setCycle("yearly")}
              className={`${styles.billingBtn} ${
                isYearly ? styles.billingBtnActive : ""
              }`}
            >
              <span>Yearly</span>
              <span className={styles.discountPill}>-20%</span>
            </button>
          </div>
        </header>

        <div className={styles.pricingGrid}>
          {PROXIPILOT_PRICING_PLANS.map((plan) => {
            const displayedPrice = isYearly
              ? plan.yearlyMonthlyEquivalent
              : plan.monthlyPrice;

            return (
              <article
                key={plan.id}
                className={`${styles.tierOuterCard} ${
                  plan.isMostChosen ? styles.tierOuterCardFeatured : ""
                }`}
              >
                {plan.isMostChosen && plan.badgeLabel ? (
                  <div className={styles.mostChosenHeader}>
                    <Star size={11} fill="currentColor" aria-hidden="true" />
                    <span>{plan.badgeLabel}</span>
                  </div>
                ) : null}

                {/* Inner Elevated Card */}
                <div className={styles.tierInnerWhiteCard}>
                  <div className={styles.planHeadBlock}>
                    <div className={styles.planNameLine}>
                      <span
                        className={`${styles.planIconBox} ${
                          plan.isMostChosen ? styles.planIconBoxFeatured : ""
                        }`}
                      >
                        {renderPlanIcon(plan.id)}
                      </span>
                      <h3 className={styles.planTitle}>{plan.name}</h3>
                    </div>

                    <p className={styles.planTagline}>{plan.tagline}</p>
                  </div>

                  <div className={styles.priceBlock}>
                    <div className={styles.priceNumbersRow}>
                      <span className={styles.currencySign}>₹</span>
                      <span className={styles.priceFigure}>
                        {displayedPrice}
                      </span>
                      {isYearly ? (
                        <span
                          className={styles.strikePrice}
                          aria-label={`Regular monthly rate ${plan.monthlyStrikeThrough}`}
                        >
                          {plan.monthlyStrikeThrough}
                        </span>
                      ) : null}
                    </div>

                    <p className={styles.billingPeriodNote}>
                      {isYearly
                        ? "per month, billed yearly"
                        : "per month, billed monthly"}
                    </p>
                  </div>

                  <Button
                    asChild
                    variant={plan.ctaPrimary ? "default" : "outline"}
                    className={`${styles.planCtaBtn} ${
                      plan.ctaPrimary
                        ? styles.planCtaFeatured
                        : styles.planCtaOutline
                    }`}
                  >
                    <a href={plan.ctaHref}>
                      <span>{plan.ctaLabel}</span>
                      {plan.ctaPrimary ? (
                        <ArrowRight size={15} aria-hidden="true" />
                      ) : null}
                    </a>
                  </Button>
                </div>

                {/* Lower Hero-Gradient Feature Area */}
                <div className={styles.featuresBody}>
                  <p className={styles.listHeading}>{plan.listTitle}</p>

                  <ul className={styles.featuresList}>
                    {plan.features.map((feat) => (
                      <li key={feat.lead} className={styles.featureItem}>
                        <CheckCircle2
                          size={15}
                          className={styles.checkIcon}
                          aria-hidden="true"
                        />
                        <div className={styles.featureCopyGroup}>
                          <span className={styles.featureLine}>
                            <strong>{feat.lead}</strong> {feat.rest}
                          </span>
                          {feat.subNote ? (
                            <span className={styles.featureSubNote}>
                              {feat.subNote}
                            </span>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>

                {plan.footerCallout ? (
                  <div className={styles.featuredFooterStrip}>
                    {plan.footerCallout}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
