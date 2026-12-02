/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-namespace */
declare namespace Express {
  export interface Request {
    user?: {
      _id: string;
      name: string;
      email: string;
      isAdmin: boolean;
      token: string;
    };
    // Set by the FlagPilot tenant middleware: who the request runs as, and that tenant's data plane
    tenant?: import("../services/flagpilotTenantContext").TenantContext;
    models?: import("../services/flagpilotDataPlane").TenantModels;
  }
}
