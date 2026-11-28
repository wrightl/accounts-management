import { describe, expect, it } from "vitest";
import { companySettingsRawFromFormData, parseCompanySettingsInput } from "@/lib/settings/schema";

const base = {
  name: "Acme",
  legalName: "Acme Ltd",
  companyNumber: "",
  utr: "",
  vatRegistered: "on",
  vatNumber: "GB434031494",
  defaultVatRate: "20",
  addressLines: "",
  email: "",
  bankAccountName: "",
  sortCode: "",
  accountNumber: "",
  financialYearStartMonth: "4",
  invoiceNumberPrefix: "DD",
  quoteNumberPrefix: "Q",
  orderNumberPrefix: "O",
  creditNoteNumberPrefix: "CN",
  invoicePaymentTermsDays: "14",
  defaultMileageRatePence: "45",
  bankProvider: "starling",
  bankName: "",
};

describe("the VAT accounting scheme setting", () => {
  it("keeps each scheme as chosen", () => {
    for (const scheme of ["standard", "cash", "flat_rate"] as const) {
      const result = parseCompanySettingsInput({ ...base, vatAccountingScheme: scheme });
      expect(result.ok && result.data.vatAccountingScheme).toBe(scheme);
    }
  });

  it("treats a form without the field as standard", () => {
    const result = parseCompanySettingsInput(base);
    expect(result.ok && result.data.vatAccountingScheme).toBe("standard");
    const form = new FormData();
    expect(companySettingsRawFromFormData(form).vatAccountingScheme).toBe("standard");
  });

  // The scheme decides whether Alfa works out the VAT return, so a bad value
  // must be refused (and nothing saved) rather than quietly become standard.
  it("refuses a value that isn't a scheme", () => {
    for (const bad of ["annual", "", "STANDARD"]) {
      const result = parseCompanySettingsInput({ ...base, vatAccountingScheme: bad });
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.fieldErrors?.vatAccountingScheme).toBe("Choose a VAT accounting scheme");
    }
  });
});
