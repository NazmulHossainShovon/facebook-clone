"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import apiClient from "../../app/lib/api-client";
import type { Shop } from "./types";

function linkClass(isActive: boolean): string {
  return isActive
    ? "block rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white"
    : "block rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200";
}

export default function PagebotSidebar() {
  const pathname = usePathname() || "/pagebot";
  const segment = pathname.match(/^\/pagebot\/([^/]+)/)?.[1];
  // /pagebot/facebook-callback is where Facebook's login comes back to, not a shop
  const shopId = segment === "facebook-callback" ? undefined : segment;
  const [shop, setShop] = useState<Shop | null>(null);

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

  const base = `/pagebot/${shopId}`;
  const links = [
    { href: base, label: "Settings & Facebook" },
    { href: `${base}/products`, label: "Products" },
    { href: `${base}/inbox`, label: "Inbox" },
    { href: `${base}/orders`, label: "Orders" },
    { href: `${base}/playground`, label: "Test Playground" },
  ];

  return (
    <aside className="w-full border-b bg-gray-100 p-4 md:min-h-screen md:w-72 md:border-b-0 md:border-r">
      <h2 className="mb-1 text-lg font-bold text-gray-900">PageBot</h2>
      <p className="mb-4 text-xs text-gray-600">AI sales assistant for your Facebook Page.</p>

      <nav className="space-y-1">
        <Link href="/pagebot" className={linkClass(pathname === "/pagebot")}>
          All shops
        </Link>

        {shopId ? (
          <div className="mt-3">
            <div className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
              <span className="block truncate">{shop?.name || "Shop"}</span>
            </div>
            {shop ? (
              <div className="mb-2 px-3 text-xs text-gray-600">
                {shop.fbTokenError ? (
                  <span className="font-semibold text-red-700">⚠️ Page needs reconnecting</span>
                ) : shop.fbPageName ? (
                  `Page: ${shop.fbPageName}`
                ) : (
                  "No Facebook Page connected"
                )}
                {" · "}
                <span className={shop.botEnabled ? "text-green-700" : "text-red-700"}>
                  Bot {shop.botEnabled ? "on" : "off"}
                </span>
              </div>
            ) : null}
            <div className="space-y-1">
              {links.map((l) => (
                <Link key={l.href} href={l.href} className={linkClass(pathname === l.href)}>
                  {l.label}
                </Link>
              ))}
            </div>
          </div>
        ) : null}
      </nav>
    </aside>
  );
}
