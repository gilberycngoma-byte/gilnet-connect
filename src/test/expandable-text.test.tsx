import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ExpandableText } from "@/components/ui/expandable-text";

describe("ExpandableText", () => {
  it("expands and collapses long record text", () => {
    const text = "Long record details. ".repeat(20);
    render(<ExpandableText text={text} />);

    const paragraph = screen.getByText(/Long record details/);
    const expandButton = screen.getByRole("button", { name: "Expand full text" });
    expect(paragraph.className).toContain("line-clamp-4");

    fireEvent.click(expandButton);
    expect(paragraph.className).not.toContain("line-clamp-4");
    expect(screen.getByRole("button", { name: "Collapse full text" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Collapse full text" }));
    expect(paragraph.className).toContain("line-clamp-4");
  });

  it("does not add a toggle for short text", () => {
    render(<ExpandableText text="A short record detail." />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
