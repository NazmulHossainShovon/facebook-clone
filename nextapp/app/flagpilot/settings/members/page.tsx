"use client";
import React, { useCallback, useEffect, useState } from "react";
import apiClient from "../../../lib/api-client";
import { getCurrentUserId } from "../../../lib/flagpilotOrg";
import {
  FlagpilotRole,
  roleAtLeast,
  useFlagpilotOrgs,
} from "../../../../components/flagpilot/useFlagpilotOrgs";

type Member = {
  userId: string;
  role: FlagpilotRole;
  name: string | null;
  email: string | null;
};

const ROLES: FlagpilotRole[] = ["member", "admin", "owner"];

function errorMessage(err: any, fallback: string): string {
  return err?.response?.data?.error || fallback;
}

export default function FlagpilotMembersPage() {
  const { current, role, loading: orgLoading } = useFlagpilotOrgs();
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<FlagpilotRole>("member");
  const [inviting, setInviting] = useState(false);

  const orgId = current?._id;
  const canManage = roleAtLeast(role, "admin");
  const isOwner = role === "owner";
  const me = getCurrentUserId();

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    try {
      const res = await apiClient.get(`/api/flagpilot/orgs/${orgId}/members`);
      setMembers(Array.isArray(res.data) ? res.data : []);
    } catch (err: any) {
      setError(errorMessage(err, "Failed to load members"));
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    load();
  }, [load]);

  const invite = async () => {
    setError(null);
    if (!email.trim()) return setError("Email is required");
    setInviting(true);
    try {
      await apiClient.post(`/api/flagpilot/orgs/${orgId}/members`, { email: email.trim(), role: inviteRole });
      setEmail("");
      setInviteRole("member");
      await load();
    } catch (err: any) {
      setError(errorMessage(err, "Failed to add member"));
    } finally {
      setInviting(false);
    }
  };

  const changeRole = async (member: Member, newRole: FlagpilotRole) => {
    setError(null);
    try {
      await apiClient.patch(`/api/flagpilot/orgs/${orgId}/members/${member.userId}`, { role: newRole });
      await load();
    } catch (err: any) {
      setError(errorMessage(err, "Failed to change role"));
    }
  };

  const remove = async (member: Member) => {
    const isSelf = member.userId === me;
    const prompt = isSelf
      ? `Leave ${current?.name}? You'll lose access to its projects.`
      : `Remove ${member.email || member.name || "this member"} from ${current?.name}?`;
    if (!window.confirm(prompt)) return;
    setError(null);
    try {
      await apiClient.delete(`/api/flagpilot/orgs/${orgId}/members/${member.userId}`);
      if (isSelf) {
        window.location.assign("/flagpilot");
        return;
      }
      await load();
    } catch (err: any) {
      setError(errorMessage(err, "Failed to remove member"));
    }
  };

  if (orgLoading) return <div>Loading...</div>;
  if (!current) return <div className="p-4 border rounded">Couldn&apos;t load your organizations.</div>;

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-bold">Members</h1>
      <p className="text-sm text-gray-600 mb-4">
        People with access to <span className="font-medium">{current.name}</span>. Members can manage flags; admins can also
        manage environments, keys and members; owners can manage other owners.
      </p>

      {error && (
        <div role="alert" className="mb-3 rounded border border-red-200 bg-red-50 p-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {canManage && (
        <div className="mb-4 rounded border p-3">
          <div className="mb-2 text-sm font-semibold">Add a member</div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="flex-1">
              <span className="text-xs text-gray-600">Email of an existing user</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 block w-full rounded border px-2 py-1"
              />
            </label>
            <label>
              <span className="text-xs text-gray-600">Role</span>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as FlagpilotRole)}
                className="mt-1 block rounded border bg-white px-2 py-1"
              >
                {ROLES.filter((r) => r !== "owner" || isOwner).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <button className="rounded bg-blue-600 px-3 py-1 text-white" onClick={invite} disabled={inviting}>
              {inviting ? "Adding…" : "Add"}
            </button>
          </div>
        </div>
      )}

      {loading && <div>Loading members...</div>}

      <ul className="divide-y rounded border">
        {members.map((member) => {
          const isSelf = member.userId === me;
          const canEditRole = canManage && !isSelf && (isOwner || member.role !== "owner");
          return (
            <li key={member.userId} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="font-medium truncate">
                  {member.name || member.email || member.userId}
                  {isSelf && <span className="ml-1 text-xs text-gray-500">(you)</span>}
                </div>
                {member.email && <div className="text-xs text-gray-600 truncate">{member.email}</div>}
              </div>
              <div className="flex items-center gap-2">
                {canEditRole ? (
                  <select
                    aria-label={`Role for ${member.email || member.userId}`}
                    value={member.role}
                    onChange={(e) => changeRole(member, e.target.value as FlagpilotRole)}
                    className="rounded border bg-white px-2 py-1 text-sm"
                  >
                    {ROLES.filter((r) => r !== "owner" || isOwner).map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="rounded bg-gray-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-gray-700">
                    {member.role}
                  </span>
                )}
                {((isSelf && !current.isPersonal) || canEditRole) && (
                  <button className="rounded border px-2 py-1 text-sm" onClick={() => remove(member)}>
                    {isSelf ? "Leave" : "Remove"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
