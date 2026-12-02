module.exports = {
  env: {
    es2016: true,
    node: true,
  },
  extends: ["eslint:recommended", "plugin:@typescript-eslint/recommended"],
  parser: "@typescript-eslint/parser",
  parserOptions: {
    ecmaVersion: "es2016",
    sourceType: "module",
  },
  plugins: ["@typescript-eslint"],
  rules: {
    "no-undef": "error",
  },
  overrides: [
    {
      // FlagPilot handlers and services must reach tenant data through req.models /
      // getTenantModels(), never the pool-bound model files, so tenants can move to a
      // dedicated database (bridge) without handler changes. Type-only imports are fine.
      files: ["src/routers/flagpilot/**/*.ts", "src/services/flagpilot*.ts"],
      excludedFiles: ["src/services/flagpilotDataPlane.ts"],
      rules: {
        "@typescript-eslint/no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "**/models/flagpilotProjectModel",
                  "**/models/flagpilotEnvironmentModel",
                  "**/models/flagpilotFeatureFlagModel",
                  "**/models/flagpilotEvaluationLogModel",
                  "**/models/flagpilotTrackedEventModel",
                ],
                message: "Use the tenant's models (req.models / getTenantModels) instead of the pool-bound model.",
                allowTypeImports: true,
              },
            ],
          },
        ],
      },
    },
  ],
};
