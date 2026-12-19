import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import FlagpilotIndex from "../../../app/flagpilot/page";
import apiClient from "../../../app/lib/api-client";

jest.mock("../../../app/lib/api-client");
const mockedApiClient = apiClient as jest.Mocked<typeof apiClient>;

describe("FlagpilotIndex Projects Page Integration Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("renders empty state when no projects exist", async () => {
    mockedApiClient.get.mockResolvedValueOnce({ data: [] });

    render(<FlagpilotIndex />);

    expect(screen.getByText("Loading...")).toBeInTheDocument();

    expect(
      await screen.findByText('No projects yet. Click "Create Project" to add one.')
    ).toBeInTheDocument();
  });

  test("fetches and displays list of projects", async () => {
    const projects = [
      { _id: "p1", name: "Project Alpha" },
      { _id: "p2", name: "Project Beta" },
    ];
    mockedApiClient.get.mockResolvedValueOnce({ data: projects });

    render(<FlagpilotIndex />);

    expect(await screen.findByText("Project Alpha")).toBeInTheDocument();
    expect(screen.getByText("Project Beta")).toBeInTheDocument();
    // Keys are stored hashed and never listed
    expect(screen.queryByText(/API key:/)).not.toBeInTheDocument();
  });

  test("shows a new project's SDK key once after creating it", async () => {
    mockedApiClient.get.mockResolvedValueOnce({ data: [] });
    mockedApiClient.post.mockResolvedValueOnce({
      data: { _id: "p3", name: "Project Gamma", apiKey: "fp_live_0123456789abcdef0123456789abcdef" },
    });

    render(<FlagpilotIndex />);
    await screen.findByText('No projects yet. Click "Create Project" to add one.');

    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    fireEvent.change(screen.getByLabelText(/project name/i), { target: { value: "Project Gamma" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Production SDK key for Project Gamma")).toBeInTheDocument();
    expect(screen.getByText("fp_live_0123456789abcdef0123456789abcdef")).toBeInTheDocument();
    expect(screen.getByText("Project Gamma")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("fp_live_0123456789abcdef0123456789abcdef")).not.toBeInTheDocument();
  });

  test("opens CreateProjectModal when Create Project button is clicked", async () => {
    mockedApiClient.get.mockResolvedValueOnce({ data: [] });

    render(<FlagpilotIndex />);
    await screen.findByText('No projects yet. Click "Create Project" to add one.');

    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));

    expect(screen.getByRole("heading", { name: "Create Project" })).toBeInTheDocument();
  });
});
