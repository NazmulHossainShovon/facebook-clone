"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import apiClient from "../lib/api-client";
import { Shop, errorMessage, inputClass, primaryButton } from "components/pagebot/types";

export default function PagebotShops() {
  const router = useRouter();
  const [shops, setShops] = useState<Shop[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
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

      {error ? <div className="mb-4 rounded bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
      {loading ? <div className="text-sm text-gray-500">Loading…</div> : null}
      {!loading && !shops.length ? (
        <div className="rounded border p-4 text-sm text-gray-600">No shops yet. Create one above to get started.</div>
      ) : null}

      <ul className="space-y-2">
        {shops.map((shop) => (
          <li key={shop._id}>
            <Link href={`/pagebot/${shop._id}`} className="block rounded border p-4 hover:bg-gray-50">
              <div className="font-semibold text-blue-700">{shop.name}</div>
              <div className="mt-1 text-xs text-gray-600">
                {shop.fbPageName ? `Connected to “${shop.fbPageName}”` : "Facebook Page not connected"} · Bot{" "}
                {shop.botEnabled ? "on" : "off"}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
