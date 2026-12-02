import {
  FLAGPILOT_ORG_STORAGE_KEY,
  getSelectedOrgId,
  setSelectedOrgId,
  shouldSendOrgHeader,
} from "../../../app/lib/flagpilotOrg";

describe("FlagPilot org selection", () => {
  beforeEach(() => localStorage.clear());

  test("sends the org header on dashboard calls only", () => {
    expect(shouldSendOrgHeader("/api/flagpilot/projects")).toBe(true);
    expect(shouldSendOrgHeader("/api/flagpilot/flags?projectId=1")).toBe(true);
    expect(shouldSendOrgHeader("http://localhost:4000/api/flagpilot/environments")).toBe(true);
    // The SDK's tenant comes from its key, and /orgs authorizes per org itself
    expect(shouldSendOrgHeader("/api/flagpilot/v1/evaluate")).toBe(false);
    expect(shouldSendOrgHeader("/api/flagpilot/orgs")).toBe(false);
    expect(shouldSendOrgHeader("/api/posts")).toBe(false);
    expect(shouldSendOrgHeader(undefined)).toBe(false);
  });

  test("stores and clears the selected org", () => {
    expect(getSelectedOrgId()).toBeNull();
    setSelectedOrgId("org_1");
    expect(localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY)).toBe("org_1");
    expect(getSelectedOrgId()).toBe("org_1");
    setSelectedOrgId(null);
    expect(getSelectedOrgId()).toBeNull();
  });
});
