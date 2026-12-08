'use client';

import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { Bell, CheckCircle2, Globe, Monitor, Moon, Sun } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useApp } from '@/lib/providers';
import type { Language } from '@/lib/i18n';
import {
  getNotificationPrefs,
  setNotificationPrefs,
  subscribeToPush,
  updatePushPreferences,
} from '@/lib/notifications';
import { Switch } from '@/components/ui/switch';
import { LanguageSwitcher } from '@/components/language-switcher';
import { CustomerSubpageShell } from '@/components/profile/customer-subpage-shell';
import { cn } from '@/lib/utils';

const THEME_OPTIONS = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
] as const;

const FEATURED_LANGUAGES: Array<{ code: Language; short: string; label: string; native: string }> = [
  { code: 'en', short: 'EN', label: 'English', native: 'English' },
  { code: 'te', short: 'TE', label: 'Telugu', native: 'తెలుగు' },
  { code: 'hi', short: 'HI', label: 'Hindi', native: 'हिन्दी' },
  { code: 'ta', short: 'TA', label: 'Tamil', native: 'தமிழ்' },
];

export function CustomerPreferencesClient() {
  const { customer, updateCustomerProfile } = useAuth();
  const { lang, setLang } = useApp();
  const { theme, setTheme } = useTheme();

  const [mounted, setMounted] = useState(false);
  const [notifPrefs, setNotifState] = useState({ in_stock: true, price_drop: true, nearby: true });
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
    setNotifState(getNotificationPrefs());
  }, []);

  const handleThemeChange = (nextTheme: string) => {
    setTheme(nextTheme);
    setSavedMessage(`Theme preference updated to ${nextTheme}.`);
  };

  const handleLanguageChange = async (code: Language, label: string) => {
    setLang(code);
    if (customer) {
      await updateCustomerProfile({
        preferences: { ...(customer.preferences || {}), language: code },
      });
    }
    setSavedMessage(`Language updated to ${label}.`);
  };

  const handleToggleNotification = async (
    key: 'in_stock' | 'price_drop' | 'nearby',
    value: boolean
  ) => {
    const next = { ...notifPrefs, [key]: value };
    setNotifState(next);
    setNotificationPrefs(next);
    if (value) {
      const pushRes = await subscribeToPush(customer?.pin_code || undefined, [], 'customer');
      if (!pushRes.subscribed && pushRes.error) {
        setSavedMessage(pushRes.error);
      }
    }
    await updatePushPreferences(next, customer?.pin_code || undefined, 'customer');
    if (customer) {
      await updateCustomerProfile({
        preferences: {
          ...(customer.preferences || {}),
          notifications: next.in_stock || next.price_drop || next.nearby,
          in_stock_alerts: next.in_stock,
          price_drop_alerts: next.price_drop,
          nearby_alerts: next.nearby,
        },
      });
    }
    if (value || !next.in_stock && !next.price_drop && !next.nearby) {
      setSavedMessage('Notification preferences saved.');
    }
  };

  return (
    <CustomerSubpageShell
      title="App Preferences"
      subtitle="Customize theme mode, display language, and store alert notifications."
      redirectPath="/customer/preferences"
    >
      {customer && (
        <div className="space-y-4">
          {savedMessage && (
            <div className="flex items-center gap-2 rounded-2xl border border-border bg-muted/50 p-3.5 text-xs text-foreground">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{savedMessage}</span>
            </div>
          )}

          {/* Theme Selector */}
          <div className="rounded-2xl border border-border bg-card p-5 space-y-3 shadow-sm">
            <div className="space-y-0.5">
              <h2 className="text-sm font-bold text-foreground">Appearance Theme</h2>
              <p className="text-xs text-muted-foreground">Choose Light, Dark, or match your device setting.</p>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {THEME_OPTIONS.map((opt) => {
                const IconComp = opt.icon;
                const active = mounted && theme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleThemeChange(opt.id)}
                    className={cn(
                      'flex flex-col items-center justify-center gap-1.5 rounded-xl border p-3 text-xs font-semibold transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                    )}
                  >
                    <IconComp className="h-4 w-4" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Language Switcher */}
          <div className="rounded-2xl border border-border bg-card p-5 space-y-3 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Globe className="h-4 w-4 text-primary" /> Language
                </h2>
                <p className="text-xs text-muted-foreground">Select EN, TE, HI, TA or another supported language.</p>
              </div>
              <LanguageSwitcher className="h-8 border-border bg-muted/40 text-foreground hover:bg-muted" />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {FEATURED_LANGUAGES.map((item) => {
                const active = lang === item.code;
                return (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => handleLanguageChange(item.code, item.label)}
                    className={cn(
                      'flex flex-col items-start rounded-xl border p-3 text-left transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                    )}
                  >
                    <span className="text-[10px] font-bold opacity-75">{item.short}</span>
                    <span className="text-xs font-bold mt-0.5">{item.native}</span>
                    <span className="text-[10px] opacity-75">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Notifications Toggles */}
          <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden shadow-sm">
            <div className="p-4 flex items-center gap-2">
              <Bell className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-bold text-foreground">Notifications</h2>
            </div>

            <div className="flex items-center justify-between gap-4 p-4">
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-foreground">In-Stock Alerts</p>
                <p className="text-[11px] text-muted-foreground">Notify when watched products restock locally.</p>
              </div>
              <Switch
                checked={notifPrefs.in_stock}
                onCheckedChange={(v) => handleToggleNotification('in_stock', v)}
              />
            </div>

            <div className="flex items-center justify-between gap-4 p-4">
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-foreground">Price Drop Alerts</p>
                <p className="text-[11px] text-muted-foreground">Get alerted when saved dealers lower offers.</p>
              </div>
              <Switch
                checked={notifPrefs.price_drop}
                onCheckedChange={(v) => handleToggleNotification('price_drop', v)}
              />
            </div>

            <div className="flex items-center justify-between gap-4 p-4">
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-foreground">Nearby Store Updates</p>
                <p className="text-[11px] text-muted-foreground">New verified shops & replies in your PIN area.</p>
              </div>
              <Switch
                checked={notifPrefs.nearby}
                onCheckedChange={(v) => handleToggleNotification('nearby', v)}
              />
            </div>
          </div>
        </div>
      )}
    </CustomerSubpageShell>
  );
}
