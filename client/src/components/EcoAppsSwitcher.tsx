import React, { useEffect, useRef, useState } from 'react';
import { api, EcoLauncherApp } from '../lib/api';

export const FALLBACK_ECO_APPS: EcoLauncherApp[] = [
  {
    app_key: 'spent',
    display_name: 'Spent App',
    description: 'Expenses, wallets & bill splitting',
    logo_url: 'https://apptiva.in/transparent_logo.png',
    app_url: 'https://apptiva.in',
    icon_key: 'wallet',
  },
  {
    app_key: 'duo',
    display_name: 'Duo',
    description: 'Private two-person chat app',
    logo_url: null,
    app_url: 'https://duo.apptiva.in',
    icon_key: 'chat',
  },
  {
    app_key: 'mcp-hub',
    display_name: 'MCP Hub',
    description: 'Daily brief, tasks & AI MCP tools',
    logo_url: null,
    app_url: 'https://mcphub.apptiva.in/brief',
    icon_key: 'hub',
  },
];

function badgeColor(key: string): string {
  if (key === 'wallet') return 'bg-blue-600 text-white';
  if (key === 'chat') return 'bg-violet-600 text-white';
  if (key === 'hub') return 'bg-teal-600 text-white';
  return 'bg-stone-600 text-white';
}

export function EcoAppsGrid({
  apps,
  currentAppKey = 'duo',
  onSelect,
}: {
  apps: EcoLauncherApp[];
  currentAppKey?: string;
  onSelect?: () => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {apps.map((app) => {
        const isCurrent = app.app_key === currentAppKey;
        const inner = (
          <>
            {app.logo_url ? (
              <img
                src={app.logo_url}
                alt={app.display_name}
                className="w-9 h-9 rounded-xl object-contain bg-white p-1 border border-stone-200/70"
              />
            ) : (
              <span
                className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm ${badgeColor(app.icon_key)}`}
              >
                {app.display_name.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="mt-1.5 text-[11px] font-medium truncate w-full text-center">
              {app.display_name}
            </span>
          </>
        );

        if (isCurrent) {
          return (
            <div
              key={app.app_key}
              onClick={onSelect}
              className="flex flex-col items-center p-2 rounded-xl border border-accent/60 bg-accent/10 cursor-default"
            >
              {inner}
            </div>
          );
        }

        return (
          <a
            key={app.app_key}
            href={app.app_url}
            onClick={onSelect}
            className="flex flex-col items-center p-2 rounded-xl border border-stone-200/60 dark:border-white/10 hover:bg-stone-100 dark:hover:bg-white/10 transition-colors"
          >
            {inner}
          </a>
        );
      })}
    </div>
  );
}

export function EcoAppsSwitcher({ currentAppKey = 'duo' }: { currentAppKey?: string }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<EcoLauncherApp[]>(FALLBACK_ECO_APPS);
  const [loaded, setLoaded] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || loaded) return;
    let active = true;
    api
      .getEcoApps()
      .then((res) => {
        if (active && Array.isArray(res.apps) && res.apps.length > 0) {
          setApps(res.apps);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [open, loaded]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Apptiva ecosystem apps"
        title="Apptiva Apps"
        className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
      >
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="5" r="2" />
          <circle cx="12" cy="5" r="2" />
          <circle cx="19" cy="5" r="2" />
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
          <circle cx="5" cy="19" r="2" />
          <circle cx="12" cy="19" r="2" />
          <circle cx="19" cy="19" r="2" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-[#1E182B] border border-stone-200 dark:border-white/15 shadow-2xl p-3 z-50">
          <div className="flex items-center justify-between mb-2.5 px-1">
            <span className="text-xs font-semibold">Apptiva Apps</span>
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent">
              Single Login
            </span>
          </div>
          <EcoAppsGrid apps={apps} currentAppKey={currentAppKey} onSelect={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
