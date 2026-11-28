import type { VatBoxes } from "@/lib/vat-return/calc";
import { boxRows } from "@/lib/vat-return/review";
import { cn } from "@/lib/utils";
import { formatBox } from "@/components/vat-returns/format";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

/**
 * A filed return beside the books (roadmap item 18, PR 6): what HMRC holds,
 * what Alfa sent when it was submitted from Alfa, and what the books give now.
 * A figure that has moved since filing is marked.
 */
export function FiledComparison({
  hmrc,
  sent,
  current,
}: {
  hmrc: VatBoxes | null;
  sent: VatBoxes | null;
  current: VatBoxes;
}) {
  const filed = hmrc ?? sent;
  const rows = boxRows(current);
  return (
    <Table>
      <THead>
        <TR>
          <TH>Box</TH>
          {hmrc ? <TH className="text-right">HMRC holds</TH> : null}
          {sent ? <TH className="text-right">Sent from Alfa</TH> : null}
          <TH className="text-right">Books now</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((row) => {
          const moved = filed ? filed[row.key] !== row.value : false;
          return (
            <TR key={row.box}>
              <TD className="text-sm">
                <span className="text-muted">Box {row.box}</span>
              </TD>
              {hmrc ? <TD className="text-right tabular-nums">{formatBox(hmrc[row.key], row.unit)}</TD> : null}
              {sent ? <TD className="text-right tabular-nums">{formatBox(sent[row.key], row.unit)}</TD> : null}
              <TD className={cn("text-right tabular-nums", moved && "font-semibold text-warning")}>
                {formatBox(row.value, row.unit)}
                {moved ? <span className="block text-xs font-normal">Changed since filing</span> : null}
              </TD>
            </TR>
          );
        })}
      </TBody>
    </Table>
  );
}
