import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useLanguage } from './LanguageContext';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface PromptOptions {
  title?: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

type PendingDialog =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

interface AppFeedbackContextValue {
  toast: (message: string, tone?: ToastTone, durationMs?: number) => void;
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
}

const DIALOG_TEXT = {
  ko: {
    confirmTitle: '확인',
    promptTitle: '이름 입력',
    ok: '확인',
    cancel: '취소',
    close: '닫기',
  },
  en: {
    confirmTitle: 'Confirm',
    promptTitle: 'Enter value',
    ok: 'OK',
    cancel: 'Cancel',
    close: 'Close',
  },
  ja: {
    confirmTitle: '確認',
    promptTitle: '入力',
    ok: 'OK',
    cancel: 'キャンセル',
    close: '閉じる',
  },
} as const;

const AppFeedbackContext = createContext<AppFeedbackContextValue | null>(null);

export const AppFeedbackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { language } = useLanguage();
  const t = DIALOG_TEXT[language];
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dialogQueue, setDialogQueue] = useState<PendingDialog[]>([]);
  const [promptValue, setPromptValue] = useState('');
  const nextToastId = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());
  const inputRef = useRef<HTMLInputElement>(null);

  const activeDialog = dialogQueue[0] ?? null;

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        window.clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts(prev => prev.filter(item => item.id !== id));
  }, []);

  const toast = useCallback((message: string, tone: ToastTone = 'info', durationMs = 4200) => {
    const id = nextToastId.current++;
    setToasts(prev => [...prev.slice(-4), { id, message, tone }]);
    if (durationMs > 0) {
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts(prev => prev.filter(item => item.id !== id));
      }, durationMs);
      timersRef.current.set(id, timer);
    }
  }, []);

  const confirm = useCallback((input: ConfirmOptions | string): Promise<boolean> => {
    const options: ConfirmOptions = typeof input === 'string' ? { message: input } : input;
    return new Promise<boolean>(resolve => {
      setDialogQueue(prev => [...prev, { kind: 'confirm', options, resolve }]);
    });
  }, []);

  const prompt = useCallback((options: PromptOptions): Promise<string | null> => {
    return new Promise<string | null>(resolve => {
      setDialogQueue(prev => [...prev, { kind: 'prompt', options, resolve }]);
    });
  }, []);

  useEffect(() => {
    if (activeDialog?.kind === 'prompt') {
      setPromptValue(activeDialog.options.defaultValue ?? '');
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [activeDialog]);

  const closeActiveDialog = useCallback((confirmed: boolean) => {
    setDialogQueue(prev => {
      if (prev.length === 0) return prev;
      const [current, ...rest] = prev;
      if (current.kind === 'confirm') {
        current.resolve(confirmed);
      } else {
        current.resolve(confirmed ? promptValue : null);
      }
      return rest;
    });
  }, [promptValue]);

  useEffect(() => {
    if (!activeDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeActiveDialog(false);
      } else if (e.key === 'Enter' && activeDialog.kind === 'confirm') {
        e.preventDefault();
        closeActiveDialog(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDialog, closeActiveDialog]);

  const value = useMemo<AppFeedbackContextValue>(() => ({ toast, confirm, prompt }), [toast, confirm, prompt]);

  return (
    <AppFeedbackContext.Provider value={value}>
      {children}

      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed bottom-4 right-4 z-[160] flex max-w-sm flex-col gap-2"
        >
          {toasts.map(item => {
            const toneStyle =
              item.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : item.tone === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : item.tone === 'success'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-white text-slate-800';
            const Icon =
              item.tone === 'error'
                ? XCircle
                : item.tone === 'warning'
                  ? AlertTriangle
                  : item.tone === 'success'
                    ? CheckCircle2
                    : Info;
            return (
              <div
                key={item.id}
                role={item.tone === 'error' ? 'alert' : 'status'}
                data-testid={`app-toast-${item.tone}`}
                className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold shadow-lg ${toneStyle}`}
              >
                <Icon size={15} className="mt-0.5 shrink-0" />
                <span className="flex-1 leading-snug">{item.message}</span>
                <button
                  type="button"
                  onClick={() => dismissToast(item.id)}
                  aria-label={t.close}
                  className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {activeDialog && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid={`app-dialog-${activeDialog.kind}`}
          className="fixed inset-0 z-[150] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
          onClick={() => closeActiveDialog(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-sm font-black text-slate-800">
              {activeDialog.options.title ?? (activeDialog.kind === 'confirm' ? t.confirmTitle : t.promptTitle)}
            </h3>
            <p className="text-xs font-bold leading-relaxed text-slate-600 whitespace-pre-line">
              {activeDialog.options.message}
            </p>
            {activeDialog.kind === 'prompt' && (
              <form
                onSubmit={e => {
                  e.preventDefault();
                  closeActiveDialog(true);
                }}
              >
                <input
                  ref={inputRef}
                  data-testid="app-dialog-prompt-input"
                  type="text"
                  value={promptValue}
                  placeholder={activeDialog.options.placeholder}
                  onChange={e => setPromptValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </form>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="app-dialog-cancel"
                onClick={() => closeActiveDialog(false)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-black text-slate-600 hover:bg-slate-50"
              >
                {activeDialog.options.cancelLabel ?? t.cancel}
              </button>
              <button
                type="button"
                data-testid="app-dialog-confirm"
                onClick={() => closeActiveDialog(true)}
                className={`rounded-lg px-3.5 py-2 text-xs font-black text-white shadow-sm ${
                  activeDialog.kind === 'confirm' && activeDialog.options.danger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {activeDialog.options.confirmLabel ?? t.ok}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppFeedbackContext.Provider>
  );
};

export const useAppFeedback = (): AppFeedbackContextValue => {
  const ctx = useContext(AppFeedbackContext);
  if (!ctx) {
    throw new Error('useAppFeedback must be used within AppFeedbackProvider');
  }
  return ctx;
};
