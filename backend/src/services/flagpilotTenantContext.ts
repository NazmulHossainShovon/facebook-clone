import { AsyncLocalStorage } from "async_hooks";

export type FlagpilotRole = "owner" | "admin" | "member";

/**
 * The tenant every FlagPilot request or job runs as. Dashboard requests resolve it from the
 * signed-in user plus their selected org; SDK requests resolve it from the API key; queue
 * jobs carry it in their payload.
 */
export interface TenantContext {
  orgId: string;
  source: "user" | "apiKey" | "worker";
  userId?: string;
  role?: FlagpilotRole;
  projectId?: string;
  environmentId?: string;
  isProduction?: boolean;
  rateLimitPerMinute?: number;
}

const storage = new AsyncLocalStorage<TenantContext>();

/** Runs `fn` (and everything it awaits) as the given tenant. */
export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** The tenant of the current request or job, if any. */
export function currentTenant(): TenantContext | undefined {
  return storage.getStore();
}

const ROLE_RANK: Record<FlagpilotRole, number> = { member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: FlagpilotRole | undefined, minimum: FlagpilotRole): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function isFlagpilotRole(value: unknown): value is FlagpilotRole {
  return value === "owner" || value === "admin" || value === "member";
}
