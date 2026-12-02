// The FlagPilot org the dashboard is working in. Stored per browser; the API client sends it as
// x-flagpilot-org-id on dashboard calls. Without one, the API uses the user's personal org.
export const FLAGPILOT_ORG_STORAGE_KEY = "flagpilot-org-id";
export const FLAGPILOT_ORG_HEADER = "x-flagpilot-org-id";

export function getSelectedOrgId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setSelectedOrgId(orgId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (orgId) window.localStorage.setItem(FLAGPILOT_ORG_STORAGE_KEY, orgId);
    else window.localStorage.removeItem(FLAGPILOT_ORG_STORAGE_KEY);
  } catch {
    // Storage blocked: the API falls back to the personal org
  }
}

/** Dashboard calls carry the selected org; the public SDK (/v1) and /orgs routes don't need it. */
export function shouldSendOrgHeader(url: string | undefined): boolean {
  if (!url) return false;
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  return (
    path.startsWith("/api/flagpilot/") &&
    !path.startsWith("/api/flagpilot/v1/") &&
    !path.startsWith("/api/flagpilot/orgs")
  );
}

/** The signed-in user's id, as stored at login. */
export function getCurrentUserId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("user-info");
    return raw ? (JSON.parse(raw)?._id ?? null) : null;
  } catch {
    return null;
  }
}
