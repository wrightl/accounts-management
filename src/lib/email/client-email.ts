import "server-only";
import { isDemoCompany } from "@/lib/demo/guard";
import { sendEmail, type EmailMessage, type EmailResult } from "@/lib/email";

/**
 * Email a company's client (an invoice, reminder, quote or credit note).
 * A demo company's clients are fictional, so nothing is sent for it: the
 * screens behave exactly as if it had been.
 */
export async function sendClientEmail(
  companyId: string,
  message: EmailMessage,
): Promise<EmailResult & { suppressed?: true }> {
  if (await isDemoCompany(companyId)) {
    console.info(
      JSON.stringify({
        level: "info",
        msg: "email.client.demo_suppressed",
        companyId,
        subject: message.subject,
      }),
    );
    return { id: null, suppressed: true };
  }
  return sendEmail(message);
}
