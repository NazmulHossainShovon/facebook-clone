import mongoose, { Model } from "mongoose";

/**
 * Test-only: wraps a tenant-owned model so the queries tests run directly against the database
 * (to inspect or seed state) skip the tenant-scope guard. App code never gets this escape hatch.
 */
export function unscoped<M extends Model<any>>(model: M): M {
  return new Proxy(model, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function" || prop === "constructor") return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        if (result instanceof mongoose.Query) {
          result.setOptions({ skipTenantScope: true });
        } else if (result instanceof mongoose.Aggregate) {
          result.option({ skipTenantScope: true } as Record<string, unknown>);
        }
        return result;
      };
    },
  });
}
