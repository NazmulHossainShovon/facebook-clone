import React from "react";
import "../globals.css";
import ProtectedRoute from "components/ProtectedRoute";
import PagebotSidebar from "components/pagebot/PagebotSidebar";

export const metadata = { title: "PageBot" };

export default function PagebotLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <div className="min-h-screen bg-white md:flex">
        <PagebotSidebar />
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </div>
    </ProtectedRoute>
  );
}
