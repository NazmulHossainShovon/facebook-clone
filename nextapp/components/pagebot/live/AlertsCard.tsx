"use client";

// Settings → "Alerts on this device": sound and desktop/phone notifications for new orders and chats that
// need the owner. Kept per device (localStorage), because one owner may use a phone and the shop's laptop.

import { useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { AlertSettings, readAlertSettings, writeAlertSettings } from "./alertSettings";
import { chime, useShopLive } from "./ShopLive";
import { useT } from "../i18n";
import { Button, Card } from "../ui/primitives";

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-7 w-12 flex-none items-center rounded-full transition-colors disabled:opacity-50 ${on ? "bg-green-600" : "bg-gray-300"}`}
    >
      <span className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

export default function AlertsCard() {
  const t = useT();
  const { connected } = useShopLive();
  const [settings, setSettings] = useState<AlertSettings>({ sound: true, notify: true });
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");

  useEffect(() => {
    setSettings(readAlertSettings());
    setPermission("Notification" in window ? Notification.permission : "unsupported");
  }, []);

  const change = (next: AlertSettings) => {
    setSettings(next);
    writeAlertSettings(next);
  };

  const askPermission = async () => {
    if (!("Notification" in window)) return;
    const answer = await Notification.requestPermission();
    setPermission(answer);
    if (answer === "granted") change({ ...settings, notify: true });
  };

  const test = () => {
    if (settings.notify && permission === "granted") {
      try {
        new Notification(t("New order #{code}", { code: "TEST" }), { body: t("This is how alerts look."), icon: "/favicon.ico" });
      } catch {
        // phone browsers that only notify from a service worker
      }
    }
    if (settings.sound) chime();
  };

  return (
    <Card>
      <section aria-labelledby="alerts-title" id="alerts" className="scroll-mt-20 space-y-4">
        <div className="flex items-start gap-3">
          <BellRing className="mt-0.5 h-5 w-5 flex-none text-gray-500" aria-hidden />
          <div>
            <h2 id="alerts-title" className="text-lg font-semibold">{t("Alerts on this device")}</h2>
            <p className="mt-0.5 text-sm text-gray-600">
              {t("When a new order comes in or a chat needs you, while PageBot is open in a tab (even in the background).")}
            </p>
            <p className={`mt-1 text-sm ${connected ? "text-green-700" : "text-gray-500"}`}>
              {connected ? t("● Live: updates arrive the moment they happen.") : t("Connecting for live updates… (until then, the page checks every 30 seconds)")}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span>{t("Play a sound")}</span>
          <Switch label={t("Play a sound")} on={settings.sound} onChange={(sound) => change({ ...settings, sound })} />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div>{t("Show a notification")}</div>
            <div className="text-sm text-gray-500">
              {permission === "unsupported"
                ? t("This browser can't show notifications.")
                : permission === "denied"
                  ? t("Blocked in this browser. Allow notifications for this site in the browser's settings.")
                  : permission === "default"
                    ? t("The browser will ask you to allow it.")
                    : t("Shown when you're on another tab or app.")}
            </div>
          </div>
          {permission === "default" ? (
            <Button variant="secondary" size="sm" onClick={askPermission}>{t("Allow")}</Button>
          ) : (
            <Switch label={t("Show a notification")} on={settings.notify && permission === "granted"} disabled={permission !== "granted"} onChange={(notify) => change({ ...settings, notify })} />
          )}
        </div>

        <Button variant="secondary" size="sm" onClick={test} disabled={!settings.sound && !(settings.notify && permission === "granted")}>
          {t("Try an alert")}
        </Button>
      </section>
    </Card>
  );
}
