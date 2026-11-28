import Link from "next/link";
import type { StoredVatAccount } from "@/lib/hmrc/vat-account";
import { formatGBP } from "@/lib/money";
import { outstandingLiabilities } from "@/lib/vat-return/hmrc-account";
import { DisplayDate } from "@/components/date-format-provider";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

/** A liability's period, or HMRC's charge name when it isn't for a return. */
function LiabilityName({ l }: { l: StoredVatAccount["liabilities"][number] }) {
  const isReturn = /return debit charge/i.test(l.type);
  return (
    <>
      {isReturn ? "VAT return" : l.type}
      {l.periodStart && l.periodEnd ? (
        <span className="block text-xs text-muted">
          <DisplayDate value={l.periodStart} /> to <DisplayDate value={l.periodEnd} />
        </span>
      ) : null}
    </>
  );
}

/**
 * What HMRC says the company owes for VAT and the payments it has received
 * (roadmap item 18, PR 5), each payment beside the bank row that paid it.
 */
export function HmrcVatAccount({ account, today }: { account: StoredVatAccount; today: string }) {
  const owed = outstandingLiabilities(account.liabilities);
  const payments = [...account.payments].sort((a, b) => (b.receivedOn ?? "").localeCompare(a.receivedOn ?? ""));
  return (
    <section className="mt-10">
      <h2 className="font-display text-lg font-semibold">With HMRC</h2>
      <p className="mt-1 text-sm text-muted">
        What HMRC says you owe and has received from you over the last year. Checked{" "}
        <DisplayDate value={account.syncedAt.toISOString().slice(0, 10)} />. Safe to pay and the forecast use these
        figures.
      </p>

      <h3 className="mt-6 text-sm font-semibold">Still to pay</h3>
      {owed.length === 0 ? (
        <p className="mt-2 text-sm text-muted">HMRC says nothing is owed.</p>
      ) : (
        <div className="mt-2">
          <Table>
            <THead>
              <TR>
                <TH>For</TH>
                <TH>Due</TH>
                <TH className="text-right">Charged</TH>
                <TH className="text-right">Still to pay</TH>
              </TR>
            </THead>
            <TBody>
              {owed.map((l, i) => (
                <TR key={`${l.type}-${l.periodEnd ?? ""}-${l.dueDate ?? ""}-${i}`}>
                  <TD>
                    <LiabilityName l={l} />
                  </TD>
                  <TD className="whitespace-nowrap tabular-nums">
                    {l.dueDate ? (
                      <>
                        <DisplayDate value={l.dueDate} />
                        {l.dueDate < today ? <span className="block text-xs text-destructive">Overdue</span> : null}
                      </>
                    ) : (
                      ""
                    )}
                  </TD>
                  <TD className="text-right tabular-nums">{formatGBP(l.originalAmountPence)}</TD>
                  <TD className="text-right font-medium tabular-nums">{formatGBP(l.outstandingAmountPence!)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}

      <h3 className="mt-6 text-sm font-semibold">Payments HMRC has received</h3>
      {payments.length === 0 ? (
        <p className="mt-2 text-sm text-muted">HMRC has no VAT payments from you in the last year.</p>
      ) : (
        <div className="mt-2">
          <Table>
            <THead>
              <TR>
                <TH>Received</TH>
                <TH className="text-right">Amount</TH>
                <TH>Bank payment</TH>
              </TR>
            </THead>
            <TBody>
              {payments.map((p) => (
                <TR key={p.id}>
                  <TD className="whitespace-nowrap tabular-nums">
                    {p.receivedOn ? <DisplayDate value={p.receivedOn} /> : "Not given"}
                  </TD>
                  <TD className="text-right tabular-nums">{formatGBP(p.amountPence)}</TD>
                  <TD>
                    {p.bankTransaction ? (
                      <Link
                        href={`/transactions?period=custom&from=${p.bankTransaction.bookedAt}&to=${p.bankTransaction.bookedAt}`}
                        className="underline"
                      >
                        {p.bankTransaction.description}, <DisplayDate value={p.bankTransaction.bookedAt} />
                      </Link>
                    ) : (
                      <span className="text-muted">No matching bank payment found</span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </section>
  );
}
