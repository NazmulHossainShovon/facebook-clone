"use client";

// Home: the first screen of a shop. It answers "what needs me right now?" — chats the bot passed on,
// orders to confirm, stock to refill — plus today's numbers, and the setup checklist until the shop is ready.

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Check, ChevronRight, FlaskConical, MessageCircle, Package, ShoppingBag } from "lucide-react";
import apiClient from "../../lib/api-client";
import { useLive, useShopLive } from "components/pagebot/live/ShopLive";
import { Shop, ShopSummary, errorMessage, timeAgo } from "components/pagebot/types";
import { Button, Card, EmptyState, Notice, Skeleton, buttonClass } from "components/pagebot/ui/primitives";
import { toast } from "components/pagebot/ui/toast";
import { useLang, useT } from "components/pagebot/i18n";

const REFRESH_MS = 30000;

type Step = { done: boolean; title: string; body: string; href: string; action: string };

function setupSteps(summary: ShopSummary, base: string): Step[] {
  const { setup } = summary;
  return [
    {
      done: setup.businessInfo,
      title: "Tell the bot about your shop",
      body: "Payment, delivery, exchange policy, opening hours. The bot only answers with facts you write.",
      href: `${base}/settings#details`,
      action: "Add business details",
    },
    {
      done: setup.products > 0,
      title: "Add your products",
      body: "Name, price, sizes, colors and a photo. The bot only sells what is listed (3 or more is a good start).",
      href: `${base}/products`,
      action: "Add products",
    },
    {
      done: setup.tested,
      title: "Try the bot yourself",
      body: "Chat with it as a customer would, in Bangla or Banglish, before real customers do.",
      href: `${base}/playground`,
      action: "Test the bot",
    },
    {
      done: setup.pageConnected,
      title: "Connect your Facebook Page",
      body: "Log in with the Facebook account that manages your Page and pick it.",
      href: `${base}/settings#facebook`,
      action: "Connect Page",
    },
    {
      done: setup.botOn,
      title: "Turn the bot on",
      body: "It starts answering your Page's Messenger chats and taking orders.",
      href: `${base}/settings`,
      action: "Turn on",
    },
  ];
}

function Checklist({ steps }: { steps: Step[] }) {
  const t = useT();
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <Card>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("Get your shop ready")}</h2>
        <span className="text-sm text-gray-600">
          {t("{done} of {total} done", { done, total: steps.length })}
        </span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-green-500 transition-all" style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <ol className="mt-4 space-y-1">
        {steps.map((step, i) => (
          <li key={step.title} className={`flex gap-3 rounded-lg p-2 ${step === next ? "bg-blue-50" : ""}`}>
            <span
              className={`mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-sm font-semibold ${
                step.done ? "bg-green-500 text-white" : step === next ? "bg-blue-600 text-white" : "bg-gray-200 text-gray-600"
              }`}
              aria-hidden
            >
              {step.done ? <Check className="h-4 w-4" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className={`font-medium ${step.done ? "text-gray-500 line-through" : "text-gray-900"}`}>
                {t(step.title)}
                <span className="sr-only">{step.done ? ` ${t("(done)")}` : ""}</span>
              </div>
              {step === next ? (
                <>
                  <p className="mt-0.5 text-sm text-gray-600">{t(step.body)}</p>
                  <Link href={step.href} className={`${buttonClass("primary", "sm")} mt-2`}>
                    {t(step.action)}
                  </Link>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="!p-3 md:!p-4">
      <div className="text-sm text-gray-600">{label}</div>
      <div className="mt-1 text-2xl font-bold text-gray-900">{value}</div>
    </Card>
  );
}

/** A Home card: a heading with a count and a "See all" link, then a short list. */
function Section({ title, count, href, icon: Icon, children }: { title: string; count?: number; href: string; icon: typeof MessageCircle; children: React.ReactNode }) {
  const t = useT();
  return (
    <Card className="!p-0">
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon className="h-5 w-5 text-gray-500" aria-hidden />
          {title}
          {count ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-sm font-semibold text-red-700">{count}</span> : null}
        </h2>
        <Link href={href} className="flex min-h-9 items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-blue-700 hover:bg-blue-50">
          {t("See all")} <ChevronRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <div className="p-2">{children}</div>
    </Card>
  );
}

function Row({ href, title, sub, right }: { href: string; title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <Link href={href} className="pb-appear flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-gray-50">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-gray-900">{title}</div>
        {sub ? <div className="truncate text-sm text-gray-600">{sub}</div> : null}
      </div>
      {right ? <div className="flex-none text-right text-sm">{right}</div> : null}
    </Link>
  );
}

export default function Home() {
  const t = useT();
  const { lang } = useLang();
  const { shopId } = useParams<{ shopId: string }>();
  const base = `/pagebot/${shopId}`;
  const [shop, setShop] = useState<Shop | null>(null);
  const [summary, setSummary] = useState<ShopSummary | null>(null);
  const [error, setError] = useState("");
  const [turningOn, setTurningOn] = useState(false);

  const load = useCallback(async () => {
    try {
      const [shopRes, summaryRes] = await Promise.all([
        apiClient.get(`/api/pagebot/shops/${shopId}`),
        apiClient.get(`/api/pagebot/shops/${shopId}/summary`),
      ]);
      setShop(shopRes.data);
      setSummary(summaryRes.data);
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [shopId]);

  // Live: any message or order may change what Home shows. The timer is the fallback (slower while live).
  const { connected } = useShopLive();
  useLive(["message", "conversation", "order"], () => void load(), 800);
  useEffect(() => {
    void load();
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = setInterval(refresh, connected ? REFRESH_MS * 4 : REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, connected]);

  const turnBotOn = async () => {
    setTurningOn(true);
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}`, { botEnabled: true, previous: { botEnabled: false } });
      setShop(res.data);
      window.dispatchEvent(new CustomEvent("pagebot:shop-updated", { detail: res.data }));
      toast(t("The bot is on"));
      void load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTurningOn(false);
    }
  };

  if (!summary || !shop) {
    return error ? <Notice tone="error">{error}</Notice> : <Skeleton rows={4} className="h-28" />;
  }

  const steps = setupSteps(summary, base);
  // Ready once everything but "turn the bot on" is done: from then on a notice covers the bot being off, so an
  // owner who turns it off on purpose doesn't get the whole checklist back
  const ready = steps.slice(0, 4).every((s) => s.done);
  const { stock } = summary;
  const stockItems = [...stock.out, ...stock.low];

  return (
    <div className="mx-auto max-w-5xl space-y-4 md:space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 [overflow-wrap:anywhere]">{shop.name}</h1>
        <p className="mt-1 text-sm text-gray-600 md:text-base">
          {new Date().toLocaleDateString(lang === "bn" ? "bn-BD-u-nu-latn" : undefined, { weekday: "long", day: "numeric", month: "long" })}
        </p>
      </div>

      {error ? <Notice tone="warning">{t("Couldn't refresh ({error}). Trying again…", { error })}</Notice> : null}

      {/* Problems that stop the bot come first */}
      {shop.fbTokenError ? (
        <Notice tone="error">
          <strong>{t("The bot can't reply on “{page}”.", { page: shop.fbPageName ?? "" })}</strong> {t("Facebook stopped accepting the Page's access.")}{" "}
          <Link href={`${base}/settings`} className="font-semibold underline">
            {t("Reconnect the Page")}
          </Link>
        </Notice>
      ) : null}
      {ready && !shop.botEnabled && summary.setup.pageConnected ? (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>{t("The bot is off.")}</strong> {t("Customer messages wait for you in the Inbox.")}
            </span>
            <Button size="sm" onClick={turnBotOn} disabled={turningOn}>
              {turningOn ? t("Turning on…") : t("Turn bot on")}
            </Button>
          </div>
        </Notice>
      ) : null}

      {!ready ? <Checklist steps={steps} /> : null}

      <div className="grid grid-cols-3 gap-3">
        <Stat label={t("Orders today")} value={String(summary.today.orders)} />
        <Stat label={t("Sales today")} value={`৳${summary.today.sales.toLocaleString("en-IN")}`} />
        <Stat label={t("Chats today")} value={String(summary.today.chats)} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 md:gap-6">
        <Section title={t("Needs your reply")} count={summary.counts.needsYou} href={`${base}/inbox?view=needs_you`} icon={MessageCircle}>
          {summary.needsYou.length ? (
            summary.needsYou.map((c) => (
              <Row
                key={c._id}
                href={`${base}/inbox?c=${c._id}`}
                title={c.customerName || t("Customer {id}", { id: c.psid.slice(-4) })}
                sub={c.aiFailed ? t("The AI couldn't answer: please reply") : c.handoffReason || c.lastMessagePreview}
                right={<span className="text-gray-500">{timeAgo(c.lastMessageAt)}</span>}
              />
            ))
          ) : (
            <div className="px-2 py-6 text-center text-sm text-gray-600">
              <div className="mb-1 text-2xl" aria-hidden>
                🎉
              </div>
              {t("All caught up. The bot is handling the chats.")}
            </div>
          )}
        </Section>

        <Section title={t("New orders to confirm")} count={summary.counts.pendingOrders} href={`${base}/orders?status=pending`} icon={ShoppingBag}>
          {summary.pendingOrders.length ? (
            summary.pendingOrders.map((o) => (
              <Row
                key={o._id}
                href={`${base}/orders?q=${encodeURIComponent(o.code)}`}
                title={`#${o.code} · ${o.customerName || t("Customer")}`}
                sub={o.items.map((i) => `${i.name} × ${i.quantity}`).join(", ")}
                right={
                  <>
                    <div className="font-semibold text-gray-900">৳{o.total.toLocaleString("en-IN")}</div>
                    <div className="text-gray-500">{timeAgo(o.createdAt)}</div>
                  </>
                }
              />
            ))
          ) : (
            <div className="px-2 py-6 text-center text-sm text-gray-600">{t("No orders waiting. New ones from Messenger show up here.")}</div>
          )}
        </Section>
      </div>

      {stockItems.length ? (
        <Section title={t("Stock to refill")} count={stock.outCount + stock.lowCount} href={`${base}/products?filter=${stock.outCount ? "out" : "low"}`} icon={Package}>
          {stockItems.map((p) => (
            <Row
              key={p._id}
              // Straight to refilling it: the editor opens at the stock box, with the matching filter behind it
              href={`${base}/products?filter=${p.stock > 0 ? "low" : "out"}&edit=${p._id}`}
              title={p.name}
              right={
                p.stock > 0 ? (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800">{t("{n} left", { n: p.stock })}</span>
                ) : (
                  <span className="rounded-full bg-red-100 px-2 py-0.5 font-medium text-red-700">{t("Sold out")}</span>
                )
              }
            />
          ))}
        </Section>
      ) : summary.setup.products === 0 ? null : (
        <EmptyState icon="📦" title={t("Stock looks fine")} body={t("No product is sold out or running low.")} />
      )}

      {ready ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <FlaskConical className="h-6 w-6 text-gray-500" aria-hidden />
            <div>
              <div className="font-medium">{t("Changed a price or a policy?")}</div>
              <div className="text-sm text-gray-600">{t("Try the bot as a customer to see how it answers now.")}</div>
            </div>
          </div>
          <Link href={`${base}/playground`} className={buttonClass("secondary")}>
            {t("Test the bot")}
          </Link>
        </Card>
      ) : null}
    </div>
  );
}
