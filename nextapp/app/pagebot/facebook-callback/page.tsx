"use client";

// Facebook sends the shop owner back here after "Connect with Facebook" (?code=...&state=... or
// ?error=...). The backend swaps the code for the owner's Pages; the owner then picks one.

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import apiClient from "../../lib/api-client";
import { errorMessage, primaryButton, secondaryButton } from "components/pagebot/types";
import { useT } from "components/pagebot/i18n";

type LoginPage = { id: string; name: string; pictureUrl?: string; canMessage: boolean; inAnotherShop: boolean };

function FacebookCallback() {
  const params = useSearchParams();
  const router = useRouter();
  const t = useT();
  const [shopId, setShopId] = useState<string | null>(null);
  const [pages, setPages] = useState<LoginPage[] | null>(null);
  // English here, translated where shown: this runs before the saved language is loaded
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  // A code works once: don't send it twice (React runs effects twice in development)
  const sent = useRef(false);

  useEffect(() => {
    // Already handled; this also runs again when we clear the code from the address bar below
    if (sent.current) return;
    const code = params.get("code");
    const state = params.get("state");
    const savedShop = params.get("shop") || sessionStorage.getItem("pagebot:fb-login-shop");
    setShopId(savedShop);
    if (params.get("error")) {
      setError(
        params.get("error_reason") === "user_denied" || params.get("error") === "access_denied"
          ? "Facebook login was cancelled. Nothing was connected."
          : params.get("error_description") || "Facebook login failed."
      );
      return;
    }
    sent.current = true;
    if (!code || !state) {
      // A reload after the code was used: the server still holds this login's Pages for 15 minutes
      if (!savedShop) {
        setError("This page is opened by Facebook after you click “Connect with Facebook”.");
        return;
      }
      apiClient
        .get(`/api/pagebot/shops/${savedShop}/facebook/pages`)
        .then((res) => {
          if (res.data?.length) setPages(res.data);
          else setError("This Facebook login has expired. Go back to the shop and click “Connect with Facebook” again.");
        })
        .catch((e) => setError(errorMessage(e)));
      return;
    }
    apiClient
      .post("/api/pagebot/shops/facebook/callback", { code, state })
      .then((res) => {
        setShopId(res.data.shopId);
        setPages(res.data.pages);
        sessionStorage.setItem("pagebot:fb-login-shop", res.data.shopId);
        // Remove the one-time code from the address bar; keep the shop so a reload can show the Pages again
        window.history.replaceState(null, "", `/pagebot/facebook-callback?shop=${encodeURIComponent(res.data.shopId)}`);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [params]);

  const connect = async (page: LoginPage) => {
    if (!shopId) return;
    setConnecting(page.id);
    setError(null);
    try {
      const res = await apiClient.post(`/api/pagebot/shops/${shopId}/facebook/pages/${page.id}`);
      window.dispatchEvent(new CustomEvent("pagebot:shop-updated", { detail: res.data }));
      sessionStorage.removeItem("pagebot:fb-login-shop");
      // Home: the setup checklist shows the Page step done and what comes next
      router.push(`/pagebot/${shopId}`);
    } catch (e) {
      setError(errorMessage(e));
      setConnecting(null);
    }
  };

  const back = shopId ? `/pagebot/${shopId}/settings` : "/pagebot";

  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-bold">{t("Connect a Facebook Page")}</h1>
      {error ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{t(error)}</div> : null}
      {!pages && !error ? <p className="text-sm text-gray-500">{t("Getting your Pages from Facebook…")}</p> : null}

      {pages && pages.length === 0 ? (
        <div className="rounded bg-yellow-50 p-3 text-sm text-yellow-800">
          {t(
            "Facebook didn't share any Page. Click “Connect with Facebook” again and, in the Facebook window, choose your Page and allow everything PageBot asks for."
          )}
        </div>
      ) : null}

      {pages && pages.length > 0 ? (
        <>
          <p className="text-sm text-gray-600">{t("Choose the Page PageBot should answer on:")}</p>
          <ul className="space-y-2">
            {pages.map((page) => {
              const blocked = !page.canMessage
                ? t("Your role on this Page can't send messages")
                : page.inAnotherShop
                  ? t("Already connected to another shop")
                  : "";
              return (
                <li key={page.id} className="flex items-center justify-between gap-3 rounded border p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    {page.pictureUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={page.pictureUrl} alt="" className="h-10 w-10 rounded-full" />
                    ) : (
                      <div className="h-10 w-10 rounded-full bg-gray-200" />
                    )}
                    <div>
                      <div className="font-medium [overflow-wrap:anywhere]">{page.name}</div>
                      <div className="text-xs text-gray-500">{blocked || t("ID {id}", { id: page.id })}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={Boolean(blocked) || connecting !== null}
                    onClick={() => connect(page)}
                  >
                    {connecting === page.id ? t("Connecting…") : t("Connect")}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      <Link href={back} className={`${secondaryButton} inline-block`}>
        {t("Back to the shop")}
      </Link>
    </div>
  );
}

export default function FacebookCallbackPage() {
  const t = useT();
  return (
    <Suspense fallback={<p className="text-sm text-gray-500">{t("Loading…")}</p>}>
      <FacebookCallback />
    </Suspense>
  );
}
