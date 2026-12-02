import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normaliseHeader } from "@/lib/csv/headers";
import { parseCsv } from "@/lib/csv/parse";
import { clientImportSource, parseClientImportCsv } from "@/lib/clients/import-csv";
import { detectImportSource, sourceCodeForRate, sourceTaxCode } from "@/lib/imports/sources";
import { suggestMapping } from "@/lib/invoices/import/fields";
import { parseInvoiceImport, withoutVat } from "@/lib/invoices/import/parse";

/**
 * The fixtures in tests/fixtures/imports follow the documented Xero
 * import/export templates and QuickBooks Online's standard reports. They
 * weren't captured from either product, so swap in a real export when one
 * is to hand.
 */
const fixture = (name: string) => readFileSync(join(__dirname, "../fixtures/imports", name), "utf8");
const headersOf = (csv: string) => parseCsv(csv)[0];

describe("normaliseHeader", () => {
  it("turns other systems' headers into words", () => {
    expect(normaliseHeader("*InvoiceNumber")).toBe("invoice number");
    expect(normaliseHeader("POAddressLine1")).toBe("po address line 1");
    expect(normaliseHeader("EmailAddress")).toBe("email address");
    expect(normaliseHeader("invoice_date")).toBe("invoice date");
    expect(normaliseHeader("No.")).toBe("no");
    expect(normaliseHeader("Discount %")).toBe("discount %");
  });
});

describe("detectImportSource", () => {
  it("recognises Xero and QuickBooks exports and nothing else", () => {
    expect(detectImportSource("invoices", headersOf(fixture("xero-invoices.csv")))).toBe("xero");
    expect(detectImportSource("invoices", headersOf(fixture("quickbooks-invoice-list.csv")))).toBe("quickbooks");
    expect(detectImportSource("clients", headersOf(fixture("xero-contacts.csv")))).toBe("xero");
    expect(detectImportSource("clients", headersOf(fixture("quickbooks-customers.csv")))).toBe("quickbooks");
    expect(detectImportSource("invoices", ["invoice number", "client name", "issue date", "unit price"])).toBeNull();
    expect(detectImportSource("clients", ["name", "company_name", "email"])).toBeNull();
    // Generic files that share a few words with an export aren't taken for it.
    expect(detectImportSource("invoices", ["Customer", "Invoice no", "Date", "Amount"])).toBeNull();
    expect(detectImportSource("invoices", ["Customer", "No.", "Amount", "Open balance"])).toBeNull();
    expect(detectImportSource("invoices", ["Contact name", "Invoice number", "Unit amount", "Line amount"])).toBeNull();
    expect(detectImportSource("clients", ["Customer", "Company name", "Email"])).toBeNull();
  });
});

describe("sourceTaxCode", () => {
  it("reads Xero and QuickBooks VAT codes", () => {
    expect(sourceTaxCode("20% (VAT on Income)")).toEqual({ code: "standard", rate: 20 });
    expect(sourceTaxCode("5% (VAT on Income)")).toEqual({ code: "reduced", rate: 5 });
    expect(sourceTaxCode("Zero Rated Income")).toEqual({ code: "zero_rated", rate: 0 });
    expect(sourceTaxCode("Exempt Income")).toEqual({ code: "exempt", rate: 0 });
    expect(sourceTaxCode("No VAT")).toEqual({ code: "outside_scope", rate: 0 });
    expect(sourceTaxCode("20.0% S")).toEqual({ code: "standard", rate: 20 });
    expect(sourceTaxCode("5.0% R")).toEqual({ code: "reduced", rate: 5 });
    expect(sourceTaxCode("0.0% Z")).toEqual({ code: "zero_rated", rate: 0 });
    expect(sourceTaxCode("Reverse Charge Expenses (20%)")).toEqual({ code: "reverse_charge", rate: 0 });
    expect(sourceTaxCode("")).toBeNull();
    expect(sourceTaxCode("Something else")).toBeNull();
  });

  it("drops a code that no longer fits the line's rate", () => {
    expect(sourceCodeForRate("standard", 20)).toBe("standard");
    expect(sourceCodeForRate("standard", 5)).toBeUndefined();
    expect(sourceCodeForRate("exempt", 0)).toBe("exempt");
    expect(sourceCodeForRate("exempt", 20)).toBeUndefined();
    expect(sourceCodeForRate(undefined, 20)).toBeUndefined();
  });
});

describe("a Xero sales invoice export", () => {
  const csv = fixture("xero-invoices.csv");
  const mapping = suggestMapping(headersOf(csv), "xero");

  it("maps its columns without help", () => {
    expect(mapping).toMatchObject({
      number: "InvoiceNumber",
      issueDate: "InvoiceDate",
      dueDate: "DueDate",
      clientName: "ContactName",
      clientEmail: "EmailAddress",
      description: "Description",
      quantity: "Quantity",
      unitPrice: "UnitAmount",
      lineNet: "LineAmount",
      lineVat: "TaxAmount",
      taxCode: "TaxType",
      gross: "Total",
      vat: "TaxTotal",
      amountPaid: "InvoiceAmountPaid",
      amountDue: "InvoiceAmountDue",
      status: "Status",
      currency: "Currency",
    });
    // "Reference" stays for the person to decide.
    expect(Object.values(mapping)).not.toContain("Reference");
  });

  it("imports lines with their VAT codes and skips voided invoices", () => {
    const { drafts, skipped } = parseInvoiceImport(csv, mapping, { dateFormat: "dmy", paymentTermsDays: 30 });
    expect(drafts.map((d) => d.invoice.number)).toEqual(["INV-0101", "INV-0102"]);
    expect(skipped.map((s) => s.number)).toContain("INV-0090");
    const [first, second] = drafts.map((d) => d.invoice);
    expect(drafts[0].errors).toEqual([]);
    expect(first).toMatchObject({ issueDate: "2026-04-15", dueDate: "2026-05-15", grossPence: 130_000, vatPence: 20_000 });
    expect(first.lines.map((l) => [l.vatRate, l.taxCode])).toEqual([
      [20, "standard"],
      [0, "zero_rated"],
    ]);
    expect(second.lines[0]).toMatchObject({ vatRate: 0, taxCode: "exempt" });
  });

  it("drops the codes when the company isn't VAT registered", () => {
    const { drafts } = parseInvoiceImport(csv, mapping, { dateFormat: "dmy", paymentTermsDays: 30 });
    expect(withoutVat(drafts[0].invoice).lines.every((l) => l.taxCode === undefined)).toBe(true);
  });
});

describe("a QuickBooks invoice list export", () => {
  const csv = fixture("quickbooks-invoice-list.csv");

  it("maps No. and Amount only when it's known to be QuickBooks", () => {
    expect(suggestMapping(headersOf(csv), "quickbooks")).toMatchObject({
      number: "No.",
      issueDate: "Date",
      dueDate: "Due date",
      clientName: "Customer",
      gross: "Amount",
      amountDue: "Open balance",
    });
    const plain = suggestMapping(headersOf(csv));
    expect(plain.number).toBeUndefined();
    expect(plain.gross).toBeUndefined();
  });

  it("imports each row as an invoice", () => {
    const mapping = suggestMapping(headersOf(csv), "quickbooks");
    const { drafts } = parseInvoiceImport(csv, mapping, { dateFormat: "dmy", paymentTermsDays: 30 });
    expect(drafts.map((d) => [d.invoice.number, d.invoice.grossPence, d.errors])).toEqual([
      ["1001", 120_000, []],
      ["1002", 60_000, []],
    ]);
  });
});

describe("contact exports", () => {
  it("joins a Xero contact's postal address", () => {
    const csv = fixture("xero-contacts.csv");
    expect(clientImportSource(csv)).toBe("xero");
    const rows = parseClientImportCsv(csv);
    expect(rows[0]).toMatchObject({
      name: "Acme Ltd",
      email: "jane@acme.example",
      addressLines: "1 High Street, Suite 2, Sheffield, South Yorkshire, S1 2AB, United Kingdom",
      errors: [],
    });
    expect(rows[1]).toMatchObject({ name: "Studio Co", addressLines: null, errors: [] });
    // Only a street address: it's used rather than lost to the empty postal columns.
    expect(rows[2]).toMatchObject({
      name: "Street Only Ltd",
      addressLines: "4 Mill Lane, Leeds, LS1 4AB, United Kingdom",
      errors: [],
    });
  });

  it("reads a QuickBooks customer list, keeping the customer as the company", () => {
    const csv = fixture("quickbooks-customers.csv");
    expect(clientImportSource(csv)).toBe("quickbooks");
    const rows = parseClientImportCsv(csv);
    expect(rows[0]).toMatchObject({
      name: "Jane Smith",
      companyName: "Acme Ltd",
      email: "jane@acme.example",
      addressLines: "1 High Street, Sheffield, S1 2AB",
    });
    // No person's name: the customer is the name.
    expect(rows[1]).toMatchObject({ name: "Studio Co", companyName: "Studio Co", errors: [] });
  });
});
