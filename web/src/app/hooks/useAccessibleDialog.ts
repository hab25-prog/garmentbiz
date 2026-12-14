import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

interface UseAccessibleDialogOptions {
  open: boolean;
  dialogRef: RefObject<HTMLElement | null>;
  onEscape?: () => void;
}

const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useAccessibleDialog({ open, dialogRef, onEscape }: UseAccessibleDialogOptions) {
  const openerRef = useRef<HTMLElement | null>(null);
  const escapeHandlerRef = useRef(onEscape);

  useLayoutEffect(() => {
    escapeHandlerRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const first = dialog?.querySelector<HTMLElement>(focusableSelector);
      (first ?? dialog)?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      const opener = openerRef.current;
      const restoreTarget = opener?.isConnected
        ? opener
        : document.querySelector<HTMLElement>("main");
      if (restoreTarget) {
        if (restoreTarget instanceof HTMLElement && restoreTarget.tabIndex < 0) {
          restoreTarget.setAttribute("tabindex", "-1");
        }
        restoreTarget.focus();
      }
      openerRef.current = null;
    };
  }, [open, dialogRef]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      escapeHandlerRef.current?.();
      return;
    }
    if (event.key !== "Tab") return;
    event.stopPropagation();
    const dialog = dialogRef.current;
    const focusable = dialog?.querySelectorAll<HTMLElement>(focusableSelector);
    if (!focusable?.length) {
      event.preventDefault();
      dialog?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!dialog?.contains(document.activeElement)) {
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
  }, [dialogRef]);

  return { onKeyDown };
}
