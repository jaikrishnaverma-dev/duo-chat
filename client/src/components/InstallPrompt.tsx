import React, { useEffect, useState } from 'react';
import { CloseIcon, ShareIcon } from './Icons';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'duo_install_dismissed';

export const InstallPrompt: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');

  useEffect(() => {
    if (dismissed) return;

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    if (isStandalone) return;

    const ua = window.navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) && !('MSStream' in window);
    if (isIOS) {
      setShowIosGuide(true);
      return;
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, [dismissed]);

  if (dismissed || (!deferredPrompt && !showIosGuide)) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  };

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const res = await deferredPrompt.userChoice;
    if (res.outcome === 'accepted') {
      dismiss();
    }
    setDeferredPrompt(null);
  };

  return (
    <div className="mx-3 mt-2 px-3.5 py-2.5 rounded-2xl bg-accent/12 border border-accent/30 flex items-center justify-between gap-3 text-xs">
      <div className="min-w-0">
        <div className="font-semibold text-stone-900 dark:text-stone-100">
          {showIosGuide ? 'Install Duo for notifications' : 'Install Duo app'}
        </div>
        {showIosGuide ? (
          <p className="text-stone-600 dark:text-stone-300 mt-0.5 flex items-center flex-wrap gap-1">
            <span>On iPhone/iPad (iOS 16.4+), tap</span>
            <ShareIcon className="w-3.5 h-3.5 inline text-accent" />
            <span>then &ldquo;Add to Home Screen&rdquo; to enable push alerts.</span>
          </p>
        ) : (
          <p className="text-stone-600 dark:text-stone-300 mt-0.5">
            Add Duo to your home screen for full-screen chat and push alerts.
          </p>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {deferredPrompt && (
          <button
            type="button"
            onClick={handleInstall}
            className="min-h-[36px] px-3 rounded-xl bg-accent text-white font-medium"
          >
            Install
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss install prompt"
          className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-stone-500 hover:bg-black/5 dark:hover:bg-white/10"
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
