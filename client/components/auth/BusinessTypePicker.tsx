"use client";

import * as React from "react";
import { Boxes, CheckCircle2, Layers, Wrench, type LucideIcon } from "lucide-react";
import type { BusinessType } from "@/lib/api/client";
import { BUSINESS_TYPE_PROFILES, BUSINESS_TYPES } from "@/lib/business-type";
import styles from "./BusinessTypePicker.module.scss";

const ICONS: Record<BusinessType, LucideIcon> = {
  product: Boxes,
  service: Wrench,
  hybrid: Layers,
};

// Card titles stay short enough to fit one line in a three-column row.
const CARD_TITLE: Record<BusinessType, string> = {
  product: "Product-based",
  service: "Service-based",
  hybrid: "Both",
};

const SHORT_BODY: Record<BusinessType, string> = {
  product: "Goods with SKUs, stock & price lists",
  service: "Projects, visits, retainers & rate cards",
  hybrid: "Products plus services like installation or support",
};

/**
 * Accessible radio-card group for "how does this company sell?". Required at
 * workspace creation: the answer drives which knowledge is collected and how
 * the dashboard and knowledge pages are laid out.
 */
export function BusinessTypePicker({
  value,
  onChange,
  invalid = false,
  compact = false,
  showWhy = true,
  disabled = false,
  name = "business-type",
}: {
  value: BusinessType | null;
  onChange: (value: BusinessType) => void;
  invalid?: boolean;
  /** One column with full descriptions (dialogs). */
  compact?: boolean;
  showWhy?: boolean;
  disabled?: boolean;
  name?: string;
}) {
  const legendId = React.useId();
  return (
    <fieldset
      className={`${styles.fieldset} ${compact ? styles.compact : ""}`}
      aria-labelledby={legendId}
      aria-invalid={invalid || undefined}
      disabled={disabled}
    >
      <legend id={legendId} className={styles.legend}>
        <span>What does your company sell?</span>
        <span className={styles.legendHint}>Required</span>
      </legend>
      <div className={styles.options} role="radiogroup" aria-labelledby={legendId} aria-required="true">
        {BUSINESS_TYPES.map((type) => {
          const profile = BUSINESS_TYPE_PROFILES[type];
          const Icon = ICONS[type];
          const selected = value === type;
          return (
            <label
              key={type}
              className={styles.option}
              data-selected={selected}
              data-invalid={invalid && !value}
              data-testid={`business-type-${type}`}
            >
              <input
                type="radio"
                name={name}
                value={type}
                checked={selected}
                onChange={() => onChange(type)}
                className={styles.radio}
              />
              <span className={styles.optionTop}>
                <span className={styles.iconBadge} aria-hidden="true">
                  <Icon size={15} className={styles.icon} />
                </span>
                <CheckCircle2
                  size={15}
                  className={styles.check}
                  data-visible={selected}
                  aria-hidden="true"
                />
              </span>
              <span className={styles.optionTitle}>{compact ? profile.label : CARD_TITLE[type]}</span>
              <span className={styles.optionBody}>{compact ? profile.description : SHORT_BODY[type]}</span>
              {compact ? <span className={styles.optionExamples}>e.g. {profile.examples}</span> : null}
            </label>
          );
        })}
      </div>
      {showWhy ? (
        <p className={styles.why}>
          This tailors your dashboard and knowledge base: product catalogs and price lists, or service offerings and
          rate cards. Owners and admins can change it later from the Knowledge page.
        </p>
      ) : null}
    </fieldset>
  );
}
