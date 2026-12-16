"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, CheckCircle2, Eye, EyeOff } from "lucide-react";
import { ApiClientError } from "@/lib/api/client";
import { evaluatePasswordStrength } from "./auth-data";
import { AUTH_ERROR_MESSAGES } from "./auth-messages";
import styles from "./AuthLayout.module.scss";

export const EXPO_EASE = [0.16, 1, 0.3, 1] as const;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Notice = { tone: "error" | "info"; text: string } | null;

/** User-facing text for an API failure: known codes get our copy, never raw provider errors. */
export function noticeFromError(error: unknown, fallback = AUTH_ERROR_MESSAGES.auth_unavailable): Notice {
  if (error instanceof ApiClientError) {
    // Password-policy messages describe the rule the user must meet.
    if (error.code === "password_policy") return { tone: "error", text: error.message };
    if (error.code && AUTH_ERROR_MESSAGES[error.code]) {
      return { tone: "error", text: AUTH_ERROR_MESSAGES[error.code] };
    }
    if (error.status === 400) return { tone: "error", text: AUTH_ERROR_MESSAGES.invalid_request };
  }
  return { tone: "error", text: fallback };
}

/**
 * True when an unconfirmed-login 403 explicitly says Cognito did not dispatch a
 * fresh code (throttled / delivery error), so the UI never claims one was sent.
 */
export function didConfirmationSendFail(error: ApiClientError): boolean {
  return /could not send|rate[- ]limited|too many code requests|wait a minute/i.test(error.message);
}

export function useResendCooldown(cooldownSeconds = 15) {
  const [resending, setResending] = React.useState(false);
  const [cooldown, setCooldown] = React.useState(0);

  React.useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((s) => (s > 1 ? s - 1 : 0)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const markSent = React.useCallback(() => {
    setCooldown(cooldownSeconds);
  }, [cooldownSeconds]);

  const resetCooldown = React.useCallback(() => {
    setCooldown(0);
  }, []);

  return { resending, setResending, cooldown, markSent, resetCooldown };
}

export function StatusNotice({ notice }: { notice: Notice }) {
  return (
    <AnimatePresence mode="wait">
      {notice ? (
        <motion.div
          key={notice.text}
          role={notice.tone === "error" ? "alert" : "status"}
          initial={{ opacity: 0, y: -6, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.985 }}
          transition={{ duration: 0.2, ease: EXPO_EASE }}
          className={`${styles.statusNoticeBox} ${
            notice.tone === "error" ? styles.statusNoticeError : styles.statusNoticeInfo
          }`}
        >
          {notice.tone === "error" ? (
            <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function PasswordField({
  id,
  name,
  value,
  onChange,
  placeholder = "Password",
  autoComplete = "current-password",
  showStrength = false,
  minLength = 8,
  preventAutofill = false,
}: {
  id: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: "current-password" | "new-password" | "off";
  showStrength?: boolean;
  minLength?: number;
  preventAutofill?: boolean;
}) {
  const [visible, setVisible] = React.useState(false);
  const [unlocked, setUnlocked] = React.useState(!preventAutofill);
  const strength = evaluatePasswordStrength(value);
  const toneClass = {
    weak: styles.strengthWeak,
    fair: styles.strengthFair,
    good: styles.strengthGood,
    strong: styles.strengthStrong,
    idle: styles.strengthIdle,
  }[strength.toneClass];
  return (
    <>
      <div className={styles.inputGroup}>
        <label htmlFor={id} className={styles.srOnly}>
          {placeholder}
        </label>
        <input
          id={id}
          name={name ?? (preventAutofill ? `pp-isolated-${id}` : undefined)}
          type={visible ? "text" : "password"}
          autoComplete={preventAutofill ? "new-password" : autoComplete}
          readOnly={!unlocked}
          onFocus={() => setUnlocked(true)}
          onMouseDown={() => setUnlocked(true)}
          data-lpignore={preventAutofill ? "true" : undefined}
          data-1p-ignore={preventAutofill ? "true" : undefined}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${styles.textInput} ${styles.passwordInput}`}
          minLength={showStrength ? minLength : undefined}
          maxLength={256}
          spellCheck={false}
          autoCapitalize="off"
        />
        <button
          type="button"
          className={styles.passwordToggleBtn}
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
        >
          {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </button>
      </div>
      {showStrength ? (
        <div className={styles.passwordStrengthRow} aria-live="polite">
          <div className={styles.strengthBars} aria-hidden="true">
            {[1, 2, 3, 4].map((bar) => (
              <div key={bar} className={styles.strengthBarTrack}>
                <div
                  className={`${styles.strengthBarFill} ${bar <= strength.score ? toneClass : styles.strengthIdle}`}
                />
              </div>
            ))}
          </div>
          <span className={styles.strengthLabel}>
            {value ? strength.label : `Use ${minLength}+ characters`}
          </span>
        </div>
      ) : null}
    </>
  );
}

export function CodeField({
  id,
  value,
  onChange,
  label = "Verification code",
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <div className={styles.inputGroup}>
      <label htmlFor={id} className={styles.srOnly}>
        {label}
      </label>
      <input
        id={id}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9A-Za-z]/g, "").slice(0, 12))}
        className={styles.textInput}
        style={{ letterSpacing: "0.3em", fontFamily: "var(--font-mono)" }}
      />
    </div>
  );
}

export function EmailField({
  id,
  name,
  value,
  onChange,
  placeholder = "Work email",
  readOnly = false,
  preventAutofill = false,
}: {
  id: string;
  name?: string;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  preventAutofill?: boolean;
}) {
  return (
    <div className={styles.inputGroup}>
      <label htmlFor={id} className={styles.srOnly}>
        {placeholder}
      </label>
      <input
        id={id}
        name={name ?? (preventAutofill ? `pp-isolated-${id}` : undefined)}
        type="email"
        autoComplete={preventAutofill ? "off" : "email"}
        data-lpignore={preventAutofill ? "true" : undefined}
        data-1p-ignore={preventAutofill ? "true" : undefined}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange?.(e.target.value)}
        className={styles.textInput}
        maxLength={254}
      />
    </div>
  );
}
