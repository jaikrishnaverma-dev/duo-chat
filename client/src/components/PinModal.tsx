import React, { useState } from 'react';
import { api } from '../lib/api';
import { CloseIcon, LockIcon } from './Icons';

export type PinModalMode = 'setup' | 'change' | 'verify';

interface PinModalProps {
  mode: PinModalMode;
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  onClose: () => void;
  onSuccess: (pin: string) => void | Promise<void>;
}

export const PinModal: React.FC<PinModalProps> = ({
  mode,
  title,
  subtitle,
  confirmLabel,
  onClose,
  onSuccess,
}) => {
  const [currentPin, setCurrentPin] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetSent, setResetSent] = useState<string | null>(null);

  const handleForgotPin = async () => {
    setError(null);
    setResetSent(null);
    setResetBusy(true);
    try {
      const res = await api.requestPinReset();
      setResetSent(`Reset link sent to ${res.maskedEmail}. Check your inbox (valid 20 min).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset email.');
    } finally {
      setResetBusy(false);
    }
  };

  const sanitize = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  const heading =
    title ||
    (mode === 'setup'
      ? 'Create Chat Lock PIN'
      : mode === 'change'
        ? 'Change Chat Lock PIN'
        : 'Enter Chat Lock PIN');

  const desc =
    subtitle ||
    (mode === 'setup'
      ? 'Choose a 4–6 digit PIN used to lock any chat just for you. Others in the chat are not affected.'
      : mode === 'change'
        ? 'Update your personal PIN for all chats you have locked.'
        : 'Confirm your personal 4–6 digit Chat Lock PIN to continue.');

  const submitLabel =
    confirmLabel ||
    (mode === 'setup' ? 'Save PIN' : mode === 'change' ? 'Update PIN' : 'Unlock');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'setup') {
      if (!/^\d{4,6}$/.test(pin)) {
        setError('PIN must be 4 to 6 digits.');
        return;
      }
      if (pin !== confirmPin) {
        setError('PINs do not match.');
        return;
      }
      setBusy(true);
      try {
        await api.setupPin(pin);
        await onSuccess(pin);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save PIN.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (mode === 'change') {
      if (!/^\d{4,6}$/.test(currentPin)) {
        setError('Enter your current 4–6 digit PIN.');
        return;
      }
      if (!/^\d{4,6}$/.test(pin)) {
        setError('New PIN must be 4 to 6 digits.');
        return;
      }
      if (pin !== confirmPin) {
        setError('New PINs do not match.');
        return;
      }
      setBusy(true);
      try {
        await api.changePin(currentPin, pin);
        await onSuccess(pin);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update PIN.');
      } finally {
        setBusy(false);
      }
      return;
    }

    // verify mode
    if (!/^\d{4,6}$/.test(pin)) {
      setError('Enter your 4–6 digit PIN.');
      return;
    }
    setBusy(true);
    try {
      await api.verifyPin(pin);
      await onSuccess(pin);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect PIN.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 p-5 space-y-4 safe-bottom"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-10 h-10 rounded-2xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <LockIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold leading-tight">{heading}</h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{desc}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-stone-400 shrink-0">
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'change' && (
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Current PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={6}
                required
                autoFocus
                value={currentPin}
                onChange={(e) => setCurrentPin(sanitize(e.target.value))}
                placeholder="••••"
                className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-center text-xl tracking-[0.5em] font-semibold focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-stone-500 mb-1">
              {mode === 'change' ? 'New PIN (4–6 digits)' : mode === 'setup' ? 'PIN (4–6 digits)' : 'Your PIN'}
            </label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              maxLength={6}
              required
              autoFocus={mode !== 'change'}
              value={pin}
              onChange={(e) => setPin(sanitize(e.target.value))}
              placeholder="••••"
              className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-center text-xl tracking-[0.5em] font-semibold focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>

          {(mode === 'setup' || mode === 'change') && (
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Confirm PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={6}
                required
                value={confirmPin}
                onChange={(e) => setConfirmPin(sanitize(e.target.value))}
                placeholder="••••"
                className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-center text-xl tracking-[0.5em] font-semibold focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-500 px-1">
              {error}
            </p>
          )}

          {resetSent && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 px-1">
              {resetSent}
            </p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 min-h-[44px] rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex-1 min-h-[44px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white text-sm font-semibold"
            >
              {busy ? 'Checking...' : submitLabel}
            </button>
          </div>

          {(mode === 'verify' || mode === 'change') && (
            <button
              type="button"
              disabled={resetBusy}
              onClick={handleForgotPin}
              className="w-full text-center text-xs font-medium text-accent hover:underline pt-1 disabled:opacity-60"
            >
              {resetBusy ? 'Sending reset link...' : 'Forgot PIN? Reset via email'}
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
