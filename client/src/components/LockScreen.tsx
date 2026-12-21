import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  getBiometricCredentialId,
  isBiometricAvailable,
  registerBiometric,
  verifyBiometric,
} from '../lib/biometric';
import { LockIcon } from './Icons';

interface LockScreenProps {
  slug: string;
  roomName: string;
  memberName: string;
  onUnlocked: () => void;
  onBack?: () => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({
  slug,
  roomName,
  memberName,
  onUnlocked,
  onBack,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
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
  const [bioAvailable, setBioAvailable] = useState(false);
  const [hasBioCred, setHasBioCred] = useState(() => Boolean(getBiometricCredentialId(slug)));
  const [offerBioSetup, setOfferBioSetup] = useState(false);
  const autoPromptedRef = useRef(false);

  const handleBiometricUnlock = async () => {
    setError(null);
    setChecking(true);
    try {
      const ok = await verifyBiometric(slug);
      if (ok) {
        onUnlocked();
      } else {
        setError('Fingerprint / Face ID cancelled. Enter your Chat Lock PIN.');
      }
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    isBiometricAvailable().then((avail) => {
      setBioAvailable(avail);
      if (avail && hasBioCred && !autoPromptedRef.current) {
        autoPromptedRef.current = true;
        handleBiometricUnlock();
      }
    });
  }, []);

  const handlePinUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,6}$/.test(pin)) {
      setError('Enter your 4–6 digit PIN.');
      return;
    }
    setError(null);
    setChecking(true);
    try {
      await api.verifyPin(pin);
      setPin('');
      if (bioAvailable && !hasBioCred) {
        setOfferBioSetup(true);
      } else {
        onUnlocked();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect PIN.');
    } finally {
      setChecking(false);
    }
  };

  const handleSetupBiometricAndEnter = async () => {
    setError(null);
    setChecking(true);
    try {
      const res = await registerBiometric(slug, memberName);
      if (res.ok) {
        setHasBioCred(true);
        onUnlocked();
      } else {
        setError(res.error || 'Could not enable fingerprint / Face ID');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chat Lock"
      className="fixed inset-0 z-50 bg-surface-light dark:bg-surface-dark flex items-center justify-center px-4 safe-top safe-bottom"
    >
      <div className="max-w-sm w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 border border-stone-200/80 dark:border-white/10 shadow-xl text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-accent/15 text-accent flex items-center justify-center mx-auto">
          <LockIcon className="w-7 h-7" />
        </div>

        <div>
          <h2 className="text-xl font-semibold">{roomName} is locked</h2>
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
            {offerBioSetup
              ? 'Enable Fingerprint / Face ID for faster unlock next time?'
              : 'Enter your personal Chat Lock PIN or use Fingerprint / Face ID.'}
          </p>
        </div>

        {offerBioSetup ? (
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={checking}
              onClick={handleSetupBiometricAndEnter}
              className="w-full min-h-[48px] rounded-2xl bg-accent hover:bg-accent-hover text-white font-medium transition-colors"
            >
              {checking ? 'Enabling...' : 'Enable Fingerprint / Face ID'}
            </button>
            <button
              type="button"
              onClick={onUnlocked}
              className="w-full min-h-[44px] rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm font-medium"
            >
              Skip for now
            </button>
          </div>
        ) : (
          <>
            {hasBioCred && bioAvailable && (
              <button
                type="button"
                disabled={checking}
                onClick={handleBiometricUnlock}
                className="w-full min-h-[48px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition-colors"
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 0 0 8 11a4 4 0 1 1 8 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0 0 15.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 0 0 8 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
                </svg>
                <span>{checking ? 'Verifying...' : 'Unlock with Fingerprint / Face ID'}</span>
              </button>
            )}

            <form onSubmit={handlePinUnlock} className="space-y-3 text-left">
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={6}
                autoFocus={!(hasBioCred && bioAvailable)}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••"
                aria-label="Chat Lock PIN"
                className="w-full min-h-[48px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-center text-xl tracking-[0.5em] font-semibold border border-transparent focus:border-accent focus:outline-none"
              />
              {error && (
                <p role="alert" className="text-xs text-red-500 px-1 text-center">
                  {error}
                </p>
              )}
              {resetSent && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 px-1 text-center">
                  {resetSent}
                </p>
              )}
              <button
                type="submit"
                disabled={checking || pin.length < 4}
                className={`w-full min-h-[46px] rounded-2xl font-medium transition-colors ${
                  hasBioCred && bioAvailable
                    ? 'bg-stone-200 dark:bg-surface-elevated hover:bg-stone-300 dark:hover:bg-white/10'
                    : 'bg-accent hover:bg-accent-hover text-white'
                } disabled:opacity-50`}
              >
                {checking ? 'Checking...' : 'Unlock with PIN'}
              </button>
              <button
                type="button"
                disabled={resetBusy}
                onClick={handleForgotPin}
                className="w-full text-center text-xs font-medium text-accent hover:underline pt-1 disabled:opacity-60"
              >
                {resetBusy ? 'Sending reset link...' : 'Forgot PIN? Reset via email'}
              </button>
            </form>

            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="text-xs font-medium text-stone-500 dark:text-stone-400 hover:underline pt-1"
              >
                Back to chats
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
