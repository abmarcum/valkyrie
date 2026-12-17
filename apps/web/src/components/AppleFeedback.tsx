"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type ToastTone = "success" | "error" | "info" | "warning";

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

export function useToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: ToastTone = "info") => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-4), { id, message, tone }]);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
      timersRef.current.set(id, timer);
      return id;
    },
    []
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return { toasts, toast, dismiss };
}

export function ToastStack({
  toasts,
  onDismiss
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  const toneStyles: Record<ToastTone, { dot: string; border: string; icon: string }> = {
    success: {
      dot: "bg-[#248a3d] text-white",
      border: "border-[#34c759]/30",
      icon: "✓"
    },
    error: {
      dot: "bg-[#ff3b30] text-white",
      border: "border-[#ff3b30]/30",
      icon: "!"
    },
    warning: {
      dot: "bg-[#ff9500] text-white",
      border: "border-[#ff9500]/30",
      icon: "!"
    },
    info: {
      dot: "bg-[#0071e3] text-white",
      border: "border-[#0071e3]/25",
      icon: "i"
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-5 right-5 z-[100] flex flex-col gap-2.5 max-w-sm w-[calc(100vw-2.5rem)] pointer-events-none"
    >
      {toasts.map((item) => {
        const style = toneStyles[item.tone];
        return (
          <div
            key={item.id}
            className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-2xl bg-white/95 backdrop-blur-xl border ${style.border} shadow-[0_18px_48px_rgba(0,0,0,0.14)] text-[#1d1d1f]`}
          >
            <span
              className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 mt-0.5 ${style.dot}`}
            >
              {style.icon}
            </span>
            <p className="text-[13px] font-medium leading-snug flex-1 text-[#1d1d1f]">
              {item.message}
            </p>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              aria-label="Dismiss notification"
              className="text-[#86868b] hover:text-[#1d1d1f] text-xs leading-none p-1 rounded-full hover:bg-black/[0.05] transition-colors shrink-0"
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  onConfirm,
  onCancel
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="apple-confirm-title"
      className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/25 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-3xl bg-white/95 backdrop-blur-2xl border border-black/[0.08] shadow-[0_18px_48px_rgba(0,0,0,0.14)] p-6 text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <h3
          id="apple-confirm-title"
          className="text-[18px] font-semibold tracking-tight text-[#1d1d1f]"
        >
          {title}
        </h3>
        <p className="mt-2 text-[14px] text-[#6e6e73] leading-relaxed">
          {description}
        </p>
        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 rounded-full bg-[#f5f5f7] hover:bg-[#e8e8ed] text-[#1d1d1f] text-[13px] font-medium transition-colors disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 rounded-full text-white text-[13px] font-medium transition-colors disabled:opacity-50 ${
              destructive
                ? "bg-[#ff3b30] hover:bg-[#e03329]"
                : "bg-[#0071e3] hover:bg-[#0077ed]"
            }`}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
