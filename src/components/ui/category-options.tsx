import type { CategoryOptionGroup } from "@/lib/categories/catalogue";

/**
 * `<optgroup>`s of `<option>`s for a category `<Select>`, one heading for each HMRC area.
 * A plain function, not a component: `Select` reads its `<option>` and `<optgroup>`
 * children directly, and can't see inside a component's output.
 */
export function categoryOptions(groups: readonly CategoryOptionGroup[]) {
  return groups.map((g) => (
    <optgroup key={g.group} label={g.group}>
      {g.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </optgroup>
  ));
}
