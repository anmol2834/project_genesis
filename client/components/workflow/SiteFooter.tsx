import Link from "next/link";
import Image from "next/image";
import { ShieldCheck } from "lucide-react";
import styles from "./SiteFooter.module.scss";

interface FooterLinkItem {
  label: string;
  href: string;
  isPageRoute?: boolean;
  isRawDocument?: boolean;
}

const PRODUCT_LINKS: FooterLinkItem[] = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Use cases", href: "#use-cases" },
  { label: "Sample workspaces", href: "#features" },
  { label: "Client stories", href: "#reviews" },
  { label: "Pricing", href: "#pricing" },
  { label: "FAQ", href: "#faq" },
];

const SOLUTION_SEO_LINKS: FooterLinkItem[] = [
  { label: "AI Quotation Software", href: "/solutions/ai-quotation", isPageRoute: true },
  { label: "RFQ & PDF Extraction", href: "/solutions/rfq-extraction", isPageRoute: true },
  { label: "Sales & Support Copilot", href: "/solutions/sales-support-ops", isPageRoute: true },
  { label: "Approval Workflows", href: "/solutions/approval-workflows", isPageRoute: true },
  { label: "Company Knowledge Search", href: "/solutions/knowledge-search", isPageRoute: true },
];

const RESOURCE_COMPANY_LINKS: FooterLinkItem[] = [
  { label: "About proxipilot", href: "/about", isPageRoute: true },
  { label: "Documentation", href: "/docs", isPageRoute: true },
  { label: "Implementation Guides", href: "/guides", isPageRoute: true },
  { label: "Blog", href: "/blog", isPageRoute: true },
  { label: "Changelog", href: "/changelog", isPageRoute: true },
  { label: "Contact Sales", href: "/contact", isPageRoute: true },
];

const LEGAL_COMPLIANCE_LINKS: FooterLinkItem[] = [
  { label: "Privacy Policy", href: "/privacy-policy", isPageRoute: true },
  { label: "Terms of Service", href: "/terms-of-service", isPageRoute: true },
  { label: "Cookie Policy", href: "/cookie-policy", isPageRoute: true },
  { label: "Data Processing Addendum (DPA)", href: "/legal/dpa", isPageRoute: true },
  { label: "Service Level Agreement (SLA)", href: "/legal/sla", isPageRoute: true },
  { label: "Security & Compliance", href: "/security", isPageRoute: true },
  { label: "Acceptable Use Policy", href: "/legal/acceptable-use", isPageRoute: true },
  { label: "Cancellation & Refund Policy", href: "/legal/refund-policy", isPageRoute: true },
];

function FooterNavList({ items }: { items: FooterLinkItem[] }) {
  return (
    <ul className={styles.navLinksList}>
      {items.map((item) => (
        <li key={item.href}>
          {item.isPageRoute ? (
            <Link
              href={item.href}
              prefetch={false}
              className={styles.footerLink}
            >
              {item.label}
            </Link>
          ) : (
            <a href={item.href} className={styles.footerLink}>
              {item.label}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SiteFooter() {
  return (
    <footer className={styles.footerRoot} aria-label="proxipilot footer">
      <div className={styles.container}>
        <div className={styles.footerMainGrid}>
          {/* Brand Column */}
          <div className={styles.brandColumn}>
            <Link
              href="/"
              className={styles.brandLockup}
              aria-label="proxipilot home"
            >
              <span className={styles.brandSquircle} aria-hidden="true">
                <Image
                  src="/android-chrome-192x192.png"
                  alt=""
                  width={24}
                  height={24}
                />
              </span>
              <span className={styles.brandTitleWrap}>
                <span className={styles.brandWordmark}>proxipilot</span>
                <span className={styles.brandSubmark}>B2B quotations &amp; AI ops</span>
              </span>
            </Link>

            <p className={styles.brandSummary}>
              One company-grounded AI workspace for instant quotations, client
              term lookups, sales follow-ups, and support operations.
            </p>

            <span className={styles.compliancePill}>
              <ShieldCheck size={12} aria-hidden="true" />
              <span>Workspace RLS · Source Provenance</span>
            </span>
          </div>

          <nav className={styles.navColumn} aria-label="Product navigation">
            <h3 className={styles.navColTitle}>Product</h3>
            <FooterNavList items={PRODUCT_LINKS} />
          </nav>

          <nav className={styles.navColumn} aria-label="Solutions navigation">
            <h3 className={styles.navColTitle}>Solutions</h3>
            <FooterNavList items={SOLUTION_SEO_LINKS} />
          </nav>

          <nav className={styles.navColumn} aria-label="Resources and company">
            <h3 className={styles.navColTitle}>Company &amp; Resources</h3>
            <FooterNavList items={RESOURCE_COMPANY_LINKS} />
          </nav>

          <nav className={styles.navColumn} aria-label="Legal and compliance">
            <h3 className={styles.navColTitle}>Legal &amp; Trust</h3>
            <FooterNavList items={LEGAL_COMPLIANCE_LINKS} />
          </nav>
        </div>

        {/* Bottom Copyright & Quick SEO / Legal Row */}
        <div className={styles.footerBottomBar}>
          <p className={styles.copyrightText}>
            &copy; 2026 proxipilot. All rights reserved.
          </p>

          <div className={styles.bottomLinksRow}>
            <Link
              href="/privacy-policy"
              prefetch={false}
              className={styles.bottomMicroLink}
            >
              Privacy
            </Link>
            <Link
              href="/terms-of-service"
              prefetch={false}
              className={styles.bottomMicroLink}
            >
              Terms
            </Link>
            <Link
              href="/security"
              prefetch={false}
              className={styles.bottomMicroLink}
            >
              Security
            </Link>
            <Link
              href="/status"
              prefetch={false}
              className={styles.bottomMicroLink}
            >
              Status
            </Link>
            <Link
              href="/sitemap"
              prefetch={false}
              className={styles.bottomMicroLink}
            >
              Sitemap
            </Link>
            <a href="/sitemap.xml" className={styles.bottomMicroLink}>
              sitemap.xml
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
