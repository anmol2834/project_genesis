"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { motion, MotionConfig } from "motion/react";
import { ArrowLeft } from "lucide-react";
import { AuthShowcasePanel } from "./AuthShowcasePanel";
import type { AuthShowcaseMode } from "./auth-data";
import styles from "./AuthLayout.module.scss";

interface AuthSplitShellProps {
  sectionAriaLabel: string;
  heading: string;
  subheading: string;
  showcaseAriaLabel: string;
  showcaseHeadline: string;
  showcasePillText: string;
  showcaseModes: readonly AuthShowcaseMode[];
  showcaseTabListLabel: string;
  showcaseLayoutNamespace: string;
  footerPrompt: React.ReactNode;
  children: React.ReactNode;
}

const EXPO_EASE = [0.16, 1, 0.3, 1] as const;

export function AuthSplitShell({
  sectionAriaLabel,
  heading,
  subheading,
  showcaseAriaLabel,
  showcaseHeadline,
  showcasePillText,
  showcaseModes,
  showcaseTabListLabel,
  showcaseLayoutNamespace,
  footerPrompt,
  children,
}: AuthSplitShellProps) {
  return (
    <MotionConfig reducedMotion="user">
      <main className={styles.authShell}>
        <section className={styles.formColumn} aria-label={sectionAriaLabel}>
          <motion.div
            className={styles.backHomeWrap}
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.42, ease: EXPO_EASE }}
          >
            <Link href="/" className={styles.backHomeLink}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back to home</span>
            </Link>
          </motion.div>

          <div className={styles.formInnerCard}>
            <motion.div
              className={styles.brandMarkWrap}
              initial={{ opacity: 0, scale: 0.72 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{
                type: "spring",
                stiffness: 360,
                damping: 22,
              }}
            >
              <Link
                href="/"
                className={styles.brandMarkLink}
                aria-label="proxipilot home"
              >
                <Image
                  src="/android-chrome-192x192.png"
                  alt="proxipilot logo"
                  width={30}
                  height={30}
                  priority
                  className={styles.brandMarkImg}
                />
              </Link>
            </motion.div>

            <motion.h1
              className={styles.heading}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.06, ease: EXPO_EASE }}
            >
              {heading}
            </motion.h1>

            <motion.p
              className={styles.subheading}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.11, ease: EXPO_EASE }}
            >
              {subheading}
            </motion.p>

            {children}

            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.28, ease: EXPO_EASE }}
            >
              {footerPrompt}
            </motion.div>
          </div>
        </section>

        <AuthShowcasePanel
          ariaLabel={showcaseAriaLabel}
          headline={showcaseHeadline}
          pillText={showcasePillText}
          modes={showcaseModes}
          tabListLabel={showcaseTabListLabel}
          layoutNamespace={showcaseLayoutNamespace}
        />
      </main>
    </MotionConfig>
  );
}
