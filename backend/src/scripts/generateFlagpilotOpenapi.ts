/**
 * Writes backend/openapi/flagpilot-v1.json from the zod schemas.
 *
 *   npm run openapi:generate          write the file
 *   npm run openapi:check             exit 1 if the committed file is out of date
 */
import fs from "fs";
import path from "path";
import { buildFlagpilotV1OpenApiDocument } from "../openapi/flagpilotV1Spec";

export const FLAGPILOT_V1_SPEC_PATH = path.resolve(__dirname, "../../openapi/flagpilot-v1.json");

export function renderFlagpilotV1Spec(): string {
  return `${JSON.stringify(buildFlagpilotV1OpenApiDocument(), null, 2)}\n`;
}

if (require.main === module) {
  const rendered = renderFlagpilotV1Spec();

  if (process.argv.includes("--check")) {
    const current = fs.existsSync(FLAGPILOT_V1_SPEC_PATH) ? fs.readFileSync(FLAGPILOT_V1_SPEC_PATH, "utf8") : "";
    if (current !== rendered) {
      console.error(
        `${path.relative(process.cwd(), FLAGPILOT_V1_SPEC_PATH)} is out of date. Run \`npm run openapi:generate\` and commit the result.`
      );
      process.exit(1);
    }
    console.log("OpenAPI spec is up to date.");
  } else {
    fs.mkdirSync(path.dirname(FLAGPILOT_V1_SPEC_PATH), { recursive: true });
    fs.writeFileSync(FLAGPILOT_V1_SPEC_PATH, rendered);
    console.log(`Wrote ${path.relative(process.cwd(), FLAGPILOT_V1_SPEC_PATH)}`);
  }
}
