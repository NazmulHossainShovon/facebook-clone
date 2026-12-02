import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import EnvironmentsPanel from "../../../components/flagpilot/EnvironmentsPanel";
import apiClient from "../../../app/lib/api-client";

jest.mock("../../../app/lib/api-client");
const mockedApiClient = apiClient as jest.Mocked<typeof apiClient>;

const environments = [
  { _id: "env_prod", name: "Production", isProduction: true, keyPrefix: "fp_live_ab12cd" },
  { _id: "env_stage", name: "Staging", isProduction: false, keyPrefix: "fp_test_ef34gh" },
];

function mockApi(role: string) {
  mockedApiClient.get.mockImplementation(async (url: string) => {
    if (url === "/api/flagpilot/orgs") {
      return { data: [{ _id: "user_1", name: "Personal", isPersonal: true, role }] };
    }
    if (url === "/api/flagpilot/projects/proj_1/environments") return { data: environments };
    throw new Error(`unexpected GET ${url}`);
  });
}

describe("EnvironmentsPanel", () => {
  let confirmSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    confirmSpy = jest.spyOn(window, "confirm").mockReturnValue(true);
  });
  afterEach(() => confirmSpy.mockRestore());

  test("lists environments with key prefixes, never full keys", async () => {
    mockApi("owner");
    render(<EnvironmentsPanel projectId="proj_1" />);

    expect(await screen.findByText("Staging")).toBeInTheDocument();
    expect(screen.getByText("fp_live_ab12cd…")).toBeInTheDocument();
    expect(screen.getByText("fp_test_ef34gh…")).toBeInTheDocument();
    expect(screen.getAllByText("Production")).toHaveLength(2); // name + badge
  });

  test("rotating a key shows the new key once", async () => {
    mockApi("admin");
    mockedApiClient.post.mockResolvedValueOnce({
      data: { _id: "env_stage", name: "Staging", apiKey: "fp_test_ffffffffffffffffffffffffffffffff" },
    });
    render(<EnvironmentsPanel projectId="proj_1" />);

    const rotateButtons = await screen.findAllByRole("button", { name: "Rotate key" });
    fireEvent.click(rotateButtons[1]);

    await waitFor(() =>
      expect(mockedApiClient.post).toHaveBeenCalledWith("/api/flagpilot/environments/env_stage/rotate-key")
    );
    expect(await screen.findByText("New Staging SDK key")).toBeInTheDocument();
    expect(screen.getByText("fp_test_ffffffffffffffffffffffffffffffff")).toBeInTheDocument();
    expect(confirmSpy).toHaveBeenCalled();
  });

  test("does nothing when the rotation is not confirmed", async () => {
    mockApi("owner");
    confirmSpy.mockReturnValue(false);
    render(<EnvironmentsPanel projectId="proj_1" />);

    fireEvent.click((await screen.findAllByRole("button", { name: "Rotate key" }))[0]);
    expect(mockedApiClient.post).not.toHaveBeenCalled();
  });

  test("hides key management from plain members", async () => {
    mockApi("member");
    render(<EnvironmentsPanel projectId="proj_1" />);

    expect(await screen.findByText("Staging")).toBeInTheDocument();
    await waitFor(() => expect(mockedApiClient.get).toHaveBeenCalledWith("/api/flagpilot/orgs"));
    expect(screen.queryByRole("button", { name: "Rotate key" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add environment" })).not.toBeInTheDocument();
  });
});
