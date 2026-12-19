import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  evaluateAuthenticatedBrowserMutationOrigin,
  evaluateAuthenticatedBrowserReadOrigin,
} from "@/lib/browser-origin";

const ADMIN_HEADER = "x-norvana-admin-token";

const ADMIN_SESSION_COOKIE = "norvana_admin_session";

async function hasValidCurrentAdminSession(req: NextRequest) {
  // Avoid loading the database-backed identity module when no browser
  // session cookie exists.
  if (!req.cookies.get(ADMIN_SESSION_COOKIE)?.value) {
    return false;
  }

  // Load persistent owner-session verification only when needed.
  const { currentAdminSessionFromRequest } = await import(
    "@/lib/admin-session"
  );

  return Boolean(await currentAdminSessionFromRequest(req));
}

function constantTimeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireBrowserSameOrigin(req: NextRequest): NextResponse | null {
  const decision = evaluateAuthenticatedBrowserMutationOrigin({
    origin: req.headers.get("origin"),
    requestOrigin: req.nextUrl.origin,
    referer: req.headers.get("referer"),
    secFetchSite: req.headers.get("sec-fetch-site"),
  });

  if (decision.ok) return null;

  return NextResponse.json(
    { error: decision.reason, code: decision.code },
    { status: 403 }
  );
}


export function requireBrowserSameOriginRead(
  req: NextRequest
): NextResponse | null {
  const decision = evaluateAuthenticatedBrowserReadOrigin({
    method: req.method,
    origin: req.headers.get("origin"),
    requestOrigin: req.nextUrl.origin,
    referer: req.headers.get("referer"),
    secFetchSite: req.headers.get("sec-fetch-site"),
  });

  if (decision.ok) return null;

  return NextResponse.json(
    { error: decision.reason, code: decision.code },
    { status: 403 }
  );
}

export type RecoveryAdminActor = "recovery-admin-token" | "owner-session";

export type RecoveryAdminAuthResult =
  | { ok: true; actor: RecoveryAdminActor }
  | { ok: false; response: NextResponse };

export async function authenticateCurrentRecoveryAdmin(
  req: NextRequest,
  options?: {
    hasValidSession?: (req: NextRequest) => Promise<boolean>;
  }
): Promise<RecoveryAdminAuthResult> {
  if (
    options?.hasValidSession &&
    !(
      process.env.NODE_ENV === "test" &&
      process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS === "1"
    )
  ) {
    throw new Error(
      "NORVANA_ADMIN_TEST_SESSION_OVERRIDE_FORBIDDEN_OUTSIDE_TEST_CONTEXT"
    );
  }

  const configured = process.env.NORVANA_ADMIN_API_TOKEN;
  const supplied = req.headers.get(ADMIN_HEADER);

  if (configured && supplied && constantTimeEqual(configured, supplied)) {
    return { ok: true, actor: "recovery-admin-token" };
  }

  const checkSession = options?.hasValidSession ?? hasValidCurrentAdminSession;
  if (await checkSession(req)) {
    const originGate = requireBrowserSameOrigin(req);
    if (originGate) {
      return { ok: false, response: originGate };
    }
    return { ok: true, actor: "owner-session" };
  }

  if (!configured && !process.env.NORVANA_ADMIN_SESSION_SECRET) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Privileged Norvana mutations are disabled during recovery.",
          code: "NORVANA_ADMIN_BOUNDARY_NOT_CONFIGURED",
        },
        { status: 503 }
      ),
    };
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: "Unauthorized.", code: "NORVANA_ADMIN_AUTH_REQUIRED" },
      { status: 401 }
    ),
  };
}

/**
 * Temporary recovery boundary for privileged server mutations.
 *
 * This is intentionally NOT browser authentication. The Engine Room must use a
 * real server-side identity/session system before it is re-enabled for people.
 *
 * Until then, privileged endpoints fail closed unless a server-to-server caller
 * presents NORVANA_ADMIN_API_TOKEN in x-norvana-admin-token.
 */
export async function requireCurrentRecoveryAdmin(
  req: NextRequest
): Promise<NextResponse | null> {
  const configured = process.env.NORVANA_ADMIN_API_TOKEN;
  const supplied = req.headers.get(ADMIN_HEADER);

  if (configured && supplied && constantTimeEqual(configured, supplied)) {
    return null;
  }

  if (await hasValidCurrentAdminSession(req)) {
    return requireBrowserSameOrigin(req);
  }

  if (!configured && !process.env.NORVANA_ADMIN_SESSION_SECRET) {
    return NextResponse.json(
      {
        error: "Privileged Norvana mutations are disabled during recovery.",
        code: "NORVANA_ADMIN_BOUNDARY_NOT_CONFIGURED",
      },
      { status: 503 }
    );
  }

  return NextResponse.json(
    { error: "Unauthorized.", code: "NORVANA_ADMIN_AUTH_REQUIRED" },
    { status: 401 }
  );
}


export async function requireCurrentRecoveryAdminRead(
  req: NextRequest
): Promise<NextResponse | null> {
  const configured = process.env.NORVANA_ADMIN_API_TOKEN;
  const supplied = req.headers.get(ADMIN_HEADER);

  if (configured && supplied && constantTimeEqual(configured, supplied)) {
    return null;
  }

  if (await hasValidCurrentAdminSession(req)) {
    return requireBrowserSameOriginRead(req);
  }

  if (!configured && !process.env.NORVANA_ADMIN_SESSION_SECRET) {
    return NextResponse.json(
      {
        error: "Privileged Norvana reads are disabled during recovery.",
        code: "NORVANA_ADMIN_BOUNDARY_NOT_CONFIGURED",
      },
      { status: 503 }
    );
  }

  return NextResponse.json(
    { error: "Unauthorized.", code: "NORVANA_ADMIN_AUTH_REQUIRED" },
    { status: 401 }
  );
}

export function requireExternalFulfillmentEnabled(): NextResponse | null {
  if (process.env.NORVANA_EXTERNAL_FULFILLMENT_ENABLED !== "true") {
    return NextResponse.json(
      {
        error: "External supplier fulfillment is disabled during recovery.",
        code: "NORVANA_EXTERNAL_FULFILLMENT_DISABLED",
      },
      { status: 503 }
    );
  }
  return null;
}

export function requireSupplierConnectorsEnabled(): NextResponse | null {
  if (process.env.NORVANA_SUPPLIER_CONNECTORS_ENABLED !== "true") {
    return NextResponse.json(
      {
        error: "Supplier connectors are disabled during recovery.",
        code: "NORVANA_SUPPLIER_CONNECTORS_DISABLED",
      },
      { status: 503 }
    );
  }
  return null;
}
