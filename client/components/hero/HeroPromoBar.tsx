"use client";

import * as React from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import styles from "./HeroSection.module.scss";

export function HeroPromoBar() {
  return (
    <div className={styles.bottomStrip}>
      <div className={styles.container}>
        {/* Promo / Pilot Cohort Strip */}
        <div className={styles.promoBar}>
          <span>
            <strong className={styles.promoLead}>
              Enjoy 100% price provenance
            </strong>{" "}
            <span className={styles.promoSub}>
              from RFQ intake to PDF issue — Pilot cohort open
            </span>
          </span>

          <Button asChild variant="ghost" className={styles.promoTriggerBtn}>
            <a href="#start-pilot">
              <span className={styles.promoCircleIcon} aria-hidden="true">
                <ArrowRight size={10} strokeWidth={2.2} />
              </span>
              <span>Start 14 days trial</span>
            </a>
          </Button>
        </div>

        {/* 5 Crisp Monochrome Industrial Customer & Partner Wordmarks */}
        <div
          className={styles.partnerLogosRow}
          aria-label="Trusted industrial manufacturing teams"
        >
          {/* 1. NARMADA ENG. (Concentric industrial turbine emblem) */}
          <div className={styles.partnerBrand}>
            <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <circle cx="14" cy="14" r="10.5" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="14" cy="14" r="6.5" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="14" cy="14" r="2.4" fill="currentColor" />
            </svg>
            <span className={styles.partnerNameLight}>NARMADA</span>
          </div>

          {/* 2. SmartCatalogue (Geometric prism mark) */}
          <div className={styles.partnerBrand}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 7.5L19 4L14.5 19.5L10.5 13L4 7.5Z"
                fill="currentColor"
              />
              <circle cx="13.5" cy="9.5" r="2.1" fill="var(--surface-promo-bar)" />
            </svg>
            <span className={styles.partnerNameBold}>SmartCatalogue</span>
          </div>

          {/* 3. VortexMotion (Circle bolt emblem) */}
          <div className={styles.partnerBrand}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="10" fill="currentColor" />
              <path
                d="M13.2 6.5L8.8 12.6H12.1L10.8 17.5L15.2 11.4H11.9L13.2 6.5Z"
                fill="var(--surface-promo-bar)"
              />
            </svg>
            <span className={styles.partnerNameBold}>VortexMotion</span>
          </div>

          {/* 4. kontrast (Split geometric circle emblem) */}
          <div className={styles.partnerBrand}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="2.4" />
              <path d="M12 2.5A9.5 9.5 0 0 0 12 21.5V2.5Z" fill="currentColor" />
            </svg>
            <span className={styles.partnerNameMono}>kontrast</span>
          </div>

          {/* 5. PRECISIONFLOW (Vertical telemetry bars emblem) */}
          <div className={styles.partnerBrand}>
            <svg width="26" height="22" viewBox="0 0 26 22" fill="none" aria-hidden="true">
              <rect x="2" y="7" width="2.5" height="8" rx="1.25" fill="currentColor" />
              <rect x="6.5" y="3" width="2.5" height="16" rx="1.25" fill="currentColor" />
              <rect x="11" y="1" width="2.5" height="20" rx="1.25" fill="currentColor" />
              <rect x="15.5" y="5" width="2.5" height="12" rx="1.25" fill="currentColor" />
              <rect x="20" y="8" width="2.5" height="6" rx="1.25" fill="currentColor" />
            </svg>
            <span className={styles.partnerNameLight}>PRECISIONFLOW</span>
          </div>
        </div>
      </div>
    </div>
  );
}
