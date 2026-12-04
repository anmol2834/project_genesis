"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowRight,
  CheckCircle2,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import styles from "./FinalCtaSection.module.scss";

export function FinalCtaSection() {
  return (
    <section
      id="start-pilot"
      className={styles.sectionRoot}
      aria-labelledby="final-cta-heading"
    >
      <span id="contact-sales" aria-hidden="true" />

      <div className={styles.container}>
        <div className={styles.ctaBannerCard}>
          <div className={styles.ctaGrid}>
            <div className={styles.copyCol}>
              <span className={styles.eyebrowPill}>
                <Image
                  src="/android-chrome-192x192.png"
                  alt=""
                  width={15}
                  height={15}
                />
                <span>proxipilot workspace</span>
              </span>

              <h2 id="final-cta-heading" className={styles.headline}>
                Turn scattered company files into{" "}
                <span className={styles.headlineGradient}>
                  instant quotes &amp; answers.
                </span>
              </h2>

              <p className={styles.subtitle}>
                Upload your agreements, rate cards, and policies once — give
                your entire sales, finance, and support team one grounded AI
                pilot.
              </p>

              <div className={styles.ctaActionsRow}>
                <Button asChild className={styles.primaryCtaBtn}>
                  <Link href="/signup" prefetch={false}>
                    <span className={styles.ctaArrowCircle} aria-hidden="true">
                      <ArrowRight size={13} strokeWidth={2.3} />
                    </span>
                    <span>Start free workspace</span>
                  </Link>
                </Button>

                <Button
                  asChild
                  variant="outline"
                  className={styles.secondaryCtaBtn}
                >
                  <Link href="/contact" prefetch={false}>
                    Contact sales
                  </Link>
                </Button>
              </div>

              <ul className={styles.trustChipsRow}>
                <li className={styles.trustChip}>
                  <CheckCircle2
                    size={14}
                    className={styles.trustCheckIcon}
                    aria-hidden="true"
                  />
                  <span>Strict workspace isolation</span>
                </li>
                <li className={styles.trustChip}>
                  <CheckCircle2
                    size={14}
                    className={styles.trustCheckIcon}
                    aria-hidden="true"
                  />
                  <span>Page-level source proof</span>
                </li>
                <li className={styles.trustChip}>
                  <CheckCircle2
                    size={14}
                    className={styles.trustCheckIcon}
                    aria-hidden="true"
                  />
                  <span>Human approval controls</span>
                </li>
              </ul>
            </div>

            {/* Atmospheric Frosted Readiness Preview */}
            <aside
              className={styles.snapshotCard}
              aria-label="Workspace readiness overview"
            >
              <div className={styles.snapshotHeader}>
                <span className={styles.snapshotTitle}>
                  <ShieldCheck size={15} aria-hidden="true" />
                  <span>Workspace Pilot Ready</span>
                </span>
                <span className={styles.snapshotLiveBadge}>Zero setup lag</span>
              </div>

              <div className={styles.snapshotRows}>
                <div className={styles.snapshotRow}>
                  <span className={styles.snapshotKey}>Sources indexed</span>
                  <span className={styles.snapshotVal}>
                    PDF · XLSX · CSV · DOCX
                  </span>
                </div>
                <div className={styles.snapshotRow}>
                  <span className={styles.snapshotKey}>Pricing math engine</span>
                  <span className={styles.snapshotVal}>
                    Exact decimal · Tax-verified
                  </span>
                </div>
                <div className={styles.snapshotRow}>
                  <span className={styles.snapshotKey}>Issue workflow</span>
                  <span className={styles.snapshotVal}>
                    Draft → Approved → PDF
                  </span>
                </div>
              </div>

              <div className={styles.snapshotFooterBar} aria-hidden="true" />
            </aside>
          </div>
        </div>
      </div>
    </section>
  );
}
