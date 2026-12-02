import { detectImportSource, type ImportSource } from "@/lib/imports/sources";
import { normaliseHeader } from "@/lib/csv/headers";
import { parseCsv } from "@/lib/csv/parse";

export type ParsedClientImportRow = {
  rowNumber: number;
  name: string;
  companyName: string | null;
  email: string | null;
  addressLines: string | null;
  notes: string | null;
  /** Matched existing client id when previewing against DB (set at commit). */
  existingClientId?: string | null;
  action: "create" | "update" | "skip_duplicate_in_file";
  errors: string[];
};

/**
 * Header aliases, as {@link normaliseHeader} writes them, in priority order.
 * They cover Alfa's template, Xero's contacts export ("*ContactName",
 * "EmailAddress", "POAddressLine1") and QuickBooks' Customer Contact List
 * ("Customer", "Full name", "Billing address").
 */
const FIELD_ALIASES = {
  name: ["name", "contact name", "full name", "contact", "display name", "customer"],
  company_name: ["company name", "company", "customer"],
  email: ["email", "email address", "e mail"],
  address_lines: ["address lines", "address", "billing address"],
  notes: ["notes", "note"],
} as const;

type ClientField = keyof typeof FIELD_ALIASES;

/**
 * The ways an export splits an address over columns, in order of preference,
 * each with its parts in the order they're joined. Xero gives a postal (PO)
 * and a street (SA) address; each row uses the first style it has filled in,
 * so a contact with only a street address keeps it.
 */
const ADDRESS_STYLES: readonly (readonly (readonly string[])[])[] = [
  ["po address line 1", "po address line 2", "po address line 3", "po address line 4", "po city", "po region", "po postal code", "po country"].map((h) => [h]),
  ["sa address line 1", "sa address line 2", "sa address line 3", "sa address line 4", "sa city", "sa region", "sa postal code", "sa country"].map((h) => [h]),
  [["billing street"], ["billing city"], ["billing county", "billing state"], ["billing postcode", "billing zip"], ["billing country"]],
  [
    ["address line 1", "street"],
    ["address line 2"],
    ["address line 3"],
    ["address line 4"],
    ["city", "town"],
    ["county", "region"],
    ["postcode", "post code", "postal code"],
    ["country"],
  ],
];

function columnFor(headers: string[], aliases: readonly string[]): number | null {
  for (const alias of aliases) {
    const index = headers.indexOf(alias);
    if (index >= 0) return index;
  }
  return null;
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export const CLIENT_IMPORT_TEMPLATE_CSV = `name,company_name,email,address_lines,notes
Jane Smith,Acme Ltd,jane@acme.example,"1 High Street, London",Preferred contact
`;

/**
 * Parse a clients CSV. Dedupes within the file by email, else company+name.
 * Later duplicates are marked skip_duplicate_in_file.
 */
export function parseClientImportCsv(csvText: string): ParsedClientImportRow[] {
  const table = parseCsv(csvText);
  if (table.length < 2) return [];

  const headers = table[0].map(normaliseHeader);
  const colIndex = new Map<ClientField, number>();
  for (const field of Object.keys(FIELD_ALIASES) as ClientField[]) {
    const index = columnFor(headers, FIELD_ALIASES[field]);
    // QuickBooks' "Customer" is the company when a person's name sits elsewhere.
    if (index != null && !(field === "company_name" && index === colIndex.get("name"))) colIndex.set(field, index);
  }
  // A single address column wins; otherwise join the parts an export splits it into.
  const addressStyles = colIndex.has("address_lines")
    ? []
    : ADDRESS_STYLES.map((parts) =>
        parts.map((aliases) => columnFor(headers, aliases)).filter((i): i is number => i != null),
      ).filter((columns) => columns.length > 0);

  const seenEmails = new Set<string>();
  const seenKeys = new Set<string>();
  const rows: ParsedClientImportRow[] = [];

  for (let lineIdx = 1; lineIdx < table.length; lineIdx++) {
    const cols = table[lineIdx];
    const get = (key: ClientField) => {
      const idx = colIndex.get(key);
      return idx == null ? "" : (cols[idx] ?? "").trim();
    };

    const errors: string[] = [];
    // A business with no contact person goes in under its company name.
    const name = get("name") || get("company_name");
    if (!name) errors.push("Missing name");
    else if (name.length > 200) errors.push("Name is too long");

    const companyNameRaw = get("company_name");
    const companyName = companyNameRaw ? companyNameRaw.slice(0, 200) : null;

    const emailRaw = get("email");
    let email: string | null = null;
    if (emailRaw) {
      if (!isValidEmail(emailRaw)) errors.push(`Invalid email: ${emailRaw}`);
      else email = emailRaw.toLowerCase();
    }

    const addressCells = (columns: number[]) => columns.map((i) => (cols[i] ?? "").trim()).filter(Boolean);
    const addressLines =
      get("address_lines") ||
      addressCells(addressStyles.find((columns) => addressCells(columns).length > 0) ?? []).join(", ") ||
      null;
    const notes = get("notes") || null;

    let action: ParsedClientImportRow["action"] = "create";
    if (email && seenEmails.has(email)) {
      action = "skip_duplicate_in_file";
      errors.push("Duplicate email earlier in this file");
    } else if (!email) {
      const key = `${(companyName ?? "").toLowerCase()}|${name.toLowerCase()}`;
      if (name && seenKeys.has(key)) {
        action = "skip_duplicate_in_file";
        errors.push("Duplicate name/company earlier in this file");
      } else if (name) {
        seenKeys.add(key);
      }
    }
    if (email && action === "create") seenEmails.add(email);

    rows.push({
      rowNumber: lineIdx + 1,
      name,
      companyName,
      email,
      addressLines,
      notes,
      action,
      errors,
    });
  }

  return rows;
}

/** The software a clients file came from, when it's recognised. */
export function clientImportSource(csvText: string): ImportSource | null {
  const table = parseCsv(csvText);
  return table.length ? detectImportSource("clients", table[0]) : null;
}

export function clientImportHasErrors(rows: ParsedClientImportRow[]): boolean {
  return rows.some(
    (r) => r.errors.length > 0 && r.action !== "skip_duplicate_in_file",
  );
}

/** Rows that should be written (create or update). */
export function clientImportCommitRows(
  rows: ParsedClientImportRow[],
): ParsedClientImportRow[] {
  return rows.filter(
    (r) =>
      r.errors.length === 0 &&
      (r.action === "create" || r.action === "update"),
  );
}

export function parseClientImportCsvFile(formData: FormData):
  | { ok: true; data: { file: File } }
  | { ok: false; error: string; fieldErrors: Record<string, string> } {
  const file = formData.get("csv");
  if (!(file instanceof File) || file.size === 0) {
    return {
      ok: false,
      error: "Choose a CSV file",
      fieldErrors: { csv: "Choose a CSV file" },
    };
  }
  if (file.size > 2 * 1024 * 1024) {
    return {
      ok: false,
      error: "CSV must be under 2 MB",
      fieldErrors: { csv: "CSV must be under 2 MB" },
    };
  }
  return { ok: true, data: { file } };
}
