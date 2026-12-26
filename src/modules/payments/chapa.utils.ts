export interface ChapaV2InitResponse {
  status?: string;
  message?: unknown;
  checkout_url?: string;
  payment_url?: string;
  reference?: string;
  chapa_reference?: string;
  id?: string;
  data?: {
    checkout_url?: string;
    payment_url?: string;
    reference?: string;
    chapa_reference?: string;
    merchant_reference?: string;
    id?: string;
  };
}

export interface ChapaV2VerifyResponse {
  status?: string;
  message?: unknown;
  reference?: string;
  chapa_reference?: string;
  merchant_reference?: string;
  amount?: string | number;
  service_fee?: string | number | null;
  currency?: string;
  data?: {
    status?: string;
    tx_ref?: string;
    reference?: string;
    chapa_reference?: string;
    merchant_reference?: string;
    amount?: string | number;
    service_fee?: string | number | null;
    currency?: string;
    payment_method?: string;
    processor_reference?: string;
    reason?: string | null;
  };
}

export interface ChapaVerificationExpectation {
  expectedAmount: string | number | { toString(): string };
  expectedCurrency: string;
  expectedMerchantReference: string;
}

export type ChapaVerificationFailureCode =
  | "NOT_PAID"
  | "REFERENCE_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "AMOUNT_MISMATCH";

export interface ChapaVerificationSuccess {
  ok: true;
  chapaReference?: string;
  merchantReference: string;
  currency: string;
  chargedAmountCents: number;
  serviceFeeCents: number;
  netAmountCents: number;
  expectedAmountCents: number;
}

export interface ChapaVerificationFailure {
  ok: false;
  code: ChapaVerificationFailureCode;
  message: string;
}

export type ChapaVerificationResult = ChapaVerificationSuccess | ChapaVerificationFailure;

const PAID_TRANSACTION_STATUSES = new Set(["success", "succeeded", "paid", "completed"]);

/**
 * Converts a major-unit currency amount (e.g., ETB "3000.00") into exact integer minor units (cents).
 * Parses decimal strings directly to avoid floating-point rounding drift.
 */
export function toMinorUnits(amount: string | number | { toString(): string }): number {
  const str = String(amount).trim();
  if (/^\d+(?:\.\d{1,2})?$/.test(str)) {
    const [whole, frac = ""] = str.split(".");
    const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    return Number.isSafeInteger(cents) ? cents : Number.NaN;
  }

  const numeric = Number(str);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return Number.NaN;
  }

  const rounded = Math.round(numeric * 100);
  return Number.isSafeInteger(rounded) ? rounded : Number.NaN;
}

function parseNonNegativeMinorInt(raw: string | number | null | undefined): number | null {
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isSafeInteger(num) || num < 0) {
    return Number.NaN;
  }
  return num;
}

/**
 * Checks that Chapa v2 reports the underlying transaction as paid.
 * Requires `data.status` to be a paid status and never falls back to the top-level API envelope `status`.
 */
export function isChapaV2PaymentPaid(result: ChapaV2VerifyResponse): boolean {
  if (result.status !== undefined) {
    const envelopeStatus =
      typeof result.status === "string" ? result.status.trim().toLowerCase() : "";
    if (envelopeStatus !== "success") {
      return false;
    }
  }

  const txStatus =
    typeof result.data?.status === "string" ? result.data.status.trim().toLowerCase() : "";
  return txStatus.length > 0 && PAID_TRANSACTION_STATUSES.has(txStatus);
}

/**
 * Validates a Chapa v2 verification response against expected payment attributes:
 * 1. Transaction status (`data.status` is paid)
 * 2. Merchant reference (`data.merchant_reference` matches `tx_ref`)
 * 3. Currency (`data.currency` matches expected currency)
 * 4. Amount in integer minor units (cents), accounting for Chapa's `data.service_fee`
 *    when the fee is added to the customer's total (`amount - service_fee === expectedCents`)
 *    or absorbed by the merchant (`amount === expectedCents`).
 */
export function validateChapaV2Verification(
  result: ChapaV2VerifyResponse,
  expectation: ChapaVerificationExpectation
): ChapaVerificationResult {
  if (!isChapaV2PaymentPaid(result)) {
    return {
      ok: false,
      code: "NOT_PAID",
      message: "Chapa transaction is not verified as successful",
    };
  }

  const expectedRef = expectation.expectedMerchantReference.trim();
  const returnedRefRaw =
    result.data?.merchant_reference ?? result.data?.tx_ref ?? result.merchant_reference;
  const returnedRef = typeof returnedRefRaw === "string" ? returnedRefRaw.trim() : "";

  if (!returnedRef || returnedRef !== expectedRef) {
    return {
      ok: false,
      code: "REFERENCE_MISMATCH",
      message: "Chapa verified merchant reference does not match expected payment reference",
    };
  }

  const expectedCurrency = (expectation.expectedCurrency || "ETB").trim().toUpperCase();
  const returnedCurrencyRaw = result.data?.currency ?? result.currency;
  const returnedCurrency =
    typeof returnedCurrencyRaw === "string" ? returnedCurrencyRaw.trim().toUpperCase() : "";

  if (!returnedCurrency || returnedCurrency !== expectedCurrency) {
    return {
      ok: false,
      code: "CURRENCY_MISMATCH",
      message: "Chapa verified currency does not match expected payment currency",
    };
  }

  const expectedCents = toMinorUnits(expectation.expectedAmount);
  if (!Number.isSafeInteger(expectedCents) || expectedCents <= 0) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      message: "Chapa verified amount does not match expected payment amount",
    };
  }

  const chargedAmountCents = parseNonNegativeMinorInt(result.data?.amount ?? result.amount);
  if (chargedAmountCents === null || Number.isNaN(chargedAmountCents) || chargedAmountCents <= 0) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      message: "Chapa verified amount does not match expected payment amount",
    };
  }

  const parsedFee = parseNonNegativeMinorInt(result.data?.service_fee ?? result.service_fee);
  if (Number.isNaN(parsedFee)) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      message: "Chapa verified amount does not match expected payment amount",
    };
  }
  const serviceFeeCents = parsedFee ?? 0;

  if (serviceFeeCents >= chargedAmountCents) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      message: "Chapa verified amount does not match expected payment amount",
    };
  }

  const netAmountCents = chargedAmountCents - serviceFeeCents;
  // Chapa v2 returns amounts and service_fee in integer cents:
  // - Customer-pays-fee mode: `amount` includes `service_fee`, so `amount - service_fee === expectedCents`.
  // - Merchant-pays-fee / zero-fee mode: `amount === expectedCents`.
  const amountMatches =
    netAmountCents === expectedCents || chargedAmountCents === expectedCents;

  if (!amountMatches) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      message: "Chapa verified amount does not match expected payment amount",
    };
  }

  const chapaRefRaw =
    result.data?.chapa_reference ?? result.data?.reference ?? result.chapa_reference ?? result.reference;
  const chapaReference =
    typeof chapaRefRaw === "string" && chapaRefRaw.trim().length > 0
      ? chapaRefRaw.trim()
      : undefined;

  return {
    ok: true,
    ...(chapaReference ? { chapaReference } : {}),
    merchantReference: returnedRef,
    currency: returnedCurrency,
    chargedAmountCents,
    serviceFeeCents,
    netAmountCents,
    expectedAmountCents: expectedCents,
  };
}
