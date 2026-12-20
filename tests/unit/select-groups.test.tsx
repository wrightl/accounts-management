// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Select } from "@/components/ui/select";
import { categoryOptions } from "@/components/ui/category-options";
import { categoryOptionGroups } from "@/lib/categories/catalogue";

// jsdom has no layout, so the listbox's scroll-to-highlighted call is a no-op here.
Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

describe("Select with option groups", () => {
  it("lists every grouped option under its heading, and picks one", () => {
    const onChange = vi.fn();
    render(
      <Select aria-label="Category" value="" onChange={onChange}>
        <option value="">No category</option>
        {categoryOptions(categoryOptionGroups("expense"))}
      </Select>,
    );
    fireEvent.click(screen.getByLabelText("Category"));

    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toContain("No category");
    expect(options).toContain("Subsistence");
    expect(options).toContain("Client entertainment");
    expect(screen.getByText("Travel and vehicles")).toBeTruthy();
    expect(screen.getByText("Marketing and entertainment")).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: "Subsistence" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ value: "Subsistence" }) }));
  });
});
