import type { TenantContext } from "../services/flagpilotTenantContext";

/**
 * Attribute names shared by every signal (spans, logs, metrics), so a tenant can be followed
 * from a dashboard panel to its log lines and traces with the same key.
 */
export const ATTR_TENANT_ID = "tenant.id";
export const ATTR_TENANT_SOURCE = "flagpilot.tenant.source";
export const ATTR_PROJECT_ID = "flagpilot.project.id";
export const ATTR_ENVIRONMENT_ID = "flagpilot.environment.id";
export const ATTR_ENVIRONMENT_PRODUCTION = "flagpilot.environment.production";
export const ATTR_USER_ID = "enduser.id";
export const ATTR_ROLE = "flagpilot.role";
export const ATTR_SAMPLE_RATE = "flagpilot.trace.sample_rate";

/**
 * Span and log attributes for a tenant. High-cardinality ids (project, environment, user) are
 * fine here; metrics use `tenantLabel()` instead and never carry them.
 */
export function tenantAttributes(ctx: TenantContext): Record<string, string | boolean> {
  const attrs: Record<string, string | boolean> = {
    [ATTR_TENANT_ID]: ctx.orgId,
    [ATTR_TENANT_SOURCE]: ctx.source,
  };
  if (ctx.projectId) attrs[ATTR_PROJECT_ID] = String(ctx.projectId);
  if (ctx.environmentId) attrs[ATTR_ENVIRONMENT_ID] = String(ctx.environmentId);
  if (ctx.isProduction !== undefined) attrs[ATTR_ENVIRONMENT_PRODUCTION] = ctx.isProduction;
  if (ctx.userId) attrs[ATTR_USER_ID] = ctx.userId;
  if (ctx.role) attrs[ATTR_ROLE] = ctx.role;
  return attrs;
}
