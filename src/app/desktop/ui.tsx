"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { LoaderCircle, X } from "lucide-react";

/** CSS helper: every font size scales with the user's interface text scale. */
export function fs(px: number): string {
  return `calc(${px}px * var(--ui-scale))`;
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// MARK: - Brand & headings

export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span className="ngd-brandmark" style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 64 64" width={size} height={size} fill="none">
        <circle cx="32" cy="32" r="29" stroke="currentColor" strokeOpacity=".26" strokeWidth="1.5" />
        <circle cx="32" cy="32" r="22" stroke="currentColor" strokeOpacity=".15" strokeWidth="1" strokeDasharray="1 5" />
        <path d="M32 9c1.8 10.8 4.7 15.2 15.6 18.1-10.9 2.9-13.8 7.3-15.6 18.1-1.8-10.8-4.7-15.2-15.6-18.1C27.3 24.2 30.2 19.8 32 9Z" fill="currentColor" />
        <path d="M43 41c.9 4.8 2 6.3 6.8 7.2-4.8.9-5.9 2.4-6.8 7.2-.9-4.8-2-6.3-6.8-7.2 4.8-.9 5.9-2.4 6.8-7.2Z" fill="currentColor" opacity=".8" />
        <circle cx="16.5" cy="43.5" r="2.1" fill="currentColor" opacity=".58" />
      </svg>
    </span>
  );
}

export function Kicker({ text, tint = "var(--n-gold)", className }: { text: string; tint?: string; className?: string }) {
  return (
    <div className={cx("ngd-kicker", className)} style={{ color: tint }}>
      <i aria-hidden />
      <span>{text}</span>
    </div>
  );
}

export function PageShell({
  kicker,
  title,
  subtitle,
  actions,
  children,
  bodyClassName,
  pageClassName,
}: {
  kicker: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  pageClassName?: string;
}) {
  return (
    <section className={cx("ngd-page", pageClassName)}>
      <header className="ngd-pagehead">
        <div className="ngd-pagehead-text">
          <Kicker text={kicker} />
          <h1 className="ngd-title">{title}</h1>
          {subtitle ? <p className="ngd-sub">{subtitle}</p> : null}
        </div>
        {actions ? <div className="ngd-pagehead-actions">{actions}</div> : null}
      </header>
      <div className={cx("ngd-pagebody ngd-scroll", bodyClassName)}>{children}</div>
    </section>
  );
}

// MARK: - Buttons

export type BtnTone = "gold" | "quiet" | "ghost" | "aqua" | "rose" | "danger" | "violet";
export type BtnSize = "xs" | "sm" | "md" | "lg";

export function Btn({
  children,
  icon,
  trailingIcon,
  tone = "gold",
  size = "sm",
  full = false,
  loading = false,
  disabled = false,
  onClick,
  title,
  type = "button",
  className,
}: {
  children: ReactNode;
  icon?: ReactNode;
  trailingIcon?: ReactNode;
  tone?: BtnTone;
  size?: BtnSize;
  full?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  type?: "button" | "submit";
  className?: string;
}) {
  return (
    <button
      type={type}
      className={cx("ngd-btn", `ngd-btn-${tone}`, `ngd-btn-${size}`, full && "is-full", className)}
      onClick={onClick}
      disabled={disabled || loading}
      title={title}
    >
      {loading ? <LoaderCircle className="ngd-spin" size={13} strokeWidth={2} /> : icon}
      <span>{children}</span>
      {trailingIcon}
    </button>
  );
}

export function IconBtn({
  icon,
  label,
  onClick,
  active = false,
  disabled = false,
  size = 30,
  tone,
  className,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  size?: number;
  tone?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cx("ngd-iconbtn", active && "is-active", className)}
      style={{ width: size, height: size, color: tone }}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {icon}
    </button>
  );
}

export function Badge({
  children,
  tint = "gold",
  icon,
  className,
}: {
  children: ReactNode;
  tint?: "gold" | "aqua" | "violet" | "rose" | "muted" | "success" | "danger";
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <span className={cx("ngd-badge", `ngd-badge-${tint}`, className)}>
      {icon}
      {children}
    </span>
  );
}

// MARK: - Modal

export function Modal({
  title,
  kicker,
  icon,
  onClose,
  width = 620,
  children,
  footer,
  className,
}: {
  title?: string;
  kicker?: string;
  icon?: ReactNode;
  onClose: () => void;
  width?: number;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Mount-only: callers often pass an inline onClose that changes on every
  // keystroke. Re-running this effect on every render would steal focus from
  // the field back to the dialog container after each character.
  useEffect(() => {
    const dialog = dialogRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab" && dialog) {
        const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) { e.preventDefault(); return; }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) { e.preventDefault(); last.focus(); }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault(); first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="ngd-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} className={cx("ngd-modal", className)} style={{ width }} role="dialog" aria-modal="true" aria-label={title}>
        {title ? (
          <div className="ngd-modal-head">
            <div className="ngd-modal-headmain">
              {icon ? <span className="ngd-modal-icon">{icon}</span> : null}
              <div>
                {kicker ? <Kicker text={kicker} /> : null}
                <h2 className="ngd-modal-title">{title}</h2>
              </div>
            </div>
            <button type="button" className="ngd-iconbtn" aria-label="关闭" onClick={onClose}>
              <X size={16} strokeWidth={1.8} />
            </button>
          </div>
        ) : null}
        <div className="ngd-modal-body ngd-scroll">{children}</div>
        {footer ? <div className="ngd-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// MARK: - Form controls

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label?: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="ngd-field">
      {label ? <span className="ngd-label">{label}</span> : null}
      {children}
      {hint ? <span className="ngd-hint">{hint}</span> : null}
      {error ? <span className="ngd-field-error">{error}</span> : null}
    </label>
  );
}

export function TextInput({
  label,
  hint,
  value,
  onChange,
  placeholder,
  type = "text",
  maxLength,
  disabled,
  autoFocus,
  inputMode,
}: {
  label?: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  inputMode?: "text" | "numeric" | "decimal";
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        className="ngd-input"
        type={type}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        autoFocus={autoFocus}
        inputMode={inputMode}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  value,
  onChange,
  placeholder,
  rows = 3,
  maxLength,
  disabled,
}: {
  label?: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  disabled?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      <textarea
        className="ngd-textarea"
        value={value}
        placeholder={placeholder}
        rows={rows}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  tint = "var(--n-gold)",
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: ReactNode;
  hint?: string;
  tint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="ngd-toggle-row"
      style={{ ["--tg" as string]: tint }}
      onClick={() => !disabled && onChange(!checked)}
      disabled={disabled}
    >
      <span className="ngd-toggle-text">
        <span className="ngd-toggle-label">{label}</span>
        {hint ? <span className="ngd-hint">{hint}</span> : null}
      </span>
      <span className={cx("ngd-toggle", checked && "is-on")} aria-hidden>
        <i />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
}: {
  options: { key: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div className={cx("ngd-seg", `ngd-seg-${size}`)}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className={cx("ngd-seg-item", value === o.key && "is-on")}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon?: ReactNode;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="ngd-empty">
      {icon ? <div className="ngd-empty-icon">{icon}</div> : null}
      <p className="ngd-empty-title">{title}</p>
      {text ? <p className="ngd-empty-text">{text}</p> : null}
      {action ? <div className="ngd-empty-action">{action}</div> : null}
    </div>
  );
}

export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <span className="ngd-loading">
      <LoaderCircle className="ngd-spin" size={size} />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export function ProgressBar({ value, tint = "var(--n-aqua)", height = 4 }: { value: number; tint?: string; height?: number }) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <span className="ngd-progress" style={{ height, ["--pg" as string]: tint }}>
      <i style={{ width: `${pct * 100}%` }} />
    </span>
  );
}

// MARK: - Master portrait & avatar

export interface Lore {
  epithet: string;
  english: string;
  accent: string;
  deep: string;
}

export function loreFor(masterId: string, name: string): Lore {
  switch (masterId) {
    case "master_vila":
      return { epithet: "提灯的人", english: "THE KEEPER", accent: "#e8bf7c", deep: "#251c34" };
    case "master_galo":
      return { epithet: "守夜的人", english: "THE WARDEN", accent: "#e9a176", deep: "#2d1a19" };
    case "master_lain":
      return { epithet: "吟游诗人", english: "THE POET", accent: "#7edbd2", deep: "#12272a" };
    case "master_mo":
      return { epithet: "记录的人", english: "THE ARCHIVIST", accent: "#b9a4f2", deep: "#1c1b30" };
    default: {
      const palette = ["#e8bf7c", "#7edbd2", "#b9a4f2", "#e79ab0"];
      let sum = 0;
      for (const ch of name) sum += ch.codePointAt(0) ?? 0;
      return { epithet: "夜航来客", english: "THE GUEST", accent: palette[sum % palette.length], deep: "#1b1a2c" };
    }
  }
}

export function MasterPortrait({
  masterId,
  name,
  imageURL,
  alt = false,
  height = 240,
  className,
  style,
}: {
  masterId: string;
  name: string;
  imageURL?: string | null;
  alt?: boolean;
  height?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const lore = loreFor(masterId, name);
  const initial = name ? Array.from(name)[0] : "会";
  return (
    <div
      className={cx("ngd-portrait", alt && "is-alt", className)}
      style={{ height, ["--p-accent" as string]: lore.accent, ["--p-deep" as string]: lore.deep, ["--p-h" as string]: `${height}px`, ...style }}
    >
      <div className="ngd-pa-bg" aria-hidden>
        <span className="ngd-pa-glow" />
        <span className="ngd-pa-ring ngd-r1" />
        <span className="ngd-pa-ring ngd-r2" />
        <span className="ngd-pa-ring ngd-r3" />
        <span className="ngd-pa-orbit" />
        <span className="ngd-pa-star ngd-s1">✦</span>
        <span className="ngd-pa-star ngd-s2">·</span>
        <span className="ngd-pa-star ngd-s3">✦</span>
        <span className="ngd-pa-initial">{initial}</span>
      </div>
      {imageURL ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="ngd-portrait-img" src={imageURL} alt="" draggable={false} />
      ) : null}
      <span className="ngd-portrait-shade" aria-hidden />
    </div>
  );
}

export function Avatar({
  name,
  url,
  size = 30,
  className,
  tone,
}: {
  name: string;
  url?: string | null;
  size?: number;
  className?: string;
  tone?: string;
}) {
  return (
    <span
      className={cx("ngd-avatar", className)}
      style={{ width: size, height: size, fontSize: fs(Math.max(10, size * 0.42)), color: tone }}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" draggable={false} />
      ) : (
        <span>{name ? Array.from(name)[0] : "会"}</span>
      )}
    </span>
  );
}

// MARK: - Small helpers

export function fmtTime(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDate(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function fmtCompact(n: number): string {
  if (Math.abs(n) >= 100000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
  return String(n);
}
