import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BackupCard } from "./BackupCard";

const createBackup = vi.fn(async (_pw: string) => ({ path: "C:/Downloads/carryover-backup-1.carryover", bytes: 2_097_152 }));
const restoreBackup = vi.fn(async (_b: Uint8Array, _pw: string) => {});
vi.mock("@/lib/api", () => ({
  api: {
    createBackup: (pw: string) => createBackup(pw),
    restoreBackup: (b: Uint8Array, pw: string) => restoreBackup(b, pw),
  },
}));

describe("BackupCard", () => {
  it("checks the password before creating a backup", async () => {
    render(<BackupCard />);
    await userEvent.type(screen.getByLabelText("Backup password"), "short");
    await userEvent.click(screen.getByRole("button", { name: /Create backup/ }));
    expect(screen.getByText(/at least 8 characters/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Backup password"), "-but-longer");
    await userEvent.type(screen.getByLabelText("Repeat password"), "different!!");
    await userEvent.click(screen.getByRole("button", { name: /Create backup/ }));
    expect(screen.getByText(/don't match/)).toBeInTheDocument();
    expect(createBackup).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText("Repeat password"));
    await userEvent.type(screen.getByLabelText("Repeat password"), "short-but-longer");
    await userEvent.click(screen.getByRole("button", { name: /Create backup/ }));
    expect(createBackup).toHaveBeenCalledWith("short-but-longer");
    expect(await screen.findByText(/Saved 2.0 MB to C:\/Downloads/)).toBeInTheDocument();
  });

  it("asks before replacing data on restore", async () => {
    render(<BackupCard />);
    const file = new File([new Uint8Array([1, 2, 3])], "b.carryover");
    await userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
    await userEvent.type(screen.getByLabelText("Restore password"), "my-password");
    await userEvent.click(screen.getByRole("button", { name: "Restore…" }));
    expect(screen.getByRole("alertdialog", { name: "Replace your data?" })).toHaveTextContent("before-restore");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(restoreBackup).not.toHaveBeenCalled();
  });
});
