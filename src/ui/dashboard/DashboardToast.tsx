import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../shared/i18n/react';
import { UiIcon } from '../shared/Icons';

export interface DashboardToastMessage {
  id: number;
  text: string;
}

export function useDashboardToast(durationMs = 3000): {
  toast: DashboardToastMessage | null;
  showToast: (text: string) => void;
  dismissToast: () => void;
} {
  const [toast, setToast] = useState<DashboardToastMessage | null>(null);
  const timerRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const dismissToast = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback(
    (text: string) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      seqRef.current += 1;
      setToast({ id: seqRef.current, text });
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setToast(null);
      }, durationMs);
    },
    [durationMs]
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { toast, showToast, dismissToast };
}

interface DashboardToastProps {
  toast: DashboardToastMessage | null;
  onDismiss: () => void;
}

export function DashboardToast({ toast, onDismiss }: DashboardToastProps): React.JSX.Element | null {
  const { t } = useI18n();
  if (!toast) return null;

  return (
    <div key={toast.id} className="dash-toast" role="status" aria-live="polite">
      <span className="dash-toast-icon" aria-hidden="true">
        <UiIcon name="check" size={12} />
      </span>
      <span className="dash-toast-text">{toast.text}</span>
      <button
        type="button"
        className="dash-toast-close"
        onClick={onDismiss}
        aria-label={t('action.close')}
      >
        <UiIcon name="x" size={12} />
      </button>
    </div>
  );
}
