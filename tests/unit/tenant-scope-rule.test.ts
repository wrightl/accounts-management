import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import tenantScope, {
  CHILD_TABLES,
  COMPANY_TABLES,
  NOT_COMPANY_OWNED,
} from "../../eslint-rules/tenant-scope.mjs";

const rule = tenantScope.rules["require-company-scope"];
const tester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: "module" },
});
const error = (table: string) => ({ messageId: "unscoped", data: { table } });
const joinError = (table: string) => ({ messageId: "unscopedJoin", data: { table } });

describe("tenant-scope/require-company-scope", () => {
  tester.run("require-company-scope", rule, {
    valid: [
      // Joined to the parent and filtered on the company.
      `async function f(db, companyId, id) {
        await db.select().from(payments)
          .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
          .where(and(eq(payments.invoiceId, id), eq(invoices.companyId, companyId)));
      }`,
      // A joined company table limited to the company in its join condition.
      `async function f(db, companyId) {
        await db.select().from(invoices)
          .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
          .where(eq(invoices.companyId, companyId));
      }`,
      `async function f(db, companyId) {
        await db.select().from(expenses)
          .leftJoin(clients, and(eq(expenses.clientId, clients.id), eq(clients.companyId, companyId)))
          .where(eq(expenses.companyId, companyId));
      }`,
      // ...or in the statement's filter.
      `async function f(db, companyId) {
        await db.select().from(invoices)
          .innerJoin(clients, eq(invoices.clientId, clients.id))
          .where(and(eq(invoices.companyId, companyId), eq(clients.companyId, companyId)));
      }`,
      // Tied to the tenant row itself.
      `async function f(db) {
        await db.select().from(companies).leftJoin(companyBilling, eq(companyBilling.companyId, companies.id));
      }`,
      // users.companyId is only the company open now, so joins to users aren't checked.
      `async function f(db, companyId) {
        await db.select().from(auditLog).leftJoin(users, eq(auditLog.actorUserId, users.id))
          .where(eq(auditLog.companyId, companyId));
      }`,
      // A scope helper.
      `async function f(tx, companyId, id) {
        await tx.delete(invoiceLineItems).where(and(
          eq(invoiceLineItems.invoiceId, id),
          rowOfCompany(invoiceLineItems.invoiceId, invoices, companyId),
        ));
      }`,
      `async function f(db, companyId) {
        await db.select().from(reconciliationMatches).where(matchOfCompany(companyId));
      }`,
      // A condition built a line earlier, directly or through another local.
      `async function f(db, companyId, filters) {
        const where = bankListWhere(companyId, filters);
        await db.select().from(bankTransactions).where(where);
      }`,
      `async function f(tx, companyId, ids) {
        const own = transactionIdsOfCompany(tx, companyId, ids);
        const ownMatches = inArray(reconciliationMatches.bankTransactionId, own);
        await tx.delete(reconciliationMatches).where(ownMatches);
      }`,
      // A child table joined from a company-owned table filtered on the company.
      `async function f(db, companyId) {
        await db.select().from(invoices)
          .leftJoin(payments, eq(payments.invoiceId, invoices.id))
          .where(eq(invoices.companyId, companyId));
      }`,
      // Scoped through a join from another child table's scoped parent.
      `async function f(db, companyId) {
        await db.select().from(reconciliationMatches)
          .innerJoin(payments, eq(payments.id, reconciliationMatches.paymentId))
          .where(matchOfCompany(companyId));
      }`,
      // Inserts have no WHERE.
      `async function f(db, id) { await db.insert(payments).values({ invoiceId: id }); }`,
      // Tables that aren't child tables.
      `async function f(db) { await db.select().from(fxRates); }`,
      `async function f(db, id) { await db.select().from(invoices).where(eq(invoices.id, id)); }`,
    ],
    invalid: [
      {
        code: `async function f(db, id) {
          await db.select().from(payments).where(eq(payments.invoiceId, id));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(tx, id, amount) {
          await tx.update(payments).set({ amountPence: amount }).where(eq(payments.id, id));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(tx, id) {
          await tx.delete(schema.quoteLineItems).where(eq(schema.quoteLineItems.quoteId, id));
        }`,
        errors: [error("quoteLineItems")],
      },
      // Data from an earlier scoped read doesn't count: the scope must be in the statement.
      {
        code: `async function f(db, companyId) {
          const rows = await db.select().from(invoices).where(eq(invoices.companyId, companyId));
          const ids = rows.map((r) => r.id);
          await db.select().from(payments).where(inArray(payments.invoiceId, ids));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(tx, companyId, id) {
          const inv = await lockInvoice(tx, companyId, id);
          await tx.select().from(payments).where(eq(payments.invoiceId, inv.id));
        }`,
        errors: [error("payments")],
      },
      // companyId outside the filter doesn't count.
      {
        code: `async function f(db, companyId, id) {
          await db.select().from(payments).where(eq(payments.invoiceId, id)).then(() => audit(companyId));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId, ids) {
          await db.select({ companyId: invoices.companyId }).from(payments)
            .where(inArray(payments.invoiceId, ids)).limit(companyId.length);
        }`,
        errors: [error("payments")],
      },
      // Nor does passing it to a Drizzle operator against an unrelated column.
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(eq(payments.invoiceId, companyId));
        }`,
        errors: [error("payments")],
      },
      // A joined child table needs the statement scoped too.
      {
        code: `async function f(db, id) {
          await db.select().from(invoices)
            .innerJoin(payments, eq(payments.invoiceId, invoices.id))
            .where(eq(invoices.id, id));
        }`,
        errors: [error("payments")],
      },
      // Scopes that look right but don't restrict the rows.
      {
        code: `async function f(db, companyId, x) {
          await db.select().from(payments).innerJoin(invoices, eq(invoices.id, payments.invoiceId))
            .where(or(eq(invoices.companyId, companyId), eq(payments.id, x)));
        }`,
        errors: [error("payments"), joinError("invoices")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(eq(payments.id, getThing(companyId)));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(not(paymentOfCompany(companyId)));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments)
            .where(sql\`invoice_id in (select id from invoices where company_id = \${companyId}) or true\`);
        }`,
        errors: [error("payments")],
      },
      // A scope helper needs the company id, and its column must be from the checked table.
      {
        code: `async function f(db, someOtherId, id) {
          await db.select().from(payments).where(and(
            eq(payments.id, id),
            rowOfCompany(payments.invoiceId, invoices, someOtherId),
          ));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId, id) {
          await db.select().from(payments).where(and(
            eq(payments.id, id),
            rowOfCompany(invoiceLineItems.invoiceId, invoices, companyId),
          ));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, id) {
          await db.select().from(payments).where(paymentsOfCompany(id));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(inArray(payments.invoiceId, invoiceIds(companyId)));
        }`,
        errors: [error("payments")],
      },
      // A company filter on a table the statement doesn't read or inner-join.
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(eq(clients.companyId, companyId));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).leftJoin(invoices, eq(invoices.id, payments.invoiceId))
            .where(eq(invoices.companyId, companyId));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId, someOtherId) {
          await db.select().from(payments).innerJoin(invoices, eq(invoices.id, payments.invoiceId))
            .where(eq(invoices.companyId, someOtherId));
        }`,
        errors: [error("payments"), joinError("invoices")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(sql\`\${clients.companyId} = \${companyId}\`);
        }`,
        errors: [error("payments")],
      },
      // A listed helper only scopes its own table; an unlisted one never counts.
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(matchOfCompany(companyId));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(paymentsWhere(companyId));
        }`,
        errors: [error("payments")],
      },
      // A scoped subquery must be matched against a column of the statement's table.
      {
        code: `async function f(tx, companyId, ids) {
          await tx.delete(reconciliationMatches)
            .where(inArray(payments.id, transactionIdsOfCompany(tx, companyId, ids)));
        }`,
        errors: [error("reconciliationMatches")],
      },
      // Raw SQL and inline subqueries aren't accepted: the rule can't tell what
      // company_id is compared with, or whether the ids belong in the column.
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments).where(sql\`invoice_id in (select id from invoices where company_id = \${companyId})\`);
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db, someOtherId) {
          await db.select().from(payments).where(sql\`invoice_id in (select id from invoices where company_id = \${someOtherId})\`);
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(db) {
          await db.select().from(payments).where(sql\`company_id is not null\`);
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(tx, companyId) {
          await tx.select().from(payments).where(inArray(
            payments.invoiceId,
            tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.companyId, companyId)),
          ));
        }`,
        errors: [error("payments")],
      },
      {
        code: `async function f(tx, companyId) {
          await tx.delete(reconciliationMatches).where(inArray(
            reconciliationMatches.bankTransactionId,
            tx.select({ id: bankTransactions.id }).from(bankTransactions)
              .where(rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId)),
          ));
        }`,
        errors: [error("reconciliationMatches")],
      },
      // A subquery helper's ids only belong in its own column.
      {
        code: `async function f(tx, companyId, ids) {
          await tx.delete(reconciliationMatches)
            .where(inArray(reconciliationMatches.invoiceId, transactionIdsOfCompany(tx, companyId, ids)));
        }`,
        errors: [error("reconciliationMatches")],
      },
      // An outer join's condition doesn't remove rows.
      {
        code: `async function f(db, companyId) {
          await db.select().from(payments)
            .leftJoin(invoices, and(eq(invoices.id, payments.invoiceId), eq(invoices.companyId, companyId)));
        }`,
        errors: [error("payments")],
      },
      // A scope that only applies on one branch.
      {
        code: `async function f(db, companyId, where) {
          await db.select().from(payments).where(where ? and(where, eq(invoices.companyId, companyId)) : undefined);
        }`,
        errors: [error("payments")],
      },
      // A joined company table needs its own company filter: scoping the main
      // table doesn't stop a foreign key pulling in another company's row.
      {
        code: `async function f(db, companyId) {
          await db.select().from(invoices).innerJoin(clients, eq(invoices.clientId, clients.id))
            .where(eq(invoices.companyId, companyId));
        }`,
        errors: [joinError("clients")],
      },
      {
        code: `async function f(db, companyId) {
          await db.select().from(expenses).leftJoin(orders, eq(expenses.orderId, orders.id))
            .where(eq(expenses.companyId, companyId));
        }`,
        errors: [joinError("orders")],
      },
      // Not in an or(…), and not against an unrelated value.
      {
        code: `async function f(db, companyId) {
          await db.select().from(invoices)
            .innerJoin(clients, or(eq(invoices.clientId, clients.id), eq(clients.companyId, companyId)))
            .where(eq(invoices.companyId, companyId));
        }`,
        errors: [joinError("clients")],
      },
      {
        code: `async function f(db, companyId, otherId) {
          await db.select().from(invoices)
            .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, otherId)))
            .where(eq(invoices.companyId, companyId));
        }`,
        errors: [joinError("clients")],
      },
      // Relational queries can't be checked, so they're reported.
      {
        code: `async function f(db) { await db.query.payments.findMany(); }`,
        errors: [{ messageId: "relational", data: { table: "payments" } }],
      },
    ],
  });
});

describe("tenant-scope table lists", () => {
  it("covers every schema table without a company_id column", () => {
    const withoutCompany = Object.entries(schema)
      .filter(([, value]) => value instanceof PgTable)
      .filter(([, table]) =>
        !getTableConfig(table as PgTable).columns.some((c) => c.name === "company_id"),
      )
      .map(([name]) => name)
      .sort();
    // A new table without company_id must be added to CHILD_TABLES (and scoped
    // through its parent) or, if no company owns it, to NOT_COMPANY_OWNED.
    expect([...CHILD_TABLES, ...NOT_COMPANY_OWNED].sort()).toEqual(withoutCompany);
  });

  it("lists every schema table with a company_id column", () => {
    const withCompany = Object.entries(schema)
      .filter(([, value]) => value instanceof PgTable)
      .filter(([, table]) => getTableConfig(table as PgTable).columns.some((c) => c.name === "company_id"))
      .map(([name]) => name)
      .sort();
    // A new table with company_id goes in COMPANY_TABLES, so joins to it are checked.
    expect([...COMPANY_TABLES].sort()).toEqual(withCompany);
  });
});
