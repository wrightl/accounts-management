// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { focusFirstFieldError } from "@/components/ui/focus-first-field-error";

describe("focusFirstFieldError", () => {
  // jsdom has neither matchMedia nor scrollIntoView. The focus runs two
  // frames after a form renders, so it can land after a test has finished;
  // it must not throw there.
  it("focuses the first invalid field without matchMedia or scrollIntoView", () => {
    expect(typeof window.matchMedia).not.toBe("function");
    const root = document.createElement("form");
    root.innerHTML = '<input id="a" /><input id="b" aria-invalid="true" />';
    document.body.append(root);
    expect(() => focusFirstFieldError(root)).not.toThrow();
    expect(document.activeElement?.id).toBe("b");
    root.remove();
  });
});
