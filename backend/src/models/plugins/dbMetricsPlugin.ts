import { Schema } from "mongoose";
import { recordDbOperation } from "../../observability/metrics";

/**
 * Times every query, aggregate and save on a FlagPilot collection and records it as
 * `flagpilot.db.operation.duration`, labelled with the current tenant and the database it ran
 * on, so a tenant whose queries are slow (or that should move to a dedicated database) stands out.
 * Unlike trace spans this sees every operation, not only sampled requests.
 */

const QUERY_OPS = [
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
  "estimatedDocumentCount",
  "distinct",
] as const;

const START = Symbol("flagpilotDbStart");

type Timed = { [START]?: bigint };

function elapsedSeconds(target: Timed): number | null {
  const start = target[START];
  if (start === undefined) return null;
  delete target[START];
  return Number(process.hrtime.bigint() - start) / 1e9;
}

export function dbMetricsPlugin(schema: Schema): void {
  // Query middleware: `this` is the Query
  for (const op of QUERY_OPS) {
    schema.pre(op as any, function (this: any) {
      (this as Timed)[START] = process.hrtime.bigint();
    });
    const done = function (this: any, error?: unknown) {
      const seconds = elapsedSeconds(this as Timed);
      if (seconds === null) return;
      recordDbOperation(
        {
          collection: this.model?.collection?.collectionName ?? "unknown",
          operation: this.op ?? op,
          database: this.model?.db?.name ?? "unknown",
          error: !!error,
        },
        seconds
      );
    };
    schema.post(op as any, function (this: any) {
      done.call(this);
    });
    schema.post(op as any, function (this: any, error: unknown, _res: unknown, next: (err?: unknown) => void) {
      done.call(this, error);
      next(error);
    } as any);
  }

  // Aggregate middleware: `this` is the Aggregate
  schema.pre("aggregate", function (this: any) {
    (this as Timed)[START] = process.hrtime.bigint();
  });
  schema.post("aggregate", function (this: any) {
    const seconds = elapsedSeconds(this as Timed);
    if (seconds === null) return;
    const model = this._model;
    recordDbOperation(
      {
        collection: model?.collection?.collectionName ?? "unknown",
        operation: "aggregate",
        database: model?.db?.name ?? "unknown",
        error: false,
      },
      seconds
    );
  });

  // Document middleware: `this` is the document
  schema.pre("save", function (this: any) {
    (this as Timed)[START] = process.hrtime.bigint();
  });
  schema.post("save", function (this: any) {
    const seconds = elapsedSeconds(this as Timed);
    if (seconds === null) return;
    const model = this.constructor;
    recordDbOperation(
      {
        collection: model?.collection?.collectionName ?? "unknown",
        operation: "save",
        database: model?.db?.name ?? "unknown",
        error: false,
      },
      seconds
    );
  });
}
