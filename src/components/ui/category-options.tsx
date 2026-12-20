import type { CategoryOptionGroup } from "@/lib/categories/catalogue";

/** `<option>`s for a category `<Select>`, under a heading for each HMRC area. */
export function CategoryOptions({ groups }: { groups: readonly CategoryOptionGroup[] }) {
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
