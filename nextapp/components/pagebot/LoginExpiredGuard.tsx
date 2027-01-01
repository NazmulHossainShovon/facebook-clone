"use client";

import { useEffect } from "react";
import apiClient from "../../app/lib/api-client";

/**
 * When the login runs out, every PageBot request answers 401 ("Invalid token"). Instead of leaving the page stuck
 * on that error, sign out and go to the login page; after logging in, the owner comes back to the same page.
 */
export default function LoginExpiredGuard() {
  useEffect(() => {
    let leaving = false;
    const id = apiClient.interceptors.response.use(undefined, (error) => {
      const url: string = error?.config?.url || "";
      // Only PageBot's own API: other parts of the app keep their own handling
      if (error?.response?.status === 401 && url.startsWith("/api/pagebot/") && !leaving) {
        leaving = true;
        localStorage.setItem("redirectPath", window.location.pathname + window.location.search);
        // What the app's sign-out removes; the full page load below starts the app signed out
        localStorage.removeItem("user-info");
        localStorage.removeItem("user-token");
        window.location.assign("/login");
      }
      return Promise.reject(error);
    });
    return () => apiClient.interceptors.response.eject(id);
  }, []);

  return null;
}
