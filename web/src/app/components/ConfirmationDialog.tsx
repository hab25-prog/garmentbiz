import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { AlertTriangle, CircleAlert } from "lucide-react";
import { useLanguage } from "../providers/LanguageProvider";
import { runConfirmationAction } from "./confirmation-action";
import "./confirmation-dialog.css";

export type ConfirmationVariant = "default" | "danger" | "warning";

interface ConfirmationDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmationVariant;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export default function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "default",
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const running = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => cancelButton.current?.focus());
    return () => {
      window.cancelAnimationFrame(focusFrame);
      const restoreTarget = opener.current?.isConnected
        ? opener.current
        : opener.current?.closest<HTMLElement>('[role="dialog"]') ?? document.querySelector<HTMLElement>("main");
      if (restoreTarget) {
        if (restoreTarget.tabIndex < 0) restoreTarget.tabIndex = -1;
        restoreTarget.focus();
      }
      opener.current = null;
    };
  }, [open]);

  async function confirm() {
    if (running.current) return;
    setLoading(true);
    await runConfirmationAction(running, onConfirm);
    setLoading(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!loading) onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    event.stopPropagation();
    const focusable = dialog.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable?.length) {
      event.preventDefault();
      dialog.current?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!dialog.current?.contains(document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  if (!open) return null;
  const Icon = variant === "warning" ? AlertTriangle : CircleAlert;

  return (
    <div className="confirmation-backdrop">
      <section
        ref={dialog}
        className={`confirmation-dialog confirmation-${variant}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={loading}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="confirmation-heading">
          <span className="confirmation-icon" aria-hidden="true"><Icon size={22} /></span>
          <h2 id={titleId}>{title}</h2>
        </div>
        <p id={descriptionId}>{description}</p>
        <div className="confirmation-actions">
          <button type="button" className="confirmation-cancel" onClick={onCancel} disabled={loading}>
            {cancelLabel ?? t("Cancel")}
          </button>
          <button
            type="button"
            className="confirmation-submit"
            onClick={() => void confirm()}
            disabled={loading}
          >
            {loading ? t("Processing…") : confirmLabel ?? t("Confirm")}
          </button>
        </div>
      </section>
    </div>
  );
}
