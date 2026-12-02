"use client";
import { useCallback, useEffect, useState } from "react";
import apiClient from "../../app/lib/api-client";
import { getSelectedOrgId, setSelectedOrgId } from "../../app/lib/flagpilotOrg";

export type FlagpilotRole = "owner" | "admin" | "member";

export type FlagpilotOrg = {
  _id: string;
  name: string;
  isPersonal: boolean;
  role: FlagpilotRole;
};

const RANK: Record<FlagpilotRole, number> = { member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: FlagpilotRole | undefined, minimum: FlagpilotRole): boolean {
  return !!role && RANK[role] >= RANK[minimum];
}

/** The user's FlagPilot orgs and the one the dashboard is working in. */
export function useFlagpilotOrgs() {
  const [orgs, setOrgs] = useState<FlagpilotOrg[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get("/api/flagpilot/orgs");
      const list: FlagpilotOrg[] = Array.isArray(res.data) ? res.data : [];
      setOrgs(list);
      // Forget a selection the user no longer has access to
      const selected = getSelectedOrgId();
      if (selected && !list.some((o) => o._id === selected)) setSelectedOrgId(null);
    } catch {
      setOrgs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const selectedId = getSelectedOrgId();
  const current = orgs.find((o) => o._id === selectedId) || orgs.find((o) => o.isPersonal) || orgs[0];

  return { orgs, current, role: current?.role, loading, reload };
}
