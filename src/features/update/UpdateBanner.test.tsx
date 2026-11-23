import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UpdateBanner } from "./UpdateBanner";

const downloadAndInstall = vi.fn(async (cb: (e: unknown) => void) => {
  cb({ event: "Started", data: { contentLength: 100 } });
  cb({ event: "Progress", data: { chunkLength: 100 } });
});
const relaunch = vi.fn(async () => {});
let next: unknown = { version: "0.1.3", downloadAndInstall };
vi.mock("@tauri-apps/plugin-updater", () => ({ check: async () => next }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: () => relaunch() }));
vi.mock("@/lib/api", () => ({ isDemo: () => false }));

describe("UpdateBanner", () => {
  it("offers an available update and installs it only when asked", async () => {
    render(<UpdateBanner />);
    expect(await screen.findByText("Carryover 0.1.3 is available.")).toBeInTheDocument();
    expect(downloadAndInstall).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    expect(downloadAndInstall).toHaveBeenCalled();
    expect(relaunch).toHaveBeenCalled();
  });

  it("stays hidden when the app is up to date", async () => {
    next = null;
    const { container } = render(<UpdateBanner />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });
});
