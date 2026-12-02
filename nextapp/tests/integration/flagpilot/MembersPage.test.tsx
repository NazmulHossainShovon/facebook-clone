import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import FlagpilotMembersPage from "../../../app/flagpilot/settings/members/page";
import apiClient from "../../../app/lib/api-client";
import { FLAGPILOT_ORG_STORAGE_KEY } from "../../../app/lib/flagpilotOrg";

jest.mock("../../../app/lib/api-client");
const mockedApiClient = apiClient as jest.Mocked<typeof apiClient>;

const members = [
  { userId: "user_alice", role: "owner", name: "Alice", email: "alice@example.com" },
  { userId: "user_bob", role: "member", name: "Bob", email: "bob@example.com" },
];

function mockOrgs(role: string) {
  mockedApiClient.get.mockImplementation(async (url: string) => {
    if (url === "/api/flagpilot/orgs") {
      return {
        data: [
          { _id: "user_alice", name: "Personal", isPersonal: true, role: "owner" },
          { _id: "org_acme", name: "Acme", isPersonal: false, role },
        ],
      };
    }
    if (url === "/api/flagpilot/orgs/org_acme/members") return { data: members };
    throw new Error(`unexpected GET ${url}`);
  });
}

describe("FlagPilot members page", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(FLAGPILOT_ORG_STORAGE_KEY, "org_acme");
    localStorage.setItem("user-info", JSON.stringify({ _id: "user_alice" }));
  });

  test("lists the selected org's members", async () => {
    mockOrgs("owner");
    render(<FlagpilotMembersPage />);

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();
    expect(screen.getByText("(you)")).toBeInTheDocument();
  });

  test("lets admins and owners add members by email", async () => {
    mockOrgs("owner");
    mockedApiClient.post.mockResolvedValueOnce({ data: {} });
    render(<FlagpilotMembersPage />);

    fireEvent.change(await screen.findByLabelText(/email of an existing user/i), {
      target: { value: "carol@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(mockedApiClient.post).toHaveBeenCalledWith("/api/flagpilot/orgs/org_acme/members", {
        email: "carol@example.com",
        role: "member",
      });
    });
  });

  test("lets owners change another member's role", async () => {
    mockOrgs("owner");
    mockedApiClient.patch.mockResolvedValueOnce({ data: {} });
    render(<FlagpilotMembersPage />);

    fireEvent.change(await screen.findByLabelText("Role for bob@example.com"), { target: { value: "admin" } });

    await waitFor(() => {
      expect(mockedApiClient.patch).toHaveBeenCalledWith("/api/flagpilot/orgs/org_acme/members/user_bob", {
        role: "admin",
      });
    });
  });

  test("hides member management from plain members", async () => {
    mockOrgs("member");
    render(<FlagpilotMembersPage />);

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.queryByLabelText(/email of an existing user/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Role for bob@example.com")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
  });

  test("shows the server's reason when an action is refused", async () => {
    mockOrgs("owner");
    mockedApiClient.post.mockRejectedValueOnce({
      response: { data: { error: "No user with that email has an account yet" } },
    });
    render(<FlagpilotMembersPage />);

    fireEvent.change(await screen.findByLabelText(/email of an existing user/i), {
      target: { value: "nobody@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No user with that email has an account yet");
  });
});
