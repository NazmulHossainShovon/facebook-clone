"use client";

import { Skeleton } from "components/pagebot/ui/primitives";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import apiClient from "../lib/api-client";
import { Shop, errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";
import { askConfirm } from "components/pagebot/ui/dialogs";
import { useT } from "components/pagebot/i18n";

const DEMO_SHOP_NAME = "Nilachol Fashion (Demo)";

export default function PagebotShops() {
  const router = useRouter();
  const t = useT();
  const [shops, setShops] = useState<Shop[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [error, setError] = useState("");
  // Going straight into the only shop: say so instead of showing the list for a moment
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    apiClient
      .get("/api/pagebot/shops")
      .then((res) => {
        const list: Shop[] = res.data || [];
        // Most owners have one shop: go straight into it (the "All shops" link adds ?all=1 to stay here)
        if (list.length === 1 && !new URLSearchParams(window.location.search).has("all")) {
          setOpening(true);
          router.replace(`/pagebot/${list[0]._id}`);
        }
        setShops(list);
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError("");
    try {
      const res = await apiClient.post("/api/pagebot/shops", { name: name.trim() });
      router.push(`/pagebot/${res.data._id}`);
    } catch (err) {
      setError(errorMessage(err));
      setCreating(false);
    }
  };

  const createDemo = async () => {
    if (
      shops.some((s) => s.name === DEMO_SHOP_NAME) &&
      !(await askConfirm({
        title: t("Reset the demo shop?"),
        body: t("This replaces your existing demo shop, with its test orders and chats."),
        confirmLabel: t("Reset demo shop"),
        danger: true,
      }))
    ) {
      return;
    }
    setCreatingDemo(true);
    setError("");
    try {
      const res = await apiClient.post("/api/pagebot/shops/demo");
      router.push(`/pagebot/${res.data._id}/playground`);
    } catch (err) {
      setError(errorMessage(err));
      setCreatingDemo(false);
    }
  };

  if (opening) return <Skeleton rows={3} className="h-20" />;

  return (
    <div className="max-w-3xl">
      <h1 className="mb-1 text-2xl font-bold">{t("Your shops")}</h1>
      <p className="mb-6 text-sm text-gray-600">
        {t(
          "Each shop is one Facebook Page. Add your products and business details, connect the Page, and the AI answers customers on Messenger and takes orders."
        )}
      </p>

      <form onSubmit={create} className="mb-6 flex gap-2">
        <input
          className={inputClass}
          placeholder={t("Shop name, e.g. Nusrat's Fashion House")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className={primaryButton} disabled={creating || !name.trim()}>
          {creating ? t("Creating…") : t("Create shop")}
        </button>
      </form>

      <div className="mb-6 rounded border border-dashed p-4 text-sm text-gray-700">
        <div className="mb-2">
          {t("Just want to try the AI? Create")} <strong>{DEMO_SHOP_NAME}</strong>
          {t(", a small fictional clothing shop with 8 products, delivery charges and policies, and chat with it in the Test Playground.")}
        </div>
        <button className={secondaryButton} onClick={createDemo} disabled={creatingDemo}>
          {creatingDemo ? t("Creating…") : shops.some((s) => s.name === DEMO_SHOP_NAME) ? t("Reset demo shop") : t("Create demo shop")}
        </button>
      </div>

      {error ? <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}
      {loading ? <Skeleton rows={2} className="h-16" /> : null}
      {!loading && !shops.length ? (
        <div className="rounded border p-4 text-sm text-gray-600">{t("No shops yet. Create one above to get started.")}</div>
      ) : null}

      <ul className="space-y-2">
        {shops.map((shop) => (
          <li key={shop._id}>
            <Link href={`/pagebot/${shop._id}`} className="block rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5 hover:border-blue-300">
              <div className="font-semibold text-blue-700 [overflow-wrap:anywhere]">{shop.name}</div>
              <div className="mt-1 text-xs text-gray-600 [overflow-wrap:anywhere]">
                {shop.fbTokenError ? (
                  <span className="font-semibold text-red-700">{t("⚠️ Facebook Page needs reconnecting")}</span>
                ) : shop.fbPageName ? (
                  t("Connected to “{page}”", { page: shop.fbPageName })
                ) : (
                  t("Facebook Page not connected")
                )}{" "}
                · {shop.botEnabled ? t("Bot on") : t("Bot off")}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
