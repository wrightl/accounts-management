"use client";

import { Check, Trash2, X } from "lucide-react";
import { ClientSelect } from "@/components/clients/client-select";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useAlert } from "@/components/ui/alert-dialog";
import { FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { FormStickyActions } from "@/components/ui/form-sticky-actions";
import { scheduleFocusFirstFieldError } from "@/components/ui/focus-first-field-error";
import { preventResetSubmit } from "@/components/ui/prevent-reset-submit";
import { useFieldErrors } from "@/components/ui/use-field-errors";
import { useUnsavedChangesGuard } from "@/components/ui/use-unsaved-changes-guard";
import { MILEAGE_CATEGORY } from "@/lib/expenses/categories";
import { categoryOptionGroups, findCategory } from "@/lib/categories/catalogue";
import { categoryOptions } from "@/components/ui/category-options";

import {
  HOME_CATEGORY,
  homeClaimDate,
  MAX_HOME_WEEKS,
  priceHomeClaim,
  type HomeBasis,
} from "@/lib/expenses/home";
import {
  FULL_RATE_MILES,
  fullRateMilesLeft,
  hmrcMileageRatePence,
  mileageParts,
  priceMileageClaim,
  suggestedMileageRatePence,
  VEHICLE_LABELS,
  VEHICLE_TYPES,
  vehicleError,
  vehicleTypeOf,
  type MileageClaimed,
  type MileagePolicy,
  type VehicleType,
} from "@/lib/expenses/mileage";
import {
  createExpense,
  updateExpense,
  updateExpenseCoverDates,
  deleteExpense,
  uploadReceipt,
  approveExpense,
  rejectExpense,
  fetchExpenseExchangeRate,
  type CreateExpenseResult,
} from "@/actions/expenses";
import { expenseCurrencySymbol, formatGBP, penceToPounds, poundsToPence } from "@/lib/money";
import { useReportExpenseSummary } from "@/components/expenses/expense-summary";
import { ReceiptUploadField } from "@/components/expenses/receipt-upload-field";
import { RECEIPT_UPLOAD_FAILED_MESSAGE } from "@/lib/expenses/receipt-file";
import { isForeignCurrency, type ReceiptExtraction } from "@/lib/expenses/receipt-parse";
import {
  EXPENSE_CURRENCIES,
  expectedGbpPenceFromForeign,
  expenseOriginalAmount,
  needsAmountCheck,
} from "@/lib/expenses/currency";
import {
  TaxCodeField,
  choiceFromLineTax,
  lineTaxFromChoice,
} from "@/components/documents/tax-code-field";
import type { TaxCode } from "@/lib/tax-codes";
import { vatFromInclusiveGross } from "@/lib/vat";
import { vatDiffersFromDerived } from "@/lib/expenses/vat-amount";
import {
  expenseRawFromFormData,
  normalizeExpensePaymentFields,
  coverDatesError,
  parseExpenseInput,
} from "@/lib/expenses/schema";
import { useDateFormat } from "@/components/date-format-provider";
import { formatIsoDate } from "@/lib/dates";
import { PAGE_WIDTH } from "@/components/ui/page-width";

const EXPENSE_CATEGORY_GROUPS = categoryOptionGroups("expense");

/** The last day of the 12 months starting on `iso`: 2026-03-10 gives 2027-03-09. */
function dayBeforeNextYear(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

type ExpenseStatusOption = "" | "recorded" | "reimbursable" | "company_paid";

const NO_MILEAGE_CLAIMED: readonly MileageClaimed[] = [];

export function ExpenseForm({
  mode,
  expense,
  founders,
  clients,
  canWrite,
  defaultStatus = "",
  mileagePolicy,
  mileageClaimed = NO_MILEAGE_CLAIMED,
  soleTrader = false,
  defaultDriverId = null,
  receiptOcrProvider = "local",
  receiptOcrModel,
  vatRegistered = false,
  orders = [],
  defaultClientId,
  defaultOrderId,
  rebilledOn,
  defaultVatRate = 0,
  fromBankTransaction,
  linkedToBank = false,
  listHref = "/expenses",
  returnHref,
  receiptCount,
  suggestedApproveStatus = null,
}: {
  mode: "create" | "edit";
  expense?: {
    id: string;
    description: string;
    category: string | null;
    spentAt: string | null;
    amountPence: number;
    detectedCurrency?: string | null;
    originalAmountMinor?: number | null;
    vatRate?: number;
    taxCode?: string | null;
    vatPence?: number;
    /** Where vatPence came from: worked out, read from the receipt, or typed. */
    vatPenceSource?: string;
    /** The VAT a receipt showed, in pence, when one was read. */
    receiptVatPence?: number | null;
    status: string;
    source?: string;
    billable: boolean;
    clientId: string | null;
    orderId?: string | null;
    paidByUserId: string | null;
    submittedByUserId?: string | null;
    mileageMiles?: number | null;
    mileageRatePence?: number | null;
    vehicleType?: string | null;
    lowerRateMiles?: number | null;
    lowerRatePence?: number | null;
    homeMonth?: string | null;
    homeHours?: number | null;
    homeWeeks?: number | null;
    homeWorkerId?: string | null;
    coversFrom?: string | null;
    coversTo?: string | null;
  };
  founders: { id: string; name: string | null; email: string }[];
  clients: { id: string; name: string; companyName?: string | null }[];
  /** Orders the expense can be tagged to. */
  orders?: { id: string; number: string; clientId: string; clientName: string }[];
  /** Pre-selected tags for a new expense, e.g. from an order page. */
  defaultClientId?: string | null;
  defaultOrderId?: string | null;
  /** The invoice that recharges this expense, if any. */
  rebilledOn?: { invoiceId: string; number: string } | null;
  canWrite: boolean;
  /** Pre-selected status for a new expense, e.g. "reimbursable" when a founder paid. */
  defaultStatus?: ExpenseStatusOption;
  /** How this business sets mileage rates: HMRC's by journey date, or its own for a company. */
  mileagePolicy: MileagePolicy;
  /** Sole traders claim use of home by the hours worked; companies by the week or month. */
  soleTrader?: boolean;
  /** Full rate car and van miles in the business's other claims, by person and tax year. */
  mileageClaimed?: readonly MileageClaimed[];
  /** Whose miles they are when nobody is picked as the payer. */
  defaultDriverId?: string | null;
  receiptOcrProvider?: string;
  receiptOcrModel?: string;
  vatRegistered?: boolean;
  defaultVatRate?: number;
  /** New expense for a bank debit: pre-filled from it and linked on save. */
  fromBankTransaction?: {
    id: string;
    description: string;
    bookedAt: string;
    amountPence: number;
    /** The payment's bank label, where it is also an expense category. */
    category?: string | null;
    summary: string;
  } | null;
  /** Settled by a confirmed bank match: amount, date and status are fixed. */
  linkedToBank?: boolean;
  /** The remembered (filtered) expenses list to return to after delete or reject. */
  listHref?: string;
  /** New expense started from a bank payment on another page: where to go back to on save. */
  returnHref?: string | null;
  /** Receipts on the expense; approving one with none asks for confirmation. */
  receiptCount?: number;
  /** How a pending emailed expense was probably paid, to pre-select on approval. */
  suggestedApproveStatus?: "reimbursable" | "company_paid" | null;
}) {
  const router = useRouter();
  const { confirm } = useAlert();
  const {
    fieldErrors,
    error,
    clearAll,
    clearField,
    applyFail,
  } = useFieldErrors();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const today = new Date().toISOString().slice(0, 10);
  const dateFormat = useDateFormat();
  const [description, setDescription] = useState(
    expense?.description ?? fromBankTransaction?.description ?? "",
  );
  const [spentAt, setSpentAt] = useState(
    expense?.spentAt ?? fromBankTransaction?.bookedAt ?? today,
  );
  const [pendingReceipt, setPendingReceipt] = useState<File | null>(null);
  const [billable, setBillable] = useState(expense?.billable ?? false);
  const [coversFrom, setCoversFrom] = useState(expense?.coversFrom ?? "");
  const [coversTo, setCoversTo] = useState(expense?.coversTo ?? "");
  const [projectClientId, setProjectClientId] = useState(
    expense?.clientId ?? defaultClientId ?? "",
  );
  const [projectOrderId, setProjectOrderId] = useState(
    expense?.orderId ?? defaultOrderId ?? "",
  );
  const orderChoices = projectClientId
    ? orders.filter((o) => o.clientId === projectClientId)
    : orders;
  const [category, setCategory] = useState(expense?.category ?? fromBankTransaction?.category ?? "");
  const [useMileage, setUseMileage] = useState(Boolean(expense?.mileageMiles));
  const [mileageMiles, setMileageMiles] = useState(
    expense?.mileageMiles != null ? String(expense.mileageMiles) : "",
  );
  const savedHomeMonth = expense?.homeMonth ?? null;
  // Existing use of home expenses with no month were entered at actual cost.
  const [homeFlatRate, setHomeFlatRate] = useState(expense ? savedHomeMonth != null : true);
  const [homeMonth, setHomeMonth] = useState((savedHomeMonth ?? spentAt).slice(0, 7));
  const [homeHours, setHomeHours] = useState(expense?.homeHours != null ? String(expense.homeHours) : "");
  const [homeWeeks, setHomeWeeks] = useState(expense?.homeWeeks != null ? String(expense.homeWeeks) : "");
  const [homeWorkerId, setHomeWorkerId] = useState(() => {
    if (expense?.homeWorkerId) return expense.homeWorkerId;
    if (founders.length === 1) return founders[0].id;
    return founders.some((f) => f.id === defaultDriverId) ? defaultDriverId! : "";
  });
  // A claim already saved keeps its rate until someone changes it. A new
  // claim follows the journey date: HMRC's rate, or the company's own.
  const savedRatePence = expense?.mileageRatePence ?? null;
  const [rateEdited, setRateEdited] = useState(savedRatePence != null);
  const [rateInput, setRateInput] = useState(savedRatePence != null ? String(savedRatePence) : "");
  const [useHmrcRate, setUseHmrcRate] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleType>(vehicleTypeOf(expense?.vehicleType));
  const savedVehicle = vehicleTypeOf(expense?.vehicleType);
  const hmrcRateForDate = hmrcMileageRatePence(spentAt, vehicle);
  const savedClaimUnchanged =
    savedRatePence != null &&
    savedVehicle === vehicle &&
    expense?.spentAt === spentAt &&
    expense?.mileageMiles === Math.round(Number(mileageMiles));
  const mileageRatePence = mileagePolicy.rateEditable
    ? rateEdited
      ? rateInput
      : String(suggestedMileageRatePence(mileagePolicy, spentAt, vehicle))
    : String(savedClaimUnchanged && !useHmrcRate ? savedRatePence : hmrcRateForDate);
  const [amountPounds, setAmountPounds] = useState(() => {
    if (expense) return String(penceToPounds(expense.amountPence));
    if (fromBankTransaction) return String(penceToPounds(fromBankTransaction.amountPence));
    return "";
  });
  // The rate always follows the code, so an expense saved at a rate that
  // isn't a UK rate shows (and saves) the code its rate implies.
  const initialTax = lineTaxFromChoice(
    choiceFromLineTax({
      vatRate: expense?.vatRate ?? (vatRegistered ? defaultVatRate : 0),
      taxCode: expense?.taxCode,
    }),
  );
  const [vatRate, setVatRate] = useState(vatRegistered ? initialTax.vatRate : 0);
  const [taxCode, setTaxCode] = useState<TaxCode>(initialTax.taxCode);
  // A VAT figure read from the receipt or typed; null works it out from the rate.
  const [vatEntry, setVatEntry] = useState<{ source: "receipt" | "manual"; pounds: string } | null>(() => {
    if ((expense?.vatPenceSource === "receipt" || expense?.vatPenceSource === "manual") && expense.vatPence != null) {
      return { source: expense.vatPenceSource, pounds: penceToPounds(expense.vatPence).toFixed(2) };
    }
    // An emailed expense awaiting review starts on its receipt's figure, as nobody has chosen yet.
    if (expense?.status === "pending" && expense.receiptVatPence != null) {
      return { source: "receipt", pounds: penceToPounds(expense.receiptVatPence).toFixed(2) };
    }
    return null;
  });
  const [receiptVatPence, setReceiptVatPence] = useState<number | null>(expense?.receiptVatPence ?? null);
  // Only guess who paid when there's a single founder to choose from;
  // otherwise the reviewer must pick, so a wrong payee isn't reimbursed.
  const defaultPayee = founders.length === 1 ? founders[0].id : "";
  const [paidByUserId, setPaidByUserId] = useState(() => {
    if (expense?.status === "pending" && suggestedApproveStatus === "company_paid") return "";
    // The sender says they paid, so they are the one to pay back.
    if (expense?.status === "pending" && suggestedApproveStatus === "reimbursable") {
      return expense.paidByUserId ?? expense.submittedByUserId ?? defaultPayee;
    }
    return expense?.paidByUserId ?? defaultPayee;
  });
  const isPending = expense?.status === "pending";
  const isEmailSubmission = expense?.source === "email";
  const savedOriginal = expense
    ? expenseOriginalAmount({
        detectedCurrency: expense.detectedCurrency ?? null,
        originalAmountMinor: expense.originalAmountMinor ?? null,
      })
    : null;
  const [currency, setCurrency] = useState(savedOriginal?.currency ?? "GBP");
  const [originalAmount, setOriginalAmount] = useState(
    savedOriginal ? String(penceToPounds(savedOriginal.amountMinor)) : "",
  );
  // For a foreign expense the GBP amount follows the exchange rate until it's
  // typed over; changing the foreign amount, currency or date recalculates it.
  const [gbpFollowsRate, setGbpFollowsRate] = useState(
    !expense || expense.amountPence === 0,
  );
  const [rate, setRate] = useState<{
    key: string;
    foreignPerGbp: number | null;
    observationDate: string | null;
  } | null>(null);
  const currencySymbol = expenseCurrencySymbol(currency);
  const [approveStatus, setApproveStatus] = useState<ExpenseStatusOption>(() => {
    if (suggestedApproveStatus) return suggestedApproveStatus;
    if (expense?.submittedByUserId) return "reimbursable";
    return "recorded";
  });
  const [status, setStatus] = useState<ExpenseStatusOption>(() => {
    if (expense?.status === "reimbursed") return "reimbursable";
    if (
      expense?.status === "recorded" ||
      expense?.status === "reimbursable" ||
      expense?.status === "company_paid"
    ) {
      return expense.status;
    }
    if (expense) return "";
    return fromBankTransaction ? "company_paid" : defaultStatus;
  });

  const mileagePrice = (() => {
    if (!useMileage) return null;
    const miles = Number(mileageMiles);
    const rate = Number(mileageRatePence);
    if (!Number.isFinite(miles) || miles <= 0 || !Number.isFinite(rate) || rate <= 0) {
      return null;
    }
    const driverId = (status === "company_paid" ? "" : paidByUserId) || defaultDriverId;
    // The server works this out again when it saves.
    return priceMileageClaim(
      mileagePolicy,
      {
        date: spentAt || null,
        miles,
        postedRatePence: rate,
        vehicle,
        fullRateMilesLeft: fullRateMilesLeft(mileageClaimed, driverId, spentAt),
      },
      expense && savedRatePence != null
        ? {
            date: expense.spentAt,
            miles: expense.mileageMiles ?? null,
            ratePence: savedRatePence,
            vehicle: savedVehicle,
            lowerRateMiles: expense.lowerRateMiles ?? null,
            lowerRatePence: expense.lowerRatePence ?? null,
            sameDriver: (expense.paidByUserId ?? defaultDriverId) === driverId,
          }
        : null,
    );
  })();
  const computedMileagePence = mileagePrice?.amountPence ?? null;

  // The flat rate is worked out, so it can't be a bank payment or an expense still to be reviewed.
  const canUseHomeFlatRate =
    category === HOME_CATEGORY &&
    !isPending &&
    !fromBankTransaction &&
    (!linkedToBank || savedHomeMonth != null);
  const useHome = canUseHomeFlatRate && homeFlatRate;
  // A saved claim keeps its kind, even if the business has changed type since.
  const homeByHours = savedHomeMonth ? expense?.homeHours != null : soleTrader;
  const [homeWholeMonth, setHomeWholeMonth] = useState(expense?.homeWeeks == null);
  const homeBasis: HomeBasis = homeByHours ? "hours" : homeWholeMonth ? "month" : "weeks";
  const homePrice = useHome
    ? priceHomeClaim({
        basis: homeBasis,
        month: homeMonth,
        hours: homeHours ? Number(homeHours) : null,
        weeks: homeWeeks ? Number(homeWeeks) : null,
      })
    : null;
  const homePence = homePrice?.ok ? homePrice.amountPence : null;
  const asksHomeWorker =
    useHome && !homeByHours && founders.length > 1 && (status === "company_paid" || !paidByUserId);
  /** Mileage and the use of home flat rate are worked out, so there is no amount, currency or VAT to enter. */
  const workedOut = useMileage || useHome;

  const foreign = currency !== "GBP" && !workedOut;
  const rateKey = `${currency}:${spentAt}`;
  useEffect(() => {
    if (!foreign) return;
    let cancelled = false;
    void fetchExpenseExchangeRate(currency, spentAt).then((r) => {
      if (cancelled) return;
      setRate({
        key: rateKey,
        foreignPerGbp: r.ok ? r.foreignPerGbp : null,
        observationDate: r.ok ? r.observationDate : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [foreign, currency, spentAt, rateKey]);
  const currentRate = foreign && rate?.key === rateKey ? rate : null;

  const originalMinor = foreign ? parsePence(originalAmount) : null;
  const convertedPence =
    currentRate?.foreignPerGbp && originalMinor && originalMinor > 0
      ? expectedGbpPenceFromForeign(originalMinor, currentRate.foreignPerGbp)
      : null;
  // The GBP amount the form saves.
  const sterlingPounds =
    foreign && gbpFollowsRate
      ? convertedPence != null
        ? String(penceToPounds(convertedPence))
        : ""
      : amountPounds;

  // A VAT figure can be read or typed for sterling expenses with a rated code.
  const vatAmountApplies = vatRegistered && !workedOut && !foreign && vatRate > 0;
  const derivedVatPence = vatFromInclusiveGross(parsePence(sterlingPounds) ?? 0, vatRate);
  const shownVatPence = vatEntry ? parsePence(vatEntry.pounds) : derivedVatPence;
  const receiptDiffers =
    receiptVatPence != null && vatDiffersFromDerived(receiptVatPence, derivedVatPence);

  useReportExpenseSummary(
    description,
    useMileage ? computedMileagePence : useHome ? homePence : parsePence(sterlingPounds),
    foreign ? currency : null,
    originalMinor,
  );

  // Everything a save sends, so the form can tell when it differs from what
  // was loaded (or last saved). The approve-as choice is excluded: it only
  // applies on Approve, which is always available.
  const coreSnapshot = JSON.stringify([
    description,
    spentAt,
    category,
    status,
    paidByUserId,
    billable,
    projectClientId,
    projectOrderId,
    useMileage,
    mileageMiles,
    mileageRatePence,
    vehicle,
    useHome ? [homeBasis, homeMonth, homeHours, homeWeeks, homeWorkerId] : null,
    sterlingPounds,
    vatRate,
    taxCode,
    vatEntry,
    currency,
    originalAmount,
    pendingReceipt !== null,
  ]);
  // The covered period is kept apart: it alone can be saved on a locked expense.
  const snapshot = JSON.stringify([coreSnapshot, coversFrom, coversTo]);
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const dirty = canWrite && snapshot !== savedSnapshot;
  const onlyCoverDatesChanged =
    mode === "edit" && dirty && (JSON.parse(savedSnapshot) as [string])[0] === coreSnapshot;
  useUnsavedChangesGuard(dirty);

  if (!canWrite && mode === "create") {
    return <p className="text-sm text-muted">You do not have permission to create expenses.</p>;
  }

  function applyExtraction(extraction: ReceiptExtraction | null) {
    if (!extraction) return;
    if (extraction.description && !description.trim()) {
      setDescription(extraction.description);
    }
    if (extraction.spentAt && spentAt === today) {
      setSpentAt(extraction.spentAt);
    }
    if (
      extraction.amountPounds &&
      !amountPounds.trim() &&
      !originalAmount.trim()
    ) {
      if (isForeignCurrency(extraction.currency)) {
        setCurrency(extraction.currency!.toUpperCase());
        setOriginalAmount(extraction.amountPounds);
        setGbpFollowsRate(true);
      } else {
        setAmountPounds(extraction.amountPounds);
      }
    }
    if (extraction.category && !category) {
      setCategory(extraction.category);
    }
    // VAT in another currency isn't converted yet, so only a sterling receipt's VAT is used.
    if (extraction.vatPounds && !isForeignCurrency(extraction.currency)) {
      setReceiptVatPence(parsePence(extraction.vatPounds));
      if (vatEntry?.source !== "manual") setVatEntry({ source: "receipt", pounds: extraction.vatPounds });
    }
  }

  function buildFormData(targetStatus: ExpenseStatusOption): FormData {
    const formData = new FormData();
    formData.set("description", description);
    formData.set("spentAt", spentAt);
    formData.set("coversFrom", coversFrom);
    formData.set("coversTo", coversTo);
    formData.set("category", category);
    formData.set("status", targetStatus);
    formData.set(
      "paidByUserId",
      targetStatus === "company_paid" ? "" : paidByUserId,
    );
    if (billable) formData.set("billable", "true");
    formData.set("clientId", projectClientId);
    formData.set("orderId", projectOrderId);
    setCurrencyFields(formData);
    if (useMileage && !isEmailSubmission) {
      formData.set("useMileage", "true");
      formData.set("mileageMiles", mileageMiles);
      formData.set("mileageRatePence", mileageRatePence);
      formData.set("vehicleType", vehicle);
      formData.set(
        "amountPounds",
        computedMileagePence != null ? String(penceToPounds(computedMileagePence)) : "",
      );
    } else {
      formData.set("amountPounds", sterlingPounds);
    }
    formData.set(
      "vatRate",
      String(useMileage || !vatRegistered ? 0 : vatRate),
    );
    if (useMileage || !vatRegistered) formData.delete("taxCode");
    else formData.set("taxCode", taxCode);
    if (vatEntry && vatAmountApplies) {
      formData.set("vatPounds", vatEntry.pounds);
      formData.set("vatSource", vatEntry.source);
    } else {
      formData.delete("vatPounds");
      formData.set("vatSource", "derived");
    }
    return formData;
  }

  function setCurrencyFields(formData: FormData) {
    formData.set("currency", foreign ? currency : "GBP");
    if (foreign) formData.set("originalAmount", originalAmount);
    else formData.delete("originalAmount");
  }

  function changeCurrency(next: string) {
    // Carry the amount across: it was typed before the currency was picked,
    // or a receipt was wrongly read as foreign.
    if (currency === "GBP" && next !== "GBP" && !originalAmount.trim()) {
      setOriginalAmount(amountPounds);
    } else if (currency !== "GBP" && next === "GBP" && originalAmount.trim()) {
      setAmountPounds(originalAmount);
    }
    setCurrency(next);
    setGbpFollowsRate(true);
    clearField("originalAmount");
    clearField("amountPounds");
  }

  function validateClient(
    formData: FormData,
    opts: { allowZeroAmount?: boolean; checkPayment?: boolean } = {},
  ) {
    const parsed = parseExpenseInput(expenseRawFromFormData(formData), {
      allowZeroAmount: opts.allowZeroAmount ?? isPending,
    });
    if (!parsed.ok) {
      applyFail(parsed);
      scheduleFocusFirstFieldError(formRef.current, parsed.fieldErrors);
      return false;
    }
    if (opts.checkPayment !== false && !isPending) {
      const payment = normalizeExpensePaymentFields({
        status: parsed.data.status,
        paidByUserId: parsed.data.paidByUserId,
      });
      if (!payment.ok) {
        applyFail(payment);
        scheduleFocusFirstFieldError(formRef.current, payment.fieldErrors);
        return false;
      }
    }
    return true;
  }

  function onSubmit(formData: FormData) {
    // Enter in a field submits even while the save button is disabled.
    if (mode === "edit" && !dirty) return;
    // The covered period alone saves through its own action, which a locked
    // period or a reimbursed expense does not block.
    if (onlyCoverDatesChanged && !isPending) {
      clearAll();
      const invalid = coverDatesError(coversFrom, coversTo);
      if (invalid) {
        applyFail({ error: "Fix the highlighted fields", fieldErrors: invalid });
        scheduleFocusFirstFieldError(formRef.current, invalid);
        return;
      }
      startTransition(async () => {
        const result = await updateExpenseCoverDates(expense!.id, { coversFrom, coversTo });
        if (!result.ok) {
          applyFail(result);
          scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
          return;
        }
        clearAll();
        setSavedSnapshot(snapshot);
        router.push(`/expenses/${expense!.id}`);
        router.refresh();
      });
      return;
    }
    // The receipt is uploaded on its own once the expense exists.
    formData.delete("receipt");
    formData.set("description", description);
    formData.set("spentAt", spentAt);
    formData.set("coversFrom", coversFrom);
    formData.set("coversTo", coversTo);
    formData.set("status", status);
    formData.set("paidByUserId", status === "company_paid" ? "" : paidByUserId);
    setCurrencyFields(formData);
    if (useMileage) {
      formData.set("useMileage", "true");
      formData.set("mileageMiles", mileageMiles);
      formData.set("mileageRatePence", mileageRatePence);
      formData.set("vehicleType", vehicle);
      formData.set(
        "amountPounds",
        computedMileagePence != null ? String(penceToPounds(computedMileagePence)) : "",
      );
    } else {
      formData.delete("useMileage");
      formData.set("amountPounds", sterlingPounds);
    }
    formData.set("homeBasis", useHome ? homeBasis : "");
    formData.set("homeMonth", homeMonth);
    formData.set("homeHours", homeHours);
    formData.set("homeWeeks", homeWeeks);
    formData.set("homeWorkerId", homeWorkerId);
    formData.set(
      "vatRate",
      String(workedOut || !vatRegistered ? 0 : vatRate),
    );
    if (workedOut || !vatRegistered) formData.delete("taxCode");
    else formData.set("taxCode", taxCode);
    if (vatEntry && vatAmountApplies) {
      formData.set("vatPounds", vatEntry.pounds);
      formData.set("vatSource", vatEntry.source);
    } else {
      formData.delete("vatPounds");
      formData.set("vatSource", "derived");
    }
    if (mode === "create" && fromBankTransaction) {
      formData.set("bankTransactionId", fromBankTransaction.id);
    }
    clearAll();
    if (!validateClient(formData)) return;
    startTransition(async () => {
      const result: CreateExpenseResult =
        mode === "create"
          ? await createExpense(formData)
          : await updateExpense(expense!.id, formData);
      if (!result.ok) {
        applyFail(result);
        scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
        return;
      }
      clearAll();
      setSavedSnapshot(snapshot);

      const detailUrl = `/expenses/${result.id}`;
      let targetUrl = detailUrl;
      if (result.bankLinkError) {
        targetUrl = `/expenses/${result.id}?bankLinkFailed=${encodeURIComponent(result.bankLinkError)}`;
      }
      if (mode === "create" && pendingReceipt && result.id) {
        const receiptForm = new FormData();
        receiptForm.set("receipt", pendingReceipt);
        // The action rejects, rather than returns, if the request is refused.
        const uploadResult = await uploadReceipt(result.id, receiptForm).catch(() => ({
          ok: false as const,
          error: RECEIPT_UPLOAD_FAILED_MESSAGE,
        }));
        if (!uploadResult.ok) {
          const sep = targetUrl.includes("?") ? "&" : "?";
          targetUrl = `${targetUrl}${sep}receiptUploadFailed=${encodeURIComponent(uploadResult.error)}`;
        }
      }

      // A failed link or upload is explained on the expense page, so stay on it.
      if (mode === "create" && returnHref && targetUrl === detailUrl) {
        router.push(returnHref, { scroll: false });
      } else {
        router.push(targetUrl);
      }
      router.refresh();
    });
  }

  function onSaveDraft() {
    if (!expense) return;
    const formData = buildFormData("recorded");
    clearAll();
    if (!validateClient(formData, { allowZeroAmount: true, checkPayment: false })) {
      return;
    }
    startTransition(async () => {
      const result = await updateExpense(expense.id, formData);
      if (!result.ok) {
        applyFail(result);
        scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
        return;
      }
      clearAll();
      setSavedSnapshot(snapshot);
      router.refresh();
    });
  }

  function onApprove() {
    if (!expense || !approveStatus) return;
    const formData = buildFormData(approveStatus);
    clearAll();
    if (!validateClient(formData, { allowZeroAmount: false })) return;
    void (async () => {
      if (receiptCount === 0) {
        const ok = await confirm({
          title: "No receipt attached",
          message:
            "This expense has no receipt. You may need one to claim VAT or to back up the cost if HMRC asks. Approve it anyway?",
          confirmLabel: "Approve without receipt",
        });
        if (!ok) return;
      }
      startTransition(async () => {
        const result = await approveExpense(expense.id, formData);
        if (!result.ok) {
          applyFail(result);
          scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
          return;
        }
        clearAll();
        setSavedSnapshot(snapshot);
        router.push(`/expenses/${result.id}`);
        router.refresh();
      });
    })();
  }

  function onReject() {
    if (!expense) return;
    clearAll();
    void (async () => {
      const ok = await confirm({
        title: "Reject expense",
        message: "Reject and delete this pending expense?",
        confirmLabel: "Reject",
        variant: "destructive",
      });
      if (!ok) return;
      startTransition(async () => {
        const result = await rejectExpense(expense.id);
        if (!result.ok) {
          applyFail(result);
          scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
          return;
        }
        clearAll();
        router.push(listHref);
        router.refresh();
      });
    })();
  }

  // Saved before receipt and GBP amounts were separate, and still unchanged.
  const checkAmounts =
    foreign &&
    expense != null &&
    needsAmountCheck({
      status: expense.status,
      amountPence: expense.amountPence,
      detectedCurrency: expense.detectedCurrency ?? null,
      originalAmountMinor: expense.originalAmountMinor ?? null,
    }) &&
    parsePence(sterlingPounds) === originalMinor;

  // An email receipt can be in a currency the form doesn't otherwise offer.
  const receiptCurrency = isEmailSubmission ? (savedOriginal?.currency ?? null) : null;
  const currencyOptions = EXPENSE_CURRENCIES.includes(currency)
    ? EXPENSE_CURRENCIES
    : [...EXPENSE_CURRENCIES, currency];
  let rateHint: string;
  if (!currentRate) {
    rateHint = "Getting the Bank of England exchange rate…";
  } else if (currentRate.foreignPerGbp == null) {
    rateHint = `No ${currency} exchange rate is available, so enter the amount in GBP.`;
  } else {
    const rateText = `£1 = ${currentRate.foreignPerGbp} ${currency} (Bank of England, ${currentRate.observationDate ? formatIsoDate(currentRate.observationDate, dateFormat) : ""})`;
    rateHint = gbpFollowsRate
      ? `Converted at ${rateText}. Change it to what your bank charged if you know it.`
      : `The Bank of England rate is ${rateText}.`;
  }

  return (
    <form ref={formRef} noValidate onSubmit={preventResetSubmit(onSubmit)} className={`${PAGE_WIDTH.reading} space-y-4`}>
      {mode === "create" && fromBankTransaction && (
        <div className="rounded-xl border border-border bg-wash/50 px-4 py-3 text-sm">
          <p className="font-medium">From bank transaction</p>
          <p className="mt-0.5 text-muted">
            {fromBankTransaction.summary}. Saving links the expense to this payment.
          </p>
        </div>
      )}
      {mode === "create" && (
        <ReceiptUploadField
          disabled={!canWrite || pending}
          receiptOcrProvider={receiptOcrProvider}
          receiptOcrModel={receiptOcrModel}
          onFileChange={setPendingReceipt}
          onExtraction={applyExtraction}
        />
      )}
      <div>
        <Label htmlFor="description" required>
          Description
        </Label>
        <Textarea
          id="description"
          name="description"
          required
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            clearField("description");
          }}
          disabled={!canWrite || pending}
          aria-invalid={Boolean(fieldErrors.description)}
          aria-describedby={
            fieldErrors.description ? "description-error" : undefined
          }
        />
        <FieldError id="description-error">{fieldErrors.description}</FieldError>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="category">Category (optional)</Label>
          <Select
            id="category"
            name="category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              clearField("category");
              // Mileage is only for mileage claims: picking it starts one, leaving it ends one.
              // (Not on a bank payment or emailed receipt, which can't be mileage: the server says so.)
              if (e.target.value === MILEAGE_CATEGORY && !isEmailSubmission && !fromBankTransaction && !linkedToBank) {
                setUseMileage(true);
              }
              else if (useMileage) setUseMileage(false);
              if (e.target.value === HOME_CATEGORY && !description.trim()) setDescription("Working from home");
            }}
            disabled={!canWrite || pending}
            aria-invalid={Boolean(fieldErrors.category)}
            aria-describedby={fieldErrors.category ? "category-error" : undefined}
          >
            <option value="">Select…</option>
            {categoryOptions(EXPENSE_CATEGORY_GROUPS)}
          </Select>
          {findCategory(category)?.hint ? (
            <p className="mt-1 text-xs text-muted">{findCategory(category)!.hint}</p>
          ) : null}
          <FieldError id="category-error">{fieldErrors.category}</FieldError>
        </div>
        <div>
          <Label htmlFor="spentAt">Date (optional)</Label>
          <Input
            id="spentAt"
            name="spentAt"
            type="date"
            value={spentAt}
            onChange={(e) => {
              setSpentAt(e.target.value);
              setGbpFollowsRate(true);
              clearField("spentAt");
            }}
            disabled={!canWrite || pending || linkedToBank}
            aria-invalid={Boolean(fieldErrors.spentAt)}
            aria-describedby={fieldErrors.spentAt ? "spentAt-error" : undefined}
          />
          <FieldError id="spentAt-error">{fieldErrors.spentAt}</FieldError>
        </div>
      </div>

      {(category === "Travel" || category === MILEAGE_CATEGORY) && !isEmailSubmission && !fromBankTransaction && !linkedToBank && (
        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex items-center gap-2">
            <input
              id="useMileage"
              type="checkbox"
              checked={useMileage}
              onChange={(e) => {
                setUseMileage(e.target.checked);
                // Mileage claims are filed as Mileage; unticking goes back to Travel.
                setCategory(e.target.checked ? MILEAGE_CATEGORY : "Travel");
              }}
              disabled={!canWrite || pending}
              className="h-4 w-4"
            />
            <Label htmlFor="useMileage" className="mb-0">
              Log as mileage allowance
            </Label>
          </div>
          {useMileage && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="vehicleType">Vehicle</Label>
                <Select
                  id="vehicleType"
                  value={vehicle}
                  onChange={(e) => {
                    setVehicle(vehicleTypeOf(e.target.value));
                    // Each vehicle has its own rate, so a typed one no longer fits.
                    setRateEdited(false);
                    clearField("vehicleType");
                  }}
                  disabled={!canWrite || pending}
                  aria-invalid={Boolean(fieldErrors.vehicleType)}
                  aria-describedby={fieldErrors.vehicleType ? "vehicleType-error" : undefined}
                >
                  {VEHICLE_TYPES.filter((v) => !vehicleError(mileagePolicy, v)).map((v) => (
                    <option key={v} value={v}>
                      {VEHICLE_LABELS[v]}
                    </option>
                  ))}
                </Select>
                <FieldError id="vehicleType-error">{fieldErrors.vehicleType}</FieldError>
              </div>
              <div>
                <Label htmlFor="mileageMiles" required>
                  Miles
                </Label>
                <Input
                  id="mileageMiles"
                  name="mileageMiles"
                  type="number"
                  min={1}
                  step={1}
                  value={mileageMiles}
                  onChange={(e) => {
                    setMileageMiles(e.target.value);
                    clearField("mileageMiles");
                  }}
                  disabled={!canWrite || pending}
                  required
                  aria-invalid={Boolean(fieldErrors.mileageMiles)}
                  aria-describedby={
                    fieldErrors.mileageMiles ? "mileageMiles-error" : undefined
                  }
                />
                <FieldError id="mileageMiles-error">
                  {fieldErrors.mileageMiles}
                </FieldError>
              </div>
              {mileagePolicy.rateEditable ? (
                <div>
                  <Label htmlFor="mileageRatePence" required>
                    Rate (pence per mile)
                  </Label>
                  <Input
                    id="mileageRatePence"
                    name="mileageRatePence"
                    type="number"
                    min={1}
                    step={1}
                    value={mileageRatePence}
                    onChange={(e) => {
                      setRateEdited(true);
                      setRateInput(e.target.value);
                      clearField("mileageRatePence");
                    }}
                    disabled={!canWrite || pending}
                    required
                    aria-invalid={Boolean(fieldErrors.mileageRatePence)}
                    aria-describedby={
                      fieldErrors.mileageRatePence
                        ? "mileageRatePence-error mileageRatePence-hint"
                        : "mileageRatePence-hint"
                    }
                  />
                  <p id="mileageRatePence-hint" className="mt-1 text-xs text-muted">
                    HMRC&apos;s tax-free rate for this date is {hmrcRateForDate}p a mile.
                  </p>
                  <FieldError id="mileageRatePence-error">
                    {fieldErrors.mileageRatePence}
                  </FieldError>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-medium">Rate</p>
                  <p className="mt-1 text-sm" data-testid="mileage-rate">
                    {mileageRatePence}p a mile
                    {mileageRatePence === String(hmrcRateForDate)
                      ? ", HMRC's simplified expenses rate for this date"
                      : null}
                  </p>
                  {mileageRatePence !== String(hmrcRateForDate) ? (
                    <p className="mt-1 text-xs text-muted">
                      Saved at {mileageRatePence}p. HMRC&apos;s rate for this date is {hmrcRateForDate}p.{" "}
                      {canWrite ? (
                        <button
                          type="button"
                          className="underline"
                          onClick={() => setUseHmrcRate(true)}
                          disabled={pending}
                        >
                          Use {hmrcRateForDate}p
                        </button>
                      ) : null}
                    </p>
                  ) : null}
                  <FieldError id="mileageRatePence-error">
                    {fieldErrors.mileageRatePence}
                  </FieldError>
                </div>
              )}
            </div>
          )}
          {useMileage && mileagePrice != null && (
            <div className="text-sm text-muted">
              <p>
                Calculated amount:{" "}
                <span className="font-medium text-foreground">
                  {formatGBP(mileagePrice.amountPence)}
                </span>
              </p>
              {mileagePrice.lowerRateMiles != null ? (
                <p className="mt-1" data-testid="mileage-split">
                  {mileageParts({ miles: Math.round(Number(mileageMiles)), ...mileagePrice })
                    .map((p) => `${p.miles.toLocaleString("en-GB")} miles at ${p.ratePence}p`)
                    .join(", ")}
                  . HMRC&apos;s rate drops after {FULL_RATE_MILES.toLocaleString("en-GB")} car and van miles in a tax
                  year.
                </p>
              ) : null}
            </div>
          )}
          {useMileage && !mileagePolicy.rateEditable ? (
            <p className="text-xs text-muted">
              This covers fuel, insurance, repairs and servicing, so don&apos;t claim those for the same vehicle as
              well.
            </p>
          ) : null}
        </div>
      )}

      {canUseHomeFlatRate && (
        <fieldset className="space-y-3 rounded-xl border border-border p-4">
          <legend className="sr-only">Use of home</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {[
              { flat: true, label: "HMRC flat rate" },
              { flat: false, label: "My actual costs" },
            ].map((o) => (
              <label key={o.label} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="homeMethod"
                  checked={homeFlatRate === o.flat}
                  onChange={() => setHomeFlatRate(o.flat)}
                  disabled={!canWrite || pending || linkedToBank}
                  className="h-4 w-4"
                />
                {o.label}
              </label>
            ))}
          </div>
          {homeFlatRate ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="homeMonth" required>
                    Month
                  </Label>
                  <Input
                    id="homeMonth"
                    type="month"
                    max={today.slice(0, 7)}
                    placeholder="YYYY-MM"
                    value={homeMonth}
                    onChange={(e) => {
                      const month = e.target.value;
                      setHomeMonth(month);
                      clearField("homeMonth");
                      // The claim belongs in the month it is for. The date can still be changed.
                      if (/^\d{4}-\d{2}$/.test(month)) setSpentAt(homeClaimDate(month));
                    }}
                    disabled={!canWrite || pending || linkedToBank}
                    required
                    aria-invalid={Boolean(fieldErrors.homeMonth)}
                    aria-describedby={fieldErrors.homeMonth ? "homeMonth-error" : undefined}
                  />
                  <FieldError id="homeMonth-error">{fieldErrors.homeMonth}</FieldError>
                </div>
                {homeByHours ? (
                  <div>
                    <Label htmlFor="homeHours" required>
                      Hours worked at home
                    </Label>
                    <Input
                      id="homeHours"
                      type="number"
                      min={0}
                      step={1}
                      value={homeHours}
                      onChange={(e) => {
                        setHomeHours(e.target.value);
                        clearField("homeHours");
                      }}
                      disabled={!canWrite || pending}
                      required
                      aria-invalid={Boolean(fieldErrors.homeHours)}
                      aria-describedby="homeHours-hint homeHours-error"
                    />
                    <p id="homeHours-hint" className="mt-1 text-xs text-muted">
                      25 to 50 hours is £10, 51 to 100 is £18, 101 or more is £26.
                    </p>
                    <FieldError id="homeHours-error">{fieldErrors.homeHours}</FieldError>
                  </div>
                ) : (
                  <div>
                    <Label htmlFor="homeWeeks">Time worked at home</Label>
                    <Select
                      id="homeWeeks"
                      value={homeWholeMonth ? "month" : homeWeeks}
                      onChange={(e) => {
                        const whole = e.target.value === "month";
                        setHomeWholeMonth(whole);
                        setHomeWeeks(whole ? "" : e.target.value);
                        clearField("homeWeeks");
                      }}
                      disabled={!canWrite || pending || linkedToBank}
                      aria-invalid={Boolean(fieldErrors.homeWeeks)}
                      aria-describedby="homeWeeks-hint homeWeeks-error"
                    >
                      <option value="month">Whole month</option>
                      {Array.from({ length: MAX_HOME_WEEKS }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={String(n)}>
                          {n === 1 ? "1 week" : `${n} weeks`}
                        </option>
                      ))}
                    </Select>
                    <p id="homeWeeks-hint" className="mt-1 text-xs text-muted">
                      HMRC&apos;s tax-free allowance is £6 a week, or £26 for the month.
                    </p>
                    <FieldError id="homeWeeks-error">{fieldErrors.homeWeeks ?? fieldErrors.homeHours}</FieldError>
                  </div>
                )}
                {asksHomeWorker ? (
                  <div className="sm:col-span-2">
                    <Label htmlFor="homeWorkerId" required>
                      Who worked from home
                    </Label>
                    <Select
                      id="homeWorkerId"
                      value={homeWorkerId}
                      onChange={(e) => {
                        setHomeWorkerId(e.target.value);
                        clearField("homeWorkerId");
                      }}
                      disabled={!canWrite || pending}
                      aria-invalid={Boolean(fieldErrors.homeWorkerId)}
                      aria-describedby={fieldErrors.homeWorkerId ? "homeWorkerId-error" : undefined}
                    >
                      <option value="">Select person…</option>
                      {founders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name || f.email}
                        </option>
                      ))}
                    </Select>
                    <FieldError id="homeWorkerId-error">{fieldErrors.homeWorkerId}</FieldError>
                  </div>
                ) : (
                  <FieldError id="homeWorkerId-error">{fieldErrors.homeWorkerId}</FieldError>
                )}
              </div>
              {homePence != null ? (
                <p className="text-sm text-muted">
                  Calculated amount:{" "}
                  <span className="font-medium text-foreground" data-testid="home-amount">
                    {formatGBP(homePence)}
                  </span>
                </p>
              ) : null}
              {homeByHours ? (
                <p className="text-xs text-muted">
                  This replaces a share of rent, energy and other home costs, so don&apos;t claim those for the same
                  month as well. It doesn&apos;t cover phone and internet, which you can claim separately.
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted">
              Enter the business share of your home costs, such as rent, energy and council tax.
            </p>
          )}
        </fieldset>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {!workedOut && (
          <>
            <div>
              <Label htmlFor="currency">Currency</Label>
              <Select
                id="currency"
                name="currency"
                value={currency}
                onChange={(e) => changeCurrency(e.target.value)}
                disabled={!canWrite || pending || linkedToBank}
                aria-invalid={Boolean(fieldErrors.currency)}
                aria-describedby={fieldErrors.currency ? "currency-error" : undefined}
              >
                {currencyOptions.map((code) => (
                  <option key={code} value={code}>
                    {code}
                    {code === receiptCurrency ? " (on receipt)" : ""}
                  </option>
                ))}
              </Select>
              {receiptCurrency ? (
                <p className="mt-1 text-xs text-muted">
                  Choose GBP if the receipt was wrongly read as foreign currency.
                </p>
              ) : null}
              <FieldError id="currency-error">{fieldErrors.currency}</FieldError>
            </div>
            {foreign ? (
              <div>
                <Label htmlFor="originalAmount" required={!isPending}>
                  Amount ({currencySymbol})
                </Label>
                <Input
                  id="originalAmount"
                  name="originalAmount"
                  inputMode="decimal"
                  required={!isPending}
                  value={originalAmount}
                  onChange={(e) => {
                    setOriginalAmount(e.target.value);
                    setGbpFollowsRate(true);
                    clearField("originalAmount");
                    clearField("amountPounds");
                  }}
                  disabled={!canWrite || pending || linkedToBank}
                  aria-invalid={Boolean(fieldErrors.originalAmount)}
                  aria-describedby={
                    fieldErrors.originalAmount ? "originalAmount-error" : undefined
                  }
                />
                <FieldError id="originalAmount-error">
                  {fieldErrors.originalAmount}
                </FieldError>
              </div>
            ) : null}
            <div className={foreign ? "sm:col-span-2" : ""}>
              <Label htmlFor="amountPounds" required={!isPending}>
                {foreign ? "Amount in GBP (£)" : "Amount (£)"}
                {vatRegistered ? " (inc. VAT)" : ""}
              </Label>
              <Input
                id="amountPounds"
                name="amountPounds"
                inputMode="decimal"
                required={!isPending}
                value={sterlingPounds}
                onChange={(e) => {
                  setAmountPounds(e.target.value);
                  setGbpFollowsRate(false);
                  clearField("amountPounds");
                }}
                disabled={!canWrite || pending || linkedToBank}
                aria-invalid={Boolean(fieldErrors.amountPounds)}
                aria-describedby={
                  [
                    fieldErrors.amountPounds ? "amountPounds-error" : null,
                    foreign ? "amountPounds-rate" : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              />
              {foreign ? (
                <p id="amountPounds-rate" className="mt-1 text-xs text-muted">
                  {rateHint}
                </p>
              ) : null}
              {checkAmounts ? (
                <p className="mt-1 text-xs text-warning">
                  This expense was saved with one amount for both. Check the receipt
                  amount and the GBP amount before approving.
                </p>
              ) : null}
              <FieldError id="amountPounds-error">
                {fieldErrors.amountPounds}
              </FieldError>
            </div>
          </>
        )}
        {vatRegistered && !workedOut ? (
          <div>
            <TaxCodeField
              id="expense-vat"
              label="VAT"
              use="purchases"
              required
              value={{ taxCode }}
              onChange={(v) => {
                const next = lineTaxFromChoice(v);
                setTaxCode(next.taxCode);
                setVatRate(next.vatRate);
                clearField("vatRate");
                clearField("taxCode");
              }}
              disabled={!canWrite || pending}
              invalid={Boolean(fieldErrors.vatRate)}
              describedBy={fieldErrors.vatRate ? "vatRate-error" : undefined}
            />
            <input type="hidden" name="vatRate" value={vatRate} />
            <input type="hidden" name="taxCode" value={taxCode} />
            <FieldError id="vatRate-error">{fieldErrors.vatRate}</FieldError>
          </div>
        ) : null}
        {vatAmountApplies && sterlingPounds.trim() ? (
          <div>
            <Label htmlFor="expense-vat-amount">VAT amount (£)</Label>
            <Input
              id="expense-vat-amount"
              inputMode="decimal"
              value={vatEntry ? vatEntry.pounds : penceToPounds(derivedVatPence).toFixed(2)}
              onChange={(e) => {
                setVatEntry({ source: "manual", pounds: e.target.value });
                clearField("vatPounds");
              }}
              disabled={!canWrite || pending}
              aria-invalid={Boolean(fieldErrors.vatPounds) || undefined}
              aria-describedby="expense-vat-amount-hint vatPounds-error"
            />
            <p id="expense-vat-amount-hint" className="mt-1 text-sm text-muted">
              {vatEntry?.source === "receipt"
                ? "From the receipt."
                : vatEntry?.source === "manual"
                  ? "Entered by hand."
                  : "Worked out from the rate."}
              {receiptDiffers ? (
                <>
                  {" "}
                  The receipt shows {formatGBP(receiptVatPence!)}; worked out from the rate it&apos;s{" "}
                  {formatGBP(derivedVatPence)}.
                </>
              ) : null}{" "}
              {vatEntry ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() => setVatEntry(null)}
                  disabled={!canWrite || pending}
                >
                  Work it out from the rate
                </button>
              ) : receiptVatPence != null ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() =>
                    setVatEntry({ source: "receipt", pounds: penceToPounds(receiptVatPence).toFixed(2) })
                  }
                  disabled={!canWrite || pending}
                >
                  Use the receipt&apos;s figure
                </button>
              ) : null}
            </p>
            <FieldError id="vatPounds-error">{fieldErrors.vatPounds}</FieldError>
          </div>
        ) : vatRegistered && !workedOut && sterlingPounds.trim() ? (
          <p className="text-sm text-muted sm:col-span-2">
            Of which VAT: {formatGBP(shownVatPence ?? derivedVatPence)}
          </p>
        ) : null}
        <div className={workedOut ? "sm:col-span-2" : ""}>
          {isPending ? (
            <>
              <Label htmlFor="approve-status" required>
                Approve as
              </Label>
              <Select
                id="approve-status"
                value={approveStatus}
                required
                onChange={(e) => {
                  const next = e.target.value as ExpenseStatusOption;
                  setApproveStatus(next);
                  clearField("status");
                  if (next === "company_paid") setPaidByUserId("");
                  else if (next === "reimbursable" && !paidByUserId) {
                    setPaidByUserId(defaultPayee);
                  }
                }}
                disabled={!canWrite || pending}
                aria-invalid={Boolean(fieldErrors.status)}
                aria-describedby={fieldErrors.status ? "status-error" : undefined}
              >
                <option value="recorded">Recorded</option>
                <option value="reimbursable">Reimbursable</option>
                <option value="company_paid">Company paid</option>
              </Select>
              <p className="mt-1 text-xs text-muted">
                Pending review. Choose the final status when you approve it.
              </p>
              <FieldError id="status-error">{fieldErrors.status}</FieldError>
            </>
          ) : (
            <>
              <Label htmlFor="status" required>
                Status
              </Label>
              <Select
                id="status"
                name="status"
                value={status}
                required={mode === "create"}
                onChange={(e) => {
                  const next = e.target.value as ExpenseStatusOption;
                  setStatus(next);
                  clearField("status");
                  if (next === "company_paid") setPaidByUserId("");
                  else if (next === "reimbursable" && !paidByUserId) {
                    setPaidByUserId(defaultPayee);
                  }
                }}
                disabled={
                  !canWrite || pending || expense?.status === "reimbursed" || linkedToBank
                }
                aria-invalid={Boolean(fieldErrors.status)}
                aria-describedby={fieldErrors.status ? "status-error" : undefined}
              >
                {mode === "create" && <option value="">Select status…</option>}
                <option value="recorded">Recorded</option>
                {fromBankTransaction ? null : (
                  <option value="reimbursable">Reimbursable</option>
                )}
                <option value="company_paid">Company paid</option>
              </Select>
              <p className="mt-1 text-xs text-muted">
                Reimbursable = you paid personally; the company owes you back.
              </p>
              <FieldError id="status-error">{fieldErrors.status}</FieldError>
            </>
          )}
        </div>
      </div>
      {(isPending ? approveStatus !== "company_paid" : status !== "company_paid") && (
        <div>
          <Label
            htmlFor="paidByUserId"
            required={
              (isPending ? approveStatus : status) === "reimbursable"
            }
          >
            Paid by
          </Label>
          <Select
            id="paidByUserId"
            name="paidByUserId"
            value={paidByUserId}
            onChange={(e) => {
              setPaidByUserId(e.target.value);
              clearField("paidByUserId");
            }}
            disabled={!canWrite || pending}
            aria-invalid={Boolean(fieldErrors.paidByUserId)}
            aria-describedby={
              fieldErrors.paidByUserId ? "paidByUserId-error" : undefined
            }
          >
            <option value="">Select founder…</option>
            {founders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name || f.email}
              </option>
            ))}
          </Select>
          <FieldError id="paidByUserId-error">
            {fieldErrors.paidByUserId}
          </FieldError>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="clientId">Client</Label>
          <ClientSelect
            id="clientId"
            name="clientId"
            clients={clients}
            value={projectClientId}
            leadingOptions={[{ value: "", label: "No client" }]}
            canCreate={canWrite}
            disabled={!canWrite || pending}
            aria-invalid={Boolean(fieldErrors.clientId)}
            aria-describedby={fieldErrors.clientId ? "clientId-error" : undefined}
            onChange={(id) => {
              clearField("clientId");
              setProjectClientId(id);
              const order = orders.find((o) => o.id === projectOrderId);
              if (order && order.clientId !== id) setProjectOrderId("");
            }}
          />
          <FieldError id="clientId-error">{fieldErrors.clientId}</FieldError>
        </div>
        <div>
          <Label htmlFor="orderId">Order</Label>
          <Select
            id="orderId"
            name="orderId"
            value={projectOrderId}
            disabled={!canWrite || pending || orders.length === 0}
            aria-invalid={Boolean(fieldErrors.orderId)}
            aria-describedby={fieldErrors.orderId ? "orderId-error" : undefined}
            onChange={(e) => {
              clearField("orderId");
              setProjectOrderId(e.target.value);
              const order = orders.find((o) => o.id === e.target.value);
              if (order) setProjectClientId(order.clientId);
            }}
          >
            <option value="">No order</option>
            {orderChoices.map((o) => (
              <option key={o.id} value={o.id}>
                {o.number} · {o.clientName}
              </option>
            ))}
          </Select>
          <FieldError id="orderId-error">{fieldErrors.orderId}</FieldError>
        </div>
        <p className="text-xs text-muted sm:col-span-2">
          Tag a cost to a client or order to see the margin on that work.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <input
          id="billable"
          name="billable"
          type="checkbox"
          value="true"
          checked={billable}
          onChange={(e) => setBillable(e.target.checked)}
          disabled={!canWrite || pending || Boolean(rebilledOn)}
          className="h-4 w-4"
        />
        <Label htmlFor="billable" className="mb-0">
          Rebillable: recharge this to the client on their next invoice
        </Label>
      </div>
      <details open={Boolean(coversFrom || coversTo)}>
        <summary className="cursor-pointer text-sm text-muted">
          Pays for a later date or period (optional)
        </summary>
        <p className="mt-2 text-xs text-muted">
          For a cost that pays for something after the day it was spent: a period, such as
          an annual subscription or insurance, or a single later date, such as an event (put
          the event date in both boxes). Your accountant uses this at the year end to count
          the cost in the right year. You can change these dates even after the books are locked.
        </p>
        {canWrite && spentAt ? (
          <Button
            type="button"
            variant="ghost"
            className="mt-1"
            disabled={pending}
            onClick={() => {
              setCoversFrom(spentAt);
              setCoversTo(dayBeforeNextYear(spentAt));
              clearField("coversFrom");
              clearField("coversTo");
            }}
          >
            12 months from the date spent
          </Button>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-3">
          <div>
            <Label htmlFor="coversFrom">Covers from</Label>
            <Input
              id="coversFrom"
              type="date"
              value={coversFrom}
              disabled={!canWrite || pending}
              aria-invalid={Boolean(fieldErrors.coversFrom)}
              onChange={(e) => {
                setCoversFrom(e.target.value);
                clearField("coversFrom");
              }}
            />
          </div>
          <div>
            <Label htmlFor="coversTo">Covers to</Label>
            <Input
              id="coversTo"
              type="date"
              value={coversTo}
              disabled={!canWrite || pending}
              aria-invalid={Boolean(fieldErrors.coversTo)}
              onChange={(e) => {
                setCoversTo(e.target.value);
                clearField("coversTo");
              }}
            />
          </div>
        </div>
        <FieldError id="coversTo-error">{fieldErrors.coversFrom ?? fieldErrors.coversTo}</FieldError>
      </details>
      {rebilledOn ? (
        <p className="text-sm text-muted">
          Recharged on{" "}
          <Link
            href={`/invoices/${rebilledOn.invoiceId}`}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            invoice {rebilledOn.number}
          </Link>
          . Remove it from that invoice to change the amount or client.
        </p>
      ) : null}
      {linkedToBank ? (
        <p className="text-sm text-muted">
          Linked to a bank transaction. Unlink it to change the amount, date or status, or
          to delete the expense.
        </p>
      ) : null}
      {canWrite && (
        <FormStickyActions error={error}>
          {isPending ? (
            <>
              <Button type="button" disabled={pending} onClick={onApprove}>
                <Check className="h-4 w-4" />
                {pending ? "Approving…" : "Approve"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={pending || !dirty}
                onClick={onSaveDraft}
              >
                {pending ? "Saving…" : "Save draft"}
              </Button>
              <Button type="button" variant="ghost" disabled={pending} onClick={onReject}>
                <X className="h-4 w-4" />
                Reject
              </Button>
            </>
          ) : (
            <Button type="submit" disabled={pending || (mode === "edit" && !dirty)}>
              {pending ? "Saving…" : mode === "create" ? "Save" : "Save changes"}
            </Button>
          )}
          {mode === "edit" && expense?.status !== "reimbursed" && !isPending && !linkedToBank && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={async () => {
                const ok = await confirm({
                  title: "Delete expense",
                  message: "Delete this expense?",
                  confirmLabel: "Delete",
                  variant: "destructive",
                });
                if (!ok) return;
                startTransition(async () => {
                  const result = await deleteExpense(expense!.id);
                  if (!result.ok) {
                    applyFail(result);
                    scheduleFocusFirstFieldError(
                      formRef.current,
                      result.fieldErrors,
                    );
                    return;
                  }
                  clearAll();
                  router.push(listHref);
                  router.refresh();
                });
              }}
            >
              <Trash2 className="h-4 w-4" />
              Delete
            </Button>
          )}
        </FormStickyActions>
      )}
    </form>
  );
}

/** Pence for a typed amount, or null when it's blank or not a number. */
function parsePence(value: string): number | null {
  if (!value.trim()) return null;
  try {
    return poundsToPence(value);
  } catch {
    return null;
  }
}
