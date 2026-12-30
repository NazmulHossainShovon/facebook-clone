"use client";

// PageBot's own frame (the site's header and footer are hidden on /pagebot, see SiteChrome):
// - laptops: a sidebar with the shop, its status, the sections and the account links;
// - phones: a slim top bar, and a tab bar at the bottom where the thumb is (the usual pattern of phone apps).
// The sections are in the order an owner uses them every day: chats, orders, products, then the rest.

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useContext, useEffect, useState } from "react";
import { FlaskConical, Inbox, LayoutGrid, LogOut, MessageSquareText, Package, Settings, ShoppingBag, Store as StoreIcon } from "lucide-react";
import apiClient from "../../app/lib/api-client";
import { Store } from "../../app/lib/store";
import { handleLogout } from "../../utils/logout";
import type { Shop } from "./types";
import { okToLeave } from "./unsaved";

type Section = { href: string; label: string; short: string; icon: React.ComponentType<{ className?: string }> };

function sectionsOf(shopId: string): Section[] {
  const base = `/pagebot/${shopId}`;
  return [
    { href: `${base}/inbox`, label: "Inbox", short: "Inbox", icon: Inbox },
    { href: `${base}/orders`, label: "Orders", short: "Orders", icon: ShoppingBag },
    { href: `${base}/products`, label: "Products", short: "Products", icon: Package },
    { href: `${base}/playground`, label: "Test the bot", short: "Test", icon: FlaskConical },
    { href: base, label: "Settings & Facebook", short: "Settings", icon: Settings },
  ];
}

/** Page and bot status in a few words. */
function ShopStatus({ shop }: { shop: Shop }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${shop.botEnabled ? "bg-green-100 text-green-800" : "bg-gray-200 text-gray-700"}`}>
        <span className={`h-2 w-2 rounded-full ${shop.botEnabled ? "bg-green-600" : "bg-gray-500"}`} aria-hidden />
        Bot {shop.botEnabled ? "on" : "off"}
      </span>
      {shop.fbTokenError ? (
        <span className="font-medium text-red-700">⚠️ Page needs reconnecting</span>
      ) : shop.fbPageName ? (
        <span className="truncate text-gray-600">{shop.fbPageName}</span>
      ) : (
        <span className="text-amber-700">No Page connected</span>
      )}
    </div>
  );
}

export default function PagebotSidebar() {
  const pathname = usePathname() || "/pagebot";
  const router = useRouter();
  const { dispatch } = useContext(Store);
  const segment = pathname.match(/^\/pagebot\/([^/]+)/)?.[1];
  // /pagebot/facebook-callback is where Facebook's login comes back to, not a shop
  const shopId = segment === "facebook-callback" ? undefined : segment;
  const [shop, setShop] = useState<Shop | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  useEffect(() => setAccountOpen(false), [pathname]);
  useEffect(() => {
    if (!accountOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAccountOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accountOpen]);

  useEffect(() => {
    if (!shopId) {
      setShop(null);
      return;
    }
    apiClient
      .get(`/api/pagebot/shops/${shopId}`)
      .then((res) => setShop(res.data))
      .catch(() => setShop(null));
    // Settings page announces saves so the name / bot status here stays current
    const onUpdate = (e: Event) => setShop((e as CustomEvent<Shop>).detail);
    window.addEventListener("pagebot:shop-updated", onUpdate);
    return () => window.removeEventListener("pagebot:shop-updated", onUpdate);
  }, [shopId]);

  /** Links ask before leaving unsaved work on the current page. */
  const go = (href: string) => async (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // opening in a new tab leaves nothing
    e.preventDefault();
    if (pathname === href) return;
    if (await okToLeave()) router.push(href);
  };
  const logout = async () => {
    if (await okToLeave()) handleLogout(dispatch, router);
  };

  const sections = shopId ? sectionsOf(shopId) : [];
  const active = (href: string) => pathname === href;

  const accountLinks = (
    <>
      <Link href="/pagebot" onClick={go("/pagebot")} className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-base text-gray-700 hover:bg-gray-200 md:text-sm">
        <StoreIcon className="h-5 w-5" aria-hidden /> All shops
      </Link>
      <Link href="/" onClick={go("/")} className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-base text-gray-700 hover:bg-gray-200 md:text-sm">
        <LayoutGrid className="h-5 w-5" aria-hidden /> All apps
      </Link>
      <button type="button" onClick={logout} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-base text-gray-700 hover:bg-gray-200 md:text-sm">
        <LogOut className="h-5 w-5" aria-hidden /> Log out
      </button>
    </>
  );

  return (
    <>
      {/* ---------- Laptop: sidebar ---------- */}
      <aside className="sticky top-0 hidden h-dvh w-64 flex-none flex-col border-r border-gray-200 bg-white md:flex">
        <Link href="/pagebot" onClick={go("/pagebot")} className="flex items-center gap-2 px-5 pb-4 pt-5">
          <MessageSquareText className="h-7 w-7 text-blue-600" aria-hidden />
          <span className="text-xl font-bold text-gray-900">PageBot</span>
        </Link>
        {shopId ? (
          <div className="mx-3 mb-3 rounded-xl bg-gray-50 p-3">
            <div className="truncate text-base font-semibold text-gray-900">{shop?.name || "…"}</div>
            {shop ? <div className="mt-1"><ShopStatus shop={shop} /></div> : null}
          </div>
        ) : null}
        <nav className="flex-1 space-y-1 overflow-y-auto px-3" aria-label="PageBot">
          {sections.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              onClick={go(href)}
              aria-current={active(href) ? "page" : undefined}
              className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium ${
                active(href) ? "bg-blue-50 text-blue-700" : "text-gray-700 hover:bg-gray-100"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden />
              {label}
            </Link>
          ))}
        </nav>
        <div className="space-y-1 border-t border-gray-200 p-3">{accountLinks}</div>
      </aside>

      {/* ---------- Phone: top bar ---------- */}
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 md:hidden">
        <Link href="/pagebot" onClick={go("/pagebot")} className="flex min-w-0 items-center gap-2">
          <MessageSquareText className="h-6 w-6 flex-none text-blue-600" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate text-base font-bold leading-tight text-gray-900">{shop?.name || "PageBot"}</span>
            {shop ? (
              <span className={`block text-xs leading-tight ${shop.fbTokenError ? "text-red-700" : shop.botEnabled ? "text-green-700" : "text-gray-500"}`}>
                {shop.fbTokenError ? "⚠️ Page needs reconnecting" : `Bot ${shop.botEnabled ? "on" : "off"}`}
              </span>
            ) : null}
          </span>
        </Link>
        <button
          type="button"
          className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-gray-700 hover:bg-gray-100"
          aria-label="Account menu"
          aria-expanded={accountOpen}
          aria-controls="pagebot-account"
          onClick={() => setAccountOpen((open) => !open)}
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-200 text-sm font-semibold" aria-hidden>
            ☰
          </span>
        </button>
        {accountOpen ? (
          <>
            <button type="button" aria-label="Close menu" className="fixed inset-0 top-14 z-40 bg-black/30" onClick={() => setAccountOpen(false)} />
            <div id="pagebot-account" className="absolute right-2 top-14 z-50 w-56 space-y-1 rounded-xl border border-gray-200 bg-white p-2 shadow-lg">
              {accountLinks}
            </div>
          </>
        ) : null}
      </header>

      {/* ---------- Phone: bottom tab bar (only inside a shop) ---------- */}
      {shopId ? (
        <nav
          aria-label="PageBot"
          className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          {sections.map(({ href, short, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              onClick={go(href)}
              aria-current={active(href) ? "page" : undefined}
              className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium ${active(href) ? "text-blue-700" : "text-gray-600"}`}
            >
              <Icon className={`h-6 w-6 ${active(href) ? "stroke-[2.5]" : ""}`} aria-hidden />
              {short}
            </Link>
          ))}
        </nav>
      ) : null}
    </>
  );
}
