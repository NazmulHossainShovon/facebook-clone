"use client";

import { useParams, useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import apiClient from "../../../lib/api-client";
import {
  Shop,
  errorMessage,
  inputClass,
  labelClass,
  primaryButton,
  secondaryButton,
} from "components/pagebot/types";
import { leaveWithoutWarning, setUnsaved, warnOnTabClose } from "components/pagebot/unsaved";
import { askConfirm } from "components/pagebot/ui/dialogs";
import { toast } from "components/pagebot/ui/toast";

function announce(shop: Shop) {
  window.dispatchEvent(new CustomEvent("pagebot:shop-updated", { detail: shop }));
}

export default function ShopSettings() {
  const { shopId } = useParams<{ shopId: string }>();
  const router = useRouter();
  const [shop, setShop] = useState<Shop | null>(null);
  const [form, setForm] = useState<Shop | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [pageId, setPageId] = useState("");
  const [pageToken, setPageToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [openingFacebook, setOpeningFacebook] = useState(false);

  // Leaving with unsaved Business details asks first: a sidebar link, closing or reloading the tab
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
      .catch((e) => setNotice({ kind: "error", text: errorMessage(e) }));
  }, [shopId]);

  if (!form || !shop) {
    return <div className="text-sm text-gray-500">{notice?.text || "Loading…"}</div>;
  }

  const update = <K extends keyof Shop>(key: K, value: Shop[K]) => setForm({ ...form, [key]: value });

  /** The Business details as the server would store them. */
  const fieldsOf = (f: Shop) => ({
    name: f.name,
    businessInfo: f.businessInfo,
    tone: f.tone,
    deliveryChargeInsideDhaka: Number(f.deliveryChargeInsideDhaka) || 0,
    deliveryChargeOutsideDhaka: Number(f.deliveryChargeOutsideDhaka) || 0,
    deliveryTimeInfo: f.deliveryTimeInfo,
    botEnabled: f.botEnabled,
    maxQuantityPerItem: Math.min(1000, Math.max(1, Math.floor(Number(f.maxQuantityPerItem) || 10))),
  });
  // Only the fields the owner changed are sent, with what they were when this page loaded them. A tab
  // opened earlier then can't turn the bot back on or undo edits made meanwhile on another device.
  const now = fieldsOf(form);
  const before = fieldsOf(shop);
  const changed = (Object.keys(now) as (keyof typeof now)[]).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(before[k]));
  const unsaved = changed.length > 0;
  setUnsaved("shop-settings", unsaved);

  /** Saves the Business details. Returns false (with the error shown) when the server refused them. */
  const saveForm = async (): Promise<boolean> => {
    if (!unsaved) return true;
    setSaving(true);
    setNotice(null);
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
        announce(fresh);
      }
      setNotice({ kind: "error", text: `Business details not saved: ${errorMessage(err)}` });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await saveForm()) toast("Business details saved");
  };

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setNotice(null);
    try {
      const res = await apiClient.post(`/api/pagebot/shops/${shopId}/facebook`, {
        pageId: pageId.trim(),
        pageAccessToken: pageToken.trim(),
      });
      setShop(res.data);
      setForm({ ...form, fbPageId: res.data.fbPageId, fbPageName: res.data.fbPageName });
      announce(res.data);
      setPageToken("");
      toast(`Connected to “${res.data.fbPageName}”`);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setConnecting(false);
    }
  };

  // Connect with Facebook: go to Facebook's login dialog; it comes back to /pagebot/facebook-callback
  const connectWithFacebook = async () => {
    setOpeningFacebook(true);
    setNotice(null);
    // Going to Facebook leaves this page: save the Business details first so unsaved changes aren't lost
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
      setNotice({ kind: "error", text: errorMessage(err) });
      setOpeningFacebook(false);
    }
  };

  const facebookButton = (label: string, style = primaryButton) => (
    <button type="button" className={style} onClick={connectWithFacebook} disabled={openingFacebook}>
      {openingFacebook ? "Opening Facebook…" : label}
    </button>
  );

  const disconnect = async () => {
    if (
      !(await askConfirm({
        title: "Disconnect this Facebook Page?",
        body: "The bot stops answering on it. Chats and orders stay here, and you can connect it again later.",
        confirmLabel: "Disconnect",
        danger: true,
      }))
    )
      return;
    try {
      const res = await apiClient.delete(`/api/pagebot/shops/${shopId}/facebook`);
      setShop(res.data);
      announce(res.data);
      toast("Facebook Page disconnected");
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const removeShop = async () => {
    if (
      !(await askConfirm({
        title: `Delete “${shop.name}”?`,
        body: "All its products, chats and orders are deleted, and the bot stops answering on its Page. This can't be undone.",
        confirmLabel: "Delete shop",
        danger: true,
      }))
    )
      return;
    try {
      await apiClient.delete(`/api/pagebot/shops/${shopId}`);
      router.push("/pagebot");
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const webhookUrl = `${process.env.NEXT_PUBLIC_API_URL || "https://YOUR-PUBLIC-BACKEND"}/api/pagebot/webhook`;

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold [overflow-wrap:anywhere]">{shop.name}</h1>
        <p className="text-sm text-gray-600">Everything the AI knows about your business comes from this page and Products.</p>
      </div>

      {notice ? (
        <div className={`rounded p-3 text-sm ${notice.kind === "ok" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`}>
          {notice.text}
        </div>
      ) : null}

      {/* ---------------- Facebook connection ---------------- */}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5">
        <h2 className="mb-2 text-lg font-semibold">Facebook Page</h2>
        {shop.fbTokenError ? (
          <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <strong>The bot can&apos;t reply on “{shop.fbPageName}” any more.</strong> Facebook stopped accepting this
            Page&apos;s access token
            {shop.fbTokenErrorAt ? ` on ${new Date(shop.fbTokenErrorAt).toLocaleString()}` : ""}. This happens when the
            Page admin changes their Facebook password, loses their role on the Page, or removes the app. Customer
            messages are still saved in the Inbox for 7 days. Someone who manages the Page can also connect it to
            another PageBot shop now. Click “Connect with Facebook” below to connect it again.
            <span className="mt-1 block text-xs text-red-600">{shop.fbTokenError}</span>
          </div>
        ) : null}
        {!shop.fbPageId && shop.fbPageLostReason ? (
          <div className="mb-3 rounded bg-amber-50 p-3 text-sm text-amber-800 [overflow-wrap:anywhere]">
            <strong>This shop no longer has its Facebook Page.</strong> {shop.fbPageLostReason}
            {shop.fbPageLostAt ? ` (${new Date(shop.fbPageLostAt).toLocaleString()})` : ""} Your chats and orders are still here.
          </div>
        ) : null}
        {shop.fbPageId && !shop.fbTokenError ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
              Connected to <strong>{shop.fbPageName}</strong> <span className="text-gray-500">(ID {shop.fbPageId})</span>
            </div>
            <div className="flex gap-2">
              {facebookButton("Switch Page", secondaryButton)}
              <button type="button" className={secondaryButton} onClick={disconnect}>
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-gray-600">
              Log in with the Facebook account that manages your Page, choose the Page, and PageBot starts answering
              its Messenger chats.
            </p>
            {facebookButton("Connect with Facebook")}
            <details className="text-sm">
              <summary className="cursor-pointer text-gray-500">Advanced: paste a Page token instead</summary>
          <form onSubmit={connect} className="mt-3 space-y-3">
            <p className="text-sm text-gray-600">
              For testing: paste the Page ID and a Page access token from your Meta app (see the README).
            </p>
            <div>
              <label htmlFor="page-id" className={labelClass}>Page ID</label>
              <input id="page-id" className={inputClass} value={pageId} onChange={(e) => setPageId(e.target.value)} placeholder="e.g. 102938475610293" />
            </div>
            <div>
              <label htmlFor="page-token" className={labelClass}>Page access token</label>
              <input
                id="page-token"
                className={inputClass}
                type="password"
                autoComplete="off"
                value={pageToken}
                onChange={(e) => setPageToken(e.target.value)}
                placeholder="EAAB…"
              />
            </div>
            <button className={primaryButton} disabled={connecting || !pageId.trim() || !pageToken.trim()}>
              {connecting ? "Connecting…" : "Connect Page"}
            </button>
          </form>
            </details>
          </div>
        )}
        <div className="mt-4 rounded bg-gray-50 p-3 text-xs text-gray-600">
          Webhook URL for the Meta app dashboard (must be public HTTPS, e.g. through a Cloudflare Tunnel or ngrok):
          <code className="mt-1 block break-all text-gray-800">{webhookUrl}</code>
          Until the Meta app passes App Review, only people with a role on the app (admins, developers, testers) get
          AI replies. Other customers&apos; messages just land in the normal Page inbox.
        </div>
      </section>

      {/* ---------------- Business info ---------------- */}
      <form onSubmit={save} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5">
        {/* Locked while saving, so typing on a slow connection isn't overwritten when the save comes back */}
        <fieldset disabled={saving} className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Business details</h2>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.botEnabled} onChange={(e) => update("botEnabled", e.target.checked)} />
            Bot answers customers
          </label>
        </div>

        <div>
          <label htmlFor="shop-name" className={labelClass}>Shop name</label>
          <input id="shop-name" className={inputClass} value={form.name} onChange={(e) => update("name", e.target.value)} />
        </div>

        <div>
          <label htmlFor="shop-info" className={labelClass}>Business information</label>
          <textarea
            id="shop-info"
            className={`${inputClass} h-48`}
            value={form.businessInfo}
            onChange={(e) => update("businessInfo", e.target.value)}
            placeholder={`Write everything a customer might ask about, for example:
- Payment: cash on delivery. Outside Dhaka, ৳120 delivery charge in advance by bKash 017XXXXXXXX.
- Exchange within 3 days if the size doesn't fit. No refunds.
- We reply 10am–10pm. Showroom: none, online only.
- All kurtis are cotton, made in Bangladesh.`}
          />
          <p className="mt-1 text-xs text-gray-500">The bot only states facts written here or in Products. Anything else goes to you.</p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="shop-inside" className={labelClass}>Delivery charge inside Dhaka (৳)</label>
            <input
              id="shop-inside"
              className={inputClass}
              type="number"
              min={0}
              value={form.deliveryChargeInsideDhaka}
              onChange={(e) => update("deliveryChargeInsideDhaka", Number(e.target.value))}
            />
          </div>
          <div>
            <label htmlFor="shop-outside" className={labelClass}>Delivery charge outside Dhaka (৳)</label>
            <input
              id="shop-outside"
              className={inputClass}
              type="number"
              min={0}
              value={form.deliveryChargeOutsideDhaka}
              onChange={(e) => update("deliveryChargeOutsideDhaka", Number(e.target.value))}
            />
          </div>
        </div>

        <div>
          <label htmlFor="shop-delivery-time" className={labelClass}>Delivery time</label>
          <input
            id="shop-delivery-time"
            className={inputClass}
            value={form.deliveryTimeInfo}
            onChange={(e) => update("deliveryTimeInfo", e.target.value)}
            placeholder="Inside Dhaka 1–2 days, outside Dhaka 3–5 days"
          />
        </div>

        <div>
          <label htmlFor="shop-max-qty" className={labelClass}>Most pieces of one item per order</label>
          <input
            id="shop-max-qty"
            className={`${inputClass} max-w-[10rem]`}
            type="number"
            min={1}
            max={1000}
            value={form.maxQuantityPerItem ?? 10}
            onChange={(e) => update("maxQuantityPerItem", e.target.value === "" ? undefined : Number(e.target.value))}
          />
          <p className="mt-1 text-xs text-gray-500">
            Bigger orders are passed to you instead of being placed by the bot, so one customer can&apos;t hold all your stock.
          </p>
        </div>

        <div>
          <label htmlFor="shop-tone" className={labelClass}>How the bot should talk</label>
          <textarea id="shop-tone" className={`${inputClass} h-20`} value={form.tone} onChange={(e) => update("tone", e.target.value)} />
        </div>

        <div className="flex items-center gap-3">
          <button className={primaryButton} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          {unsaved ? <span className="text-sm text-amber-700">You have unsaved changes.</span> : null}
        </div>
        </fieldset>
      </form>

      <section className="rounded-xl border border-red-200 bg-white p-4 shadow-sm md:p-5">
        <h2 className="mb-2 text-lg font-semibold text-red-700">Danger zone</h2>
        <button type="button" className="rounded border border-red-300 px-4 py-2 text-sm text-red-700 hover:bg-red-50" onClick={removeShop}>
          Delete shop
        </button>
      </section>
    </div>
  );
}
