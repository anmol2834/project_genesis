"use client";

import * as React from "react";
import { motion } from "motion/react";
import { ArrowRight, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HeroHeader } from "./HeroHeader";
import { HeroVisualShowcase } from "./HeroVisualShowcase";
import { HeroPromoBar } from "./HeroPromoBar";
import { HERO_TRUST_ITEMS } from "./hero-data";
import styles from "./HeroSection.module.scss";

export function HeroSection() {
  return (
    <section className={styles.heroRoot} aria-label="AI Quotation Platform Hero">
      <div className={styles.heroStage}>
        {/* Ambient Layered Atmospheric Blobs */}
        <div className={styles.ambientGlowLeft} aria-hidden="true" />
        <div className={styles.ambientGlowRight} aria-hidden="true" />

        {/* Minimalist Top Bar */}
        <HeroHeader />

        {/* Main Asymmetric 2-Column Hero Grid */}
        <div className={styles.heroMain}>
          <div className={styles.container}>
            <div className={styles.heroGrid}>
              {/* Left Column: Typography, Shadcn CTAs, Micro-Trust Signals */}
              <div className={styles.copyColumn}>
                <motion.h1
                  className={styles.headline}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
                >
                  <span className={styles.headlineGradient}>
                    People working in B2B sales,
                  </span>{" "}
                  <span>how do you handle quotations?</span>
                </motion.h1>

                <motion.p
                  className={styles.subheadline}
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.58,
                    delay: 0.1,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  Stop chasing rate sheets, scattered PDFs, and GST rules by
                  hand. proxipilot reads any incoming RFQ, verifies your
                  approved buyer pricing, and delivers audit-ready quote PDFs in
                  seconds.
                </motion.p>

                <motion.div
                  className={styles.ctaGroup}
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.55,
                    delay: 0.18,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  <Button
                    asChild
                    className={styles.primaryCtaBtn}
                  >
                    <a href="#start-pilot">
                      <span className={styles.ctaArrowCircle} aria-hidden="true">
                        <ArrowRight size={13} strokeWidth={2.2} />
                      </span>
                      <span>Start for free</span>
                    </a>
                  </Button>

                  <Button
                    asChild
                    variant="outline"
                    className={styles.secondaryCtaBtn}
                  >
                    <a href="#contact-sales">Contact us</a>
                  </Button>
                </motion.div>

                <motion.ul
                  className={styles.trustList}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.5,
                    delay: 0.26,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  {HERO_TRUST_ITEMS.map((item) => (
                    <li key={item} className={styles.trustItem}>
                      <Sparkles
                        size={12}
                        className={styles.trustSparkle}
                        aria-hidden="true"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </motion.ul>
              </div>

              {/* Right Column: Interactive Quote Engine & 4 Orbital Project Cards */}
              <HeroVisualShowcase />
            </div>
          </div>
        </div>
      </div>

      {/* Crisp Contrasting Bottom Promo & Industrial Partner Logo Strip */}
      <HeroPromoBar />
    </section>
  );
}
