import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import OrgSwitcher from "../../../components/flagpilot/OrgSwitcher";
import apiClient from "../../../app/lib/api-client";
import { FLAGPILOT_ORG_STORAGE_KEY } from "../../../app/lib/flagpilotOrg";

jest.mock("../../../app/lib/api-client");
const mockedApiClient = apiClient as jest.Mocked<typeof apiClient>;

const orgs = [
  { _id: "user_1", name: "Alice's workspace", isPersonal: true, role: "owner" },
  { _id: "org_acme", name: "Acme", isPersonal: false, role: "member" },
];

describe("OrgSwitcher", () => {
  const originalLocation = window.location;
  const assign = jest.fn();

  beforeAll(() => {
    Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, assign } });
  });
  afterAll(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockedApiClient.get.mockResolvedValue({ data: orgs });
  });

  test("defaults to the personal org", async () => {
    render(<OrgSwitcher />);
    const select = (await screen.findByLabelText("Organization")) as HTMLSelectElement;
    expect(select.value).toBe("user_1");
    expect(screen.getByRole("option", { name: "Alice's workspace (personal)" })).toBeInTheDocument();
  });

  test("switching org stores it and reloads the projects list", async () => {
    render(<OrgSwitcher />);
    fireEvent.change(await screen.findByLabelText("Organization"), { target: { value: "org_acme" } });

    expect(localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY)).toBe("org_acme");
    expect(assign).toHaveBeenCalledWith("/flagpilot");
  });

  test("switching back to the personal org clears the selection", async () => {
    localStorage.setItem(FLAGPILOT_ORG_STORAGE_KEY, "org_acme");
    render(<OrgSwitcher />);
    fireEvent.change(await screen.findByLabelText("Organization"), { target: { value: "user_1" } });

    expect(localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY)).toBeNull();
  });

  test("forgets a selected org the user no longer belongs to", async () => {
    localStorage.setItem(FLAGPILOT_ORG_STORAGE_KEY, "org_gone");
    render(<OrgSwitcher />);
    await screen.findByLabelText("Organization");
    await waitFor(() => expect(localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY)).toBeNull());
  });

  test("creates a new organization and switches to it", async () => {
    mockedApiClient.post.mockResolvedValueOnce({ data: { _id: "org_new", name: "Globex" } });
    render(<OrgSwitcher />);
    fireEvent.change(await screen.findByLabelText("Organization"), { target: { value: "__new__" } });

    fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: " Globex " } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(mockedApiClient.post).toHaveBeenCalledWith("/api/flagpilot/orgs", { name: "Globex" });
      expect(localStorage.getItem(FLAGPILOT_ORG_STORAGE_KEY)).toBe("org_new");
    });
  });
});
