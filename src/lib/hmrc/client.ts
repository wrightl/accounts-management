import "server-only";
import { writeAudit } from "@/lib/audit";
import { hmrcConfig } from "@/lib/hmrc/config";
import { getHmrcAccessToken } from "@/lib/hmrc/connections";
import { buildFraudHeaders, type HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { vendorDetails } from "@/lib/hmrc/vendor";

/** HMRC answered an API call with an error. */
export class HmrcApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** HMRC's error code, e.g. "INVALID_VRN" or "NOT_FOUND". */
    readonly code: string | null,
    /** HMRC's X-CorrelationId, for support queries; null when HMRC didn't answer. */
    readonly correlationId: string | null = null,
    /** HMRC's error body, for the submission record. */
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = "HmrcApiError";
  }
}

export interface HmrcRequest {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** Path on HMRC's API host, e.g. "/organisations/vat/123456789/obligations". */
  path: string;
  /**
   * The path as the audit log records it, when `path` holds something that
   * shouldn't be kept there, such as a National Insurance number.
   */
  auditPath?: string;
  query?: Record<string, string>;
  body?: unknown;
  /** API version for the Accept header; most HMRC APIs are 1.0. */
  apiVersion?: string;
  /**
   * Who and what the call is for, for HMRC's fraud prevention headers: from
   * hmrcClientContext() when a person asked for it, hmrcBatchContext() otherwise.
   */
  fraud: HmrcFraudContext;
  /** The person the call is made for, for the audit log; null for scheduled work. */
  actorUserId: string | null;
  /**
   * HMRC sandbox test scenario (the Gov-Test-Scenario header), e.g.
   * "QUARTERLY_ONE_MET". Ignored outside the sandbox.
   */
  testScenario?: string;
}

/**
 * Call an HMRC API as the company: a current access token (refreshed when
 * needed), HMRC's versioned Accept header, the fraud prevention headers, a
 * timeout, and an audit entry for
 * every call with its method, path and status. Returns the parsed JSON body,
 * or null for an empty one.
 */
export async function hmrcFetch<T = unknown>(
  companyId: string,
  request: HmrcRequest,
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<T | null> {
  return (await hmrcCall<T>(companyId, request, options)).body;
}

/** Like {@link hmrcFetch}, with the HTTP status and HMRC's correlation ID as well. */
export async function hmrcCall<T = unknown>(
  companyId: string,
  request: HmrcRequest,
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<{ status: number; body: T | null; correlationId: string | null }> {
  const config = hmrcConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const { accessToken, connectionId } = await getHmrcAccessToken(companyId, options);
  const method = request.method ?? "GET";

  const url = new URL(request.path, config.apiBase);
  for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.set(k, v);

  let response: Response | null = null;
  let failure: unknown = null;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: `application/vnd.hmrc.${request.apiVersion ?? "1.0"}+json`,
        Authorization: `Bearer ${accessToken}`,
        ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...buildFraudHeaders(request.fraud, vendorDetails()),
        ...(request.testScenario && config.environment === "sandbox"
          ? { "Gov-Test-Scenario": request.testScenario }
          : {}),
      },
      body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    failure = e;
  }

  await writeAudit({
    companyId,
    actorUserId: request.actorUserId,
    action: "hmrc.api",
    entityType: "hmrc_connection",
    entityId: connectionId,
    meta: {
      method,
      path: request.auditPath ?? request.path,
      status: response?.status ?? null,
      connectionMethod: request.fraud.method,
    },
  });

  if (!response) {
    throw new HmrcApiError(
      failure instanceof Error && failure.name === "TimeoutError"
        ? "HMRC took too long to answer. Try again in a minute."
        : "HMRC couldn't be reached. Try again in a minute.",
      null,
      null,
    );
  }
  const text = await response.text();
  const json: unknown = text ? safeJson(text) : null;
  const correlationId = response.headers?.get?.("X-CorrelationId") ?? null;
  if (!response.ok) {
    const body = json && typeof json === "object" ? (json as { code?: unknown; message?: unknown }) : {};
    const code = typeof body.code === "string" ? body.code : null;
    const message = typeof body.message === "string" ? body.message : `HMRC returned ${response.status}`;
    throw new HmrcApiError(message, response.status, code, correlationId, json);
  }
  return { status: response.status, body: json as T | null, correlationId };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
