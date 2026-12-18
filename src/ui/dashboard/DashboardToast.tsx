import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../shared/i18n/react';
import { UiIcon } from '../shared/Icons';

export type DashboardToastTone = 'success' | 'info' | 'warn';

export interface DashboardToastMessage {
  id: number;
  text: string;
  tone: DashboardToastTone;
}

export type ShowDashboardToastFn = (text: string, tone?: DashboardToastTone) => void;

export function useDashboardToast(
  durationMs = 3200,
  maxVisible = 5
): {
  toasts: DashboardToastMessage[];
  showToast: ShowDashboardToastFn;
  dismissToast: (id: number) => void;
} {
  const [toasts, setToasts] = useState<DashboardToastMessage[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());
  const seqRef = useRef(0);

  const dismissToast = useCallback((id: number) => {
    const timerId = timersRef.current.get(id);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback<ShowDashboardToastFn>(
    (text, tone = 'success') => {
      seqRef.current += 1;
      const id = seqRef.current;

      setToasts((prev) => {
        const next = [...prev, { id, text, tone }];
        if (next.length <= maxVisible) {
          return next;
        }
        const evicted = next.slice(0, next.length - maxVisible);
        for (const item of evicted) {
          const oldTimer = timersRef.current.get(item.id);
          if (oldTimer !== undefined) {
            window.clearTimeout(oldTimer);
            timersRef.current.delete(item.id);
          }
        }
        return next.slice(-maxVisible);
      });

      const timerId = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
      timersRef.current.set(id, timerId);
    },
    [durationMs, maxVisible]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  return { toasts, showToast, dismissToast };
}

interface DashboardToastStackProps {
  toasts: DashboardToastMessage[];
  onDismiss: (id: number) => void;
}

export function DashboardToastStack({
  toasts,
  onDismiss,
}: DashboardToastStackProps): React.JSX.Element | null {
  const { t } = useI18n();
  if (toasts.length === 0) return null;

  return (
    <div className="dash-toast-stack">
      {toasts.map((toast) => {
        const iconName = toast.tone === 'warn' ? 'alert-triangle' : 'check';
        const isAlert = toast.tone === 'warn';
        return (
          <div
            key={toast.id}
            className={`dash-toast dash-toast--${toast.tone}`}
            role={isAlert ? 'alert' : 'status'}
            aria-live={isAlert ? 'assertive' : 'polite'}
          >
            <span className="dash-toast-icon" aria-hidden="true">
              <UiIcon name={iconName} size={12} />
            </span>
            <span className="dash-toast-text">{toast.text}</span>
            <button
              type="button"
              className="dash-toast-close"
              onClick={() => onDismiss(toast.id)}
              aria-label={t('action.close')}
            >
              <UiIcon name="x" size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
