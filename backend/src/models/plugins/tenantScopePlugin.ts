import mongoose, { MongooseQueryMiddleware, Query, Schema } from "mongoose";
import { currentTenant } from "../../services/flagpilotTenantContext";

/**
 * Thrown when a query or write on a tenant-owned collection is not scoped to a tenant, or is
 * scoped to a different tenant than the one the current request/job runs as.
 */
export class TenantScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantScopeError";
  }
}

const QUERY_OPS: MongooseQueryMiddleware[] = [
  "find",
  "findOne",
  "findOneAndUpdate",
  "findOneAndDelete",
  "findOneAndReplace",
  "updateOne",
  "updateMany",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "countDocuments",
  "distinct",
];

function isScalarId(value: unknown): boolean {
  return typeof value === "string" || value instanceof mongoose.Types.ObjectId;
}

function assertMatchesCurrentTenant(orgId: unknown, what: string): void {
  const ctx = currentTenant();
  if (ctx && isScalarId(orgId) && String(orgId) !== String(ctx.orgId)) {
    throw new TenantScopeError(`${what} targets org ${String(orgId)} but the current tenant is ${ctx.orgId}`);
  }
}

/**
 * Makes tenant boundaries hard to forget on a tenant-owned schema:
 * - every query must filter on `orgId` (otherwise it throws),
 * - a query or save for a different org than the current tenant throws,
 * - new documents get `orgId` from the current tenant when it is missing.
 *
 * The only escape hatch is `.setOptions({ skipTenantScope: true })` (aggregate: `.option(...)`),
 * reserved for migrations and control-plane lookups.
 */
export function tenantScopePlugin(schema: Schema): void {
  schema.pre(QUERY_OPS, function (this: Query<unknown, unknown>) {
    if (this.getOptions().skipTenantScope) return;
    const filter = this.getFilter() as Record<string, unknown>;
    const modelName = this.model?.modelName ?? "tenant-owned model";
    const op = (this as unknown as { op?: string }).op ?? "query";
    if (filter.orgId === undefined || filter.orgId === null) {
      throw new TenantScopeError(`${modelName}.${op} must be scoped by orgId`);
    }
    assertMatchesCurrentTenant(filter.orgId, `${modelName}.${op}`);
  });

  schema.pre("aggregate", function () {
    if ((this.options as Record<string, unknown>)?.skipTenantScope) return;
    const first = this.pipeline()[0] as { $match?: Record<string, unknown> } | undefined;
    const orgId = first?.$match?.orgId;
    if (orgId === undefined || orgId === null) {
      throw new TenantScopeError("aggregate on a tenant-owned model must start with a $match on orgId");
    }
    assertMatchesCurrentTenant(orgId, "aggregate");
  });

  // "validate" runs before "save" (and before the required-orgId check), so the tenant is filled in first
  schema.pre("validate", function () {
    const doc = this as unknown as { orgId?: unknown; set: (path: string, value: unknown) => void };
    if (doc.orgId === undefined || doc.orgId === null) {
      const ctx = currentTenant();
      if (!ctx) throw new TenantScopeError("cannot save a tenant-owned document without orgId");
      doc.set("orgId", ctx.orgId);
      return;
    }
    assertMatchesCurrentTenant(doc.orgId, "save");
  });

  schema.pre("insertMany", function (next: (err?: Error) => void, docs: unknown[]) {
    try {
      const ctx = currentTenant();
      for (const raw of Array.isArray(docs) ? docs : [docs]) {
        const doc = raw as { orgId?: unknown };
        if (doc.orgId === undefined || doc.orgId === null) {
          if (!ctx) throw new TenantScopeError("cannot insert a tenant-owned document without orgId");
          doc.orgId = ctx.orgId;
        } else {
          assertMatchesCurrentTenant(doc.orgId, "insertMany");
        }
      }
      next();
    } catch (err) {
      next(err as Error);
    }
  });
}
