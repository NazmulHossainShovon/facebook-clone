"use client";

// Settings, in the order owners need them: the bot on/off switch (saved at once), what the bot knows about the
// shop, delivery and orders, how it talks, the Facebook Page, and deleting the shop. The text fields share one
// Save, in a bar that stays on screen while something is unsaved.

import { useParams, useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { CheckCircle2, ChevronDown } from "lucide-react";
import apiClient from "../../../lib/api-client";
import { Shop, errorMessage, inputClass, labelClass } from "components/pagebot/types";
import { leaveWithoutWarning, setUnsaved, warnOnTabClose } from "components/pagebot/unsaved";
import { askConfirm } from "components/pagebot/ui/dialogs";
import { toast } from "components/pagebot/ui/toast";
import { Button, Card, Notice, PageHeader, Skeleton } from "components/pagebot/ui/primitives";
import AlertsCard from "components/pagebot/live/AlertsCard";
import { usePresence } from "components/pagebot/ui/motion";
import { useLang, useT } from "components/pagebot/i18n";
import { bn } from "components/pagebot/i18n/bn";

function announce(shop: Shop) {
  window.dispatchEvent(new CustomEvent("pagebot:shop-updated", { detail: shop }));
}

/** Keep in step with the server's MIN_BUSINESS_INFO (Home's setup checklist). */
const MIN_BUSINESS_INFO = 40;

/** Topics customers ask about; a tap adds the heading to Business information for the owner to fill in.
 *  The heading goes in in the language on screen, and counts as written in either English or Bangla. */
const INFO_TOPICS: { label: string; heading: string; hint: string }[] = [
  { label: "Payment", heading: "Payment:", hint: "cash on delivery, bKash number, advance outside Dhaka" },
  { label: "Exchange & refund", heading: "Exchange & refund:", hint: "how many days, who pays delivery" },
  { label: "Size guide", heading: "Size guide:", hint: "chest and length for each size" },
  { label: "Opening hours", heading: "We reply:", hint: "e.g. 10am to 10pm every day" },
  { label: "Shop location", heading: "Location:", hint: "online only, or the showroom address" },
];

/** Ready-made ways to talk; "Your own" keeps whatever the owner wrote. The saved tone stays English (the AI reads
 *  it fine), only the button label is translated. */
const TONES = [
  { label: "Warm, says 'apu'", tone: "Warm and polite, like a helpful shop assistant. Call women customers 'apu'. Keep replies short." },
  { label: "Friendly and casual", tone: "Friendly and casual, like chatting with a regular customer. Use simple words and keep replies short." },
  { label: "Formal", tone: "Polite and formal. Address customers respectfully and keep replies short and clear." },
];

/** A hint in the empty Business information box (translated; the English is the key). */
const INFO_EXAMPLE = `Write everything a customer might ask about, for example:
Payment:
- Cash on delivery. Outside Dhaka, ৳120 delivery charge in advance by bKash 017XXXXXXXX.
Exchange & refund:
- Exchange within 3 days if the size doesn't fit. No refunds.`;

/** The fields saved with the Save button, as the server stores them. */
const fieldsOf = (f: Shop) => ({
  name: f.name,
  businessInfo: f.businessInfo,
  tone: f.tone,
  deliveryChargeInsideDhaka: Math.round(Number(f.deliveryChargeInsideDhaka) || 0),
  deliveryChargeOutsideDhaka: Math.round(Number(f.deliveryChargeOutsideDhaka) || 0),
  deliveryTimeInfo: f.deliveryTimeInfo,
  maxQuantityPerItem: Math.min(1000, Math.max(1, Math.floor(Number(f.maxQuantityPerItem) || 10))),
});

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card>
      {/* scroll-mt: a link to the section stops below the phone's top bar */}
      <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-20 space-y-4">
        <div>
          <h2 id={`${id}-title`} className="text-lg font-semibold">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-gray-600">{description}</p> : null}
        </div>
        {children}
      </section>
    </Card>
  );
}

export default function ShopSettings() {
  const t = useT();
  const { lang } = useLang();
  const locale = lang === "bn" ? "bn-BD-u-nu-latn" : undefined;
  const { shopId } = useParams<{ shopId: string }>();
  const router = useRouter();
  const [shop, setShop] = useState<Shop | null>(null);
  const [form, setForm] = useState<Shop | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");

  const [pageId, setPageId] = useState("");
  const [pageToken, setPageToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [openingFacebook, setOpeningFacebook] = useState(false);

  // Leaving with unsaved changes asks first: a menu link, closing or reloading the tab
  // (not when we send the owner to Facebook, which saves first)
  useEffect(() => {
    warnOnTabClose();
    return () => setUnsaved("shop-settings", false);
  }, []);

  useEffect(() => {
    apiClient
      .get(`/api/pagebot/shops/${shopId}`)
      .then((res) => {
        setShop(res.data);
        setForm(res.data);
        if (res.data.fbTokenError) setPageId(res.data.fbPageId || "");
      })
      .catch((e) => setError(errorMessage(e)));
  }, [shopId]);

  // Opened from a link to one section (Home's checklist: /settings#details): go there once it is drawn
  const loaded = Boolean(shop);
  useEffect(() => {
    if (loaded && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [loaded]);

  // Only the fields the owner changed are sent, with what they were when this page loaded them. A tab
  // opened earlier then can't undo edits made meanwhile on another device.
  const now = form ? fieldsOf(form) : null;
  const before = shop ? fieldsOf(shop) : null;
  const changed = now && before ? (Object.keys(now) as (keyof typeof now)[]).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(before[k])) : [];
  const unsaved = changed.length > 0;
  const saveBar = usePresence(unsaved);
  useEffect(() => setUnsaved("shop-settings", unsaved), [unsaved]);

  if (!form || !shop || !now || !before) {
    return error ? <Notice tone="error">{error}</Notice> : <Skeleton rows={3} className="h-40" />;
  }

  const update = <K extends keyof Shop>(key: K, value: Shop[K]) => setForm({ ...form, [key]: value });

  /** Saves the form. Returns false (with the error shown) when the server refused it. */
  const saveForm = async (): Promise<boolean> => {
    if (!unsaved) return true;
    setSaving(true);
    setError("");
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}`, {
        ...Object.fromEntries(changed.map((k) => [k, now[k]])),
        previous: Object.fromEntries(changed.map((k) => [k, before[k]])),
      });
      setShop(res.data);
      setForm(res.data);
      announce(res.data);
      return true;
    } catch (err: any) {
      const fresh: Shop | undefined = err?.response?.status === 409 ? err.response.data?.shop : undefined;
      if (fresh) {
        // Changed elsewhere meanwhile: keep the owner's typing, but compare with the newest values now,
        // so a second Save overwrites knowingly
        setShop(fresh);
        setForm((f) => (f ? { ...f, botEnabled: fresh.botEnabled } : f));
        announce(fresh);
      }
      setError(t("Not saved: {error}", { error: errorMessage(err) }));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (await saveForm()) toast(t("Settings saved"));
  };

  // The bot switch saves at once (a switch that waits for Save looks broken), without touching unsaved typing
  const setBot = async (on: boolean) => {
    if (
      !on &&
      !(await askConfirm({
        title: t("Turn the bot off?"),
        body: t("It stops answering customers on Messenger. Their messages still arrive here in the Inbox, for you to answer."),
        confirmLabel: t("Turn off"),
        danger: true,
      }))
    )
      return;
    setSwitching(true);
    setError("");
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}`, { botEnabled: on, previous: { botEnabled: shop.botEnabled } });
      setShop(res.data);
      setForm((f) => (f ? { ...f, botEnabled: res.data.botEnabled } : f));
      announce(res.data);
      toast(on ? t("The bot is answering customers") : t("The bot is off"));
    } catch (err: any) {
      const fresh: Shop | undefined = err?.response?.status === 409 ? err.response.data?.shop : undefined;
      if (fresh) {
        setShop(fresh);
        setForm((f) => (f ? { ...f, botEnabled: fresh.botEnabled } : f));
        announce(fresh);
      }
      setError(errorMessage(err));
    } finally {
      setSwitching(false);
    }
  };

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setError("");
    try {
      const res = await apiClient.post(`/api/pagebot/shops/${shopId}/facebook`, { pageId: pageId.trim(), pageAccessToken: pageToken.trim() });
      setShop(res.data);
      setForm({ ...form, fbPageId: res.data.fbPageId, fbPageName: res.data.fbPageName });
      announce(res.data);
      setPageToken("");
      toast(t("Connected to “{page}”", { page: res.data.fbPageName }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  // Connect with Facebook: go to Facebook's login dialog; it comes back to /pagebot/facebook-callback
  const connectWithFacebook = async () => {
    setOpeningFacebook(true);
    setError("");
    // Going to Facebook leaves this page: save first so unsaved changes aren't lost
    if (unsaved && !(await saveForm())) {
      setOpeningFacebook(false);
      return;
    }
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/facebook/login`);
      sessionStorage.setItem("pagebot:fb-login-shop", shopId);
      leaveWithoutWarning();
      window.location.href = res.data.url;
    } catch (err) {
      setError(errorMessage(err));
      setOpeningFacebook(false);
    }
  };

  const facebookButton = (label: string, variant: "primary" | "secondary" = "primary") => (
    <Button type="button" variant={variant} onClick={connectWithFacebook} disabled={openingFacebook}>
      {openingFacebook ? t("Opening Facebook…") : label}
    </Button>
  );

  const disconnect = async () => {
    if (
      !(await askConfirm({
        title: t("Disconnect this Facebook Page?"),
        body: t("The bot stops answering on it. Chats and orders stay here, and you can connect it again later."),
        confirmLabel: t("Disconnect"),
        danger: true,
      }))
    )
      return;
    try {
      const res = await apiClient.delete(`/api/pagebot/shops/${shopId}/facebook`);
      setShop(res.data);
      announce(res.data);
      toast(t("Facebook Page disconnected"));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const removeShop = async () => {
    if (
      !(await askConfirm({
        title: t("Delete “{name}”?", { name: shop.name }),
        body: t("All its products, chats and orders are deleted, and the bot stops answering on its Page. This can't be undone."),
        confirmLabel: t("Delete shop"),
        danger: true,
      }))
    )
      return;
    try {
      await apiClient.delete(`/api/pagebot/shops/${shopId}`);
      leaveWithoutWarning();
      router.push("/pagebot?all=1");
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const addTopic = (heading: string) => {
    const info = form.businessInfo.trimEnd();
    update("businessInfo", `${info}${info ? "\n\n" : ""}${heading}\n- `);
    // Put the cursor at the end, ready to type
    requestAnimationFrame(() => {
      const box = document.getElementById("shop-info") as HTMLTextAreaElement | null;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      box.scrollTop = box.scrollHeight;
    });
  };

  const webhookUrl = `${process.env.NEXT_PUBLIC_API_URL || "https://YOUR-PUBLIC-BACKEND"}/api/pagebot/webhook`;
  const infoLength = form.businessInfo.trim().length;
  const infoLower = form.businessInfo.toLowerCase();
  const missingTopics = INFO_TOPICS.filter(
    (topic) => ![topic.heading, bn[topic.heading] ?? topic.heading].some((h) => infoLower.includes(h.slice(0, -1).toLowerCase())),
  );
  const toneChoice = TONES.find((choice) => choice.tone === form.tone.trim());
  const pageWorking = Boolean(shop.fbPageId && !shop.fbTokenError);

  return (
    <div className="mx-auto max-w-3xl pb-4">
      <PageHeader title={t("Settings")} description={t("Everything the bot knows about your shop comes from here and Products.")} />

      {error ? <Notice tone="error" className="mb-4">{error}</Notice> : null}

      <div className="space-y-4">
        {/* ---------------- The bot on / off ---------------- */}
        <Card className="p-4 md:p-5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">{t("Bot answers customers")}</h2>
              <p className="mt-0.5 text-sm text-gray-600">
                {shop.botEnabled
                  ? pageWorking
                    ? t("On: it answers Messenger chats on “{page}”.", { page: shop.fbPageName ?? "" })
                    : t("On, but no working Facebook Page is connected yet (see below).")
                  : t("Off: customers' messages wait in the Inbox for you.")}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={shop.botEnabled}
              aria-label={t("Bot answers customers")}
              disabled={switching}
              onClick={() => void setBot(!shop.botEnabled)}
              className={`relative inline-flex h-8 w-14 flex-none items-center rounded-full transition-colors disabled:opacity-50 ${shop.botEnabled ? "bg-green-600" : "bg-gray-300"}`}
            >
              <span className={`inline-block h-7 w-7 rounded-full bg-white shadow transition-transform ${shop.botEnabled ? "translate-x-6" : "translate-x-0.5"}`} />
            </button>
          </div>
        </Card>

        {/* ---------------- Text fields: one Save ---------------- */}
        <form onSubmit={save} className="space-y-4">
          {/* Locked while saving, so typing on a slow connection isn't overwritten when the save comes back */}
          <fieldset disabled={saving} className="space-y-4">
            <Section id="details" title={t("About your shop")} description={t("The bot only states facts written here or in Products. Anything else goes to you.")}>
              <div>
                <label htmlFor="shop-name" className={labelClass}>{t("Shop name")}</label>
                <input id="shop-name" className={inputClass} value={form.name} onChange={(e) => update("name", e.target.value)} />
              </div>
              <div>
                <label htmlFor="shop-info" className={labelClass}>{t("Business information")}</label>
                <textarea
                  id="shop-info"
                  className={`${inputClass} h-64`}
                  value={form.businessInfo}
                  onChange={(e) => update("businessInfo", e.target.value)}
                  placeholder={t(INFO_EXAMPLE)}
                />
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                  {infoLength < MIN_BUSINESS_INFO ? (
                    <span className="text-amber-700">{t("Write a little more: the bot needs at least a few lines ({n}/{min}).", { n: infoLength, min: MIN_BUSINESS_INFO })}</span>
                  ) : (
                    <span className="flex items-center gap-1 text-green-700">
                      <CheckCircle2 className="h-4 w-4" aria-hidden /> {t("Good start")}
                    </span>
                  )}
                </div>
                {missingTopics.length ? (
                  <div className="mt-3">
                    <p className="mb-1.5 text-sm text-gray-700">{t("Customers often ask about these. Tap one to add it:")}</p>
                    <div className="flex flex-wrap gap-2">
                      {missingTopics.map((topic) => (
                        <button
                          key={topic.label}
                          type="button"
                          title={t(topic.hint)}
                          onClick={() => addTopic(t(topic.heading))}
                          className="min-h-9 rounded-full border border-dashed border-gray-300 px-3 text-sm text-gray-700 hover:bg-gray-50"
                        >
                          + {t(topic.label)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </Section>

            <Section id="delivery" title={t("Delivery and orders")}>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="shop-inside" className={labelClass}>{t("Delivery charge inside Dhaka (৳)")}</label>
                  <input id="shop-inside" className={inputClass} type="number" inputMode="numeric" min={0} step={1} value={form.deliveryChargeInsideDhaka} onChange={(e) => update("deliveryChargeInsideDhaka", Number(e.target.value))} />
                </div>
                <div>
                  <label htmlFor="shop-outside" className={labelClass}>{t("Delivery charge outside Dhaka (৳)")}</label>
                  <input id="shop-outside" className={inputClass} type="number" inputMode="numeric" min={0} step={1} value={form.deliveryChargeOutsideDhaka} onChange={(e) => update("deliveryChargeOutsideDhaka", Number(e.target.value))} />
                </div>
              </div>
              <div>
                <label htmlFor="shop-delivery-time" className={labelClass}>{t("Delivery time")}</label>
                <input id="shop-delivery-time" className={inputClass} value={form.deliveryTimeInfo} onChange={(e) => update("deliveryTimeInfo", e.target.value)} placeholder={t("Inside Dhaka 1–2 days, outside Dhaka 3–5 days")} />
              </div>
              <div>
                <label htmlFor="shop-max-qty" className={labelClass}>{t("Most pieces of one item per order")}</label>
                <input
                  id="shop-max-qty"
                  className={`${inputClass} !w-32`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={1000}
                  value={form.maxQuantityPerItem ?? 10}
                  onChange={(e) => update("maxQuantityPerItem", e.target.value === "" ? undefined : Number(e.target.value))}
                />
                <p className="mt-1 text-sm text-gray-500">{t("Bigger orders are passed to you instead of being placed by the bot, so one customer can't hold all your stock.")}</p>
              </div>
            </Section>

            <Section id="tone" title={t("How the bot talks")}>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("Ready-made styles")}>
                {TONES.map((choice) => {
                  const picked = toneChoice?.tone === choice.tone;
                  return (
                    <button
                      key={choice.label}
                      type="button"
                      role="radio"
                      aria-checked={picked}
                      onClick={() => update("tone", choice.tone)}
                      className={`min-h-10 rounded-full border px-4 text-sm font-medium ${picked ? "border-blue-600 bg-blue-50 text-blue-800" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"}`}
                    >
                      {t(choice.label)}
                    </button>
                  );
                })}
                <span className={`flex min-h-10 items-center rounded-full border px-4 text-sm font-medium ${toneChoice ? "border-transparent text-gray-500" : "border-blue-600 bg-blue-50 text-blue-800"}`}>
                  {t("Your own")}
                </span>
              </div>
              <div>
                <label htmlFor="shop-tone" className={labelClass}>{t("In your words")}</label>
                <textarea id="shop-tone" className={`${inputClass} h-24`} value={form.tone} onChange={(e) => update("tone", e.target.value)} placeholder={t("Warm and polite. Call women customers 'apu'. Keep replies short.")} />
              </div>
            </Section>
          </fieldset>

          {/* Stays on screen while something is unsaved: above the phone's tab bar, at the bottom on laptops */}
          {saveBar.mounted ? (
            <div data-state={saveBar.state} className="pb-bar sticky bottom-20 z-20 flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-3 shadow-lg md:bottom-4">
              <span className="text-sm text-gray-700">{t("You have unsaved changes.")}</span>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" disabled={saving} onClick={() => setForm({ ...shop })}>
                  {t("Undo")}
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? t("Saving…") : t("Save")}
                </Button>
              </div>
            </div>
          ) : null}
        </form>

        <AlertsCard />

        {/* ---------------- Facebook connection ---------------- */}
        <Section id="facebook" title={t("Facebook Page")}>
          {shop.fbTokenError ? (
            <Notice tone="error">
              <strong>{t("The bot can't reply on “{page}” any more.", { page: shop.fbPageName ?? "" })}</strong>{" "}
              {shop.fbTokenErrorAt
                ? t("Facebook stopped accepting this Page's access on {date}.", { date: new Date(shop.fbTokenErrorAt).toLocaleString(locale) })
                : t("Facebook stopped accepting this Page's access.")}{" "}
              {t(
                "This happens when the Page admin changes their Facebook password, loses their role on the Page, or removes the app. Customer messages are still saved in the Inbox for 7 days. Someone who manages the Page can also connect it to another PageBot shop now. Connect it again below.",
              )}
              <span className="mt-1 block text-xs opacity-80">{shop.fbTokenError}</span>
            </Notice>
          ) : null}
          {!shop.fbPageId && shop.fbPageLostReason ? (
            <Notice tone="warning">
              <strong>{t("This shop no longer has its Facebook Page.")}</strong> {shop.fbPageLostReason}
              {shop.fbPageLostAt ? ` (${new Date(shop.fbPageLostAt).toLocaleString(locale)})` : ""} {t("Your chats and orders are still here.")}
            </Notice>
          ) : null}
          {pageWorking ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2 className="h-6 w-6 flex-none text-green-600" aria-hidden />
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <div className="font-medium">{shop.fbPageName}</div>
                  <div className="text-sm text-gray-500">
                    {shop.fbConnectedAt ? t("Connected on {date}", { date: new Date(shop.fbConnectedAt).toLocaleDateString(locale) }) : t("Connected")}
                  </div>
                </div>
              </div>
              <div className="flex gap-2">
                {facebookButton(t("Switch Page"), "secondary")}
                <Button type="button" variant="secondary" onClick={disconnect}>
                  {t("Disconnect")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-gray-600">{t("Log in with the Facebook account that manages your Page, choose the Page, and the bot starts answering its Messenger chats.")}</p>
              {facebookButton(shop.fbTokenError ? t("Connect again with Facebook") : t("Connect with Facebook"))}
            </div>
          )}

          <details className="pb-details group rounded-lg bg-gray-50 text-sm">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 text-gray-600">
              {t("Developer details")}
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="space-y-3 px-3 pb-3 text-gray-600">
              <p>
                {t("Webhook URL for the Meta app dashboard (must be public HTTPS, e.g. through a Cloudflare Tunnel or ngrok):")}
                <code className="mt-1 block break-all text-gray-800">{webhookUrl}</code>
              </p>
              <p>{t("Until the Meta app passes App Review, only people with a role on the app (admins, developers, testers) get AI replies. Other customers' messages just land in the normal Page inbox.")}</p>
              {!pageWorking ? (
                <form onSubmit={connect} className="space-y-3 border-t border-gray-200 pt-3">
                  <p>{t("For testing: paste the Page ID and a Page access token from your Meta app (see the README).")}</p>
                  <div>
                    <label htmlFor="page-id" className={labelClass}>{t("Page ID")}</label>
                    <input id="page-id" className={inputClass} value={pageId} onChange={(e) => setPageId(e.target.value)} placeholder={t("e.g. {id}", { id: "102938475610293" })} />
                  </div>
                  <div>
                    <label htmlFor="page-token" className={labelClass}>{t("Page access token")}</label>
                    <input id="page-token" className={inputClass} type="password" autoComplete="off" value={pageToken} onChange={(e) => setPageToken(e.target.value)} placeholder="EAAB…" />
                  </div>
                  <Button type="submit" variant="secondary" disabled={connecting || !pageId.trim() || !pageToken.trim()}>
                    {connecting ? t("Connecting…") : t("Connect Page")}
                  </Button>
                </form>
              ) : null}
            </div>
          </details>
        </Section>

        {/* ---------------- Delete ---------------- */}
        <Card className="border-red-200 p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-red-700">{t("Delete this shop")}</h2>
              <p className="mt-0.5 text-sm text-gray-600">{t("Deletes its products, chats and orders. This can't be undone.")}</p>
            </div>
            <Button type="button" variant="danger" onClick={removeShop}>
              {t("Delete shop")}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
