import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ExplainableText } from "./ExplainableText";
import { Explanations } from "./Explanations";

/** jsdom has no layout, so select a node's text through the Selection API. */
function selectText(node: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  range.getBoundingClientRect = () => new DOMRect(10, 10, 50, 10);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

describe("ExplainableText", () => {
  it("offers Explain for a selection and passes the normalized quote", async () => {
    const onExplain = vi.fn();
    render(<ExplainableText text={"Use PRAGMA   user_version\nto track schema."} onExplain={onExplain} />);
    const textNode = screen.getByText(/Use PRAGMA/).firstChild!;
    selectText(textNode, 4, 26);
    fireEvent.mouseUp(screen.getByText(/Use PRAGMA/));

    await userEvent.click(screen.getByRole("button", { name: /Explain/ }));
    expect(onExplain).toHaveBeenCalledWith("PRAGMA user_version");
    expect(screen.queryByRole("button", { name: /Explain/ })).not.toBeInTheDocument();
  });

  it("ignores selections while explaining is disabled", () => {
    render(<ExplainableText text="streaming…" />);
    selectText(screen.getByText("streaming…").firstChild!, 0, 5);
    fireEvent.mouseUp(screen.getByText("streaming…"));
    expect(screen.queryByRole("button", { name: /Explain/ })).not.toBeInTheDocument();
  });

  it("ignores empty selections", () => {
    render(<ExplainableText text="hello" onExplain={() => {}} />);
    window.getSelection()?.removeAllRanges();
    fireEvent.mouseUp(screen.getByText("hello"));
    expect(screen.queryByRole("button", { name: /Explain/ })).not.toBeInTheDocument();
  });
});

describe("Explanations", () => {
  it("shows the quote above its answer", () => {
    render(
      <Explanations
        onRemove={() => {}}
        items={[
          { id: "1", quote: "PRAGMA user_version", status: "done", answer: "A number SQLite stores for you." },
          { id: "2", quote: "other", status: "error", answer: "", error: "timed out" },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("“PRAGMA user_version”A number SQLite stores for you.");
    expect(items[1]).toHaveTextContent("timed out");
  });
});
