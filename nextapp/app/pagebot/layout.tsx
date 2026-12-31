import React from "react";
import { Hind_Siliguri } from "next/font/google";
import "../globals.css";
import "components/pagebot/ui/motion.css";
import ProtectedRoute from "components/ProtectedRoute";
import PagebotSidebar from "components/pagebot/PagebotSidebar";
import LoginExpiredGuard from "components/pagebot/LoginExpiredGuard";
import { DialogHost } from "components/pagebot/ui/dialogs";
import { ToastHost } from "components/pagebot/ui/toast";
import { LanguageProvider } from "components/pagebot/i18n";
import { ShopLiveProvider } from "components/pagebot/live/ShopLive";

export const metadata = { title: "PageBot" };

// Bangla text (customer messages, product names) in a font made for it; Latin text stays in Inter
const bangla = Hind_Siliguri({ subsets: ["bengali", "latin"], weight: ["400", "500", "600", "700"], variable: "--font-bangla", display: "swap" });

export default function PagebotLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <LoginExpiredGuard />
      <LanguageProvider>
      <ShopLiveProvider>
      <div
        className={`${bangla.variable} min-h-dvh bg-gray-50 text-gray-900 md:flex`}
        style={{ fontFamily: "Inter, var(--font-bangla), system-ui, sans-serif" }}
      >
        <PagebotSidebar />
        {/* Phones: room at the bottom for the tab bar */}
        <main className="pb-main min-w-0 flex-1 p-4 pb-24 md:p-8">{children}</main>
      </div>
      <DialogHost />
      <ToastHost />
      </ShopLiveProvider>
      </LanguageProvider>
    </ProtectedRoute>
  );
}
