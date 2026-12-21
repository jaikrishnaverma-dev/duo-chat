import React, { useState } from 'react';
import { api } from '../lib/api';
import { LockIcon } from './Icons';

interface ResetPinPageProps {
  token: string;
  onDone: () => void;
}

export const ResetPinPage: React.FC<ResetPinPageProps> = ({ token, onDone }) => {
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneEmail, setDoneEmail] = useState<string | null>(null);

  const sanitize = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{4,6}$/.test(newPin)) {
      setError('New PIN must be 4 to 6 digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setError('PINs do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.confirmPinReset(token, newPin);
      setDoneEmail(res.maskedEmail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This reset link is invalid or expired.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex items-center justify-center px-4 py-8 safe-top safe-bottom bg-surface-light dark:bg-surface-dark">
      <div className="max-w-sm w-full rounded-3xl bg-white dark:bg-[#1E182B] border border-stone-200 dark:border-white/10 shadow-2xl p-6 space-y-5">
        <div className="text-center space-y-2">
          <div className="w-14 h-14 rounded-2xl bg-accent/15 text-accent flex items-center justify-center mx-auto">
            <LockIcon className="w-7 h-7" />
          </div>
          <h1 className="text-xl font-semibold">
            {doneEmail ? 'PIN updated!' : 'Create new Chat Lock PIN'}
          </h1>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {doneEmail
              ? `Your new Chat Lock PIN for ${doneEmail} is active. Use it to unlock or lock your chats.`
              : 'Enter a new 4–6 digit PIN for your locked Duo chats.'}
          </p>
        </div>

        {doneEmail ? (
          <button
            type="button"
            onClick={onDone}
            className="w-full min-h-[46px] rounded-2xl bg-accent hover:bg-accent-hover text-white text-sm font-semibold"
          >
            Back to Duo chats
          </button>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                New PIN (4–6 digits)
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={6}
                required
                autoFocus
                value={newPin}
                onChange={(e) => setNewPin(sanitize(e.target.value))}
                placeholder="••••"
                className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-center text-xl tracking-[0.5em] font-semibold focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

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

            {error && (
              <p role="alert" className="text-xs text-red-500 text-center px-1">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[46px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white text-sm font-semibold"
            >
              {busy ? 'Saving...' : 'Save new PIN'}
            </button>

            <button
              type="button"
              onClick={onDone}
              className="w-full min-h-[40px] rounded-2xl text-xs font-medium text-stone-500 dark:text-stone-400 hover:underline"
            >
              Cancel and return home
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
