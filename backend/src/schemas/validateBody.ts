import { NextFunction, Request, Response } from "express";
import { ZodTypeAny } from "zod";

/**
 * Validates req.body against a zod schema and replaces it with the parsed value (unknown keys
 * stripped, attributes cleaned). Responds 400 with `{ error }` naming each bad field otherwise.
 * This is what keeps non-string values such as `{ "$ne": null }` out of database queries.
 */
export function validateBody(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      const error = result.error.issues
        .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
        .join("; ");
      return res.status(400).json({ error });
    }
    req.body = result.data;
    return next();
  };
}
