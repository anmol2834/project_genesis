"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { useTheme } from "next-themes";
import { motion, AnimatePresence } from "motion/react";
import {
  ArrowRight,
  LogIn,
  Menu,
  Moon,
  Sun,
  UserCircle2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { HERO_NAV_ITEMS } from "./hero-data";
import styles from "./HeroSection.module.scss";

const emptySubscribe = () => () => {};

function useIsClient() {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export function HeroHeader() {
  const { resolvedTheme, setTheme } = useTheme();
  const isClient = useIsClient();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const isDark = isClient && resolvedTheme === "dark";

  const handleToggleTheme = () => {
    setTheme(isDark ? "light" : "dark");
  };

  return (
    <header className={styles.header}>
      <div className={styles.container}>
        <div className={styles.headerInner}>
          {/* Brand Logo */}
          <Link
            href="/"
            className={styles.brandLink}
            aria-label="proxipilot home"
          >
            <span className={styles.brandSquircle}>
              <Image
                src="/android-chrome-192x192.png"
                alt="proxipilot"
                width={26}
                height={26}
                priority
                className={styles.brandLogoImg}
              />
            </span>
            <span className={styles.brandWordmark}>proxipilot</span>
          </Link>

          {/* Center Navigation Links */}
          <nav aria-label="Primary navigation">
            <ul className={styles.navList}>
              {HERO_NAV_ITEMS.map((item) => (
                <li key={item.href}>
                  <a href={item.href} className={styles.navLink}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          {/* Right Action Icon Cluster (Shadcn Buttons styled with pure SCSS) */}
          <div className={styles.headerActions}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleToggleTheme}
                  className={styles.iconActionBtn}
                  aria-label={
                    isDark ? "Switch to light mode" : "Switch to dark mode"
                  }
                >
                  {isClient ? (
                    isDark ? (
                      <Sun size={18} strokeWidth={1.85} />
                    ) : (
                      <Moon size={18} strokeWidth={1.85} />
                    )
                  ) : (
                    <Moon size={18} strokeWidth={1.85} />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {isDark ? "Switch to light mode" : "Switch to dark mode"}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  className={styles.iconActionBtn}
                  aria-label="Sign in to quotation workspace"
                >
                  <a href="#workspace-login">
                    <LogIn size={18} strokeWidth={1.85} />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Sign in</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  className={styles.iconActionBtn}
                  aria-label="Organization workspace account"
                >
                  <a href="#account">
                    <UserCircle2 size={19} strokeWidth={1.8} />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Workspace account</TooltipContent>
            </Tooltip>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className={`${styles.iconActionBtn} ${styles.mobileMenuBtn}`}
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle navigation menu"
            >
              {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
            </Button>
          </div>
        </div>

        {/* Mobile Drawer */}
        <AnimatePresence>
          {mobileMenuOpen ? (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className={styles.mobileDrawer}
            >
              {HERO_NAV_ITEMS.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className={styles.mobileNavLink}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <span>{item.label}</span>
                  <ArrowRight size={15} />
                </a>
              ))}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </header>
  );
}
