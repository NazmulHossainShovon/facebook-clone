"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import apiClient from "../lib/api-client";
import { Shop, errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";

const DEMO_SHOP_NAME = "Nilachol Fashion (Demo)";

export default function PagebotShops() {
  const router = useRouter();
  const [shops, setShops] = useState<Shop[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    apiClient
      .get("/api/pagebot/shops")
      .then((res) => setShops(res.data || []))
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
    if (shops.some((s) => s.name === DEMO_SHOP_NAME) && !confirm("This replaces your existing demo shop, with its test orders and chats. Continue?")) {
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

  return (
    <div className="max-w-3xl">
      <h1 className="mb-1 text-2xl font-bold">Your shops</h1>
      <p className="mb-6 text-sm text-gray-600">
        Each shop is one Facebook Page. Add your products and business details, connect the Page, and the AI answers
        customers on Messenger and takes orders.
      </p>

      <form onSubmit={create} className="mb-6 flex gap-2">
        <input
          className={inputClass}
          placeholder="Shop name, e.g. Nusrat's Fashion House"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className={primaryButton} disabled={creating || !name.trim()}>
          {creating ? "Creating…" : "Create shop"}
        </button>
      </form>

      <div className="mb-6 rounded border border-dashed p-4 text-sm text-gray-700">
        <div className="mb-2">
          Just want to try the AI? Create <strong>{DEMO_SHOP_NAME}</strong>, a small fictional clothing shop with 8 products,
          delivery charges and policies, and chat with it in the Test Playground.
        </div>
        <button className={secondaryButton} onClick={createDemo} disabled={creatingDemo}>
          {creatingDemo ? "Creating…" : shops.some((s) => s.name === DEMO_SHOP_NAME) ? "Reset demo shop" : "Create demo shop"}
        </button>
      </div>

      {error ? <div className="mb-4 rounded bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
      {loading ? <div className="text-sm text-gray-500">Loading…</div> : null}
      {!loading && !shops.length ? (
        <div className="rounded border p-4 text-sm text-gray-600">No shops yet. Create one above to get started.</div>
      ) : null}

      <ul className="space-y-2">
        {shops.map((shop) => (
          <li key={shop._id}>
            <Link href={`/pagebot/${shop._id}`} className="block rounded border p-4 hover:bg-gray-50">
              <div className="font-semibold text-blue-700 [overflow-wrap:anywhere]">{shop.name}</div>
              <div className="mt-1 text-xs text-gray-600 [overflow-wrap:anywhere]">
                {shop.fbTokenError ? (
                  <span className="font-semibold text-red-700">⚠️ Facebook Page needs reconnecting</span>
                ) : shop.fbPageName ? (
                  `Connected to “${shop.fbPageName}”`
                ) : (
                  "Facebook Page not connected"
                )}{" "}
                · Bot{" "}
                {shop.botEnabled ? "on" : "off"}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
