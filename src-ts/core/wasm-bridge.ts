interface LegalWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  wasm_is_valid_date(year: number, month: number, day: number): number;
  wasm_days_from_civil(year: number, month: number, day: number): bigint;
  wasm_days_between(y1: number, m1: number, d1: number, y2: number, m2: number, d2: number): bigint;
  wasm_simple_interest(principalPaise: bigint, rateBps: bigint, days: bigint, dayBasis: bigint): bigint;
  wasm_validate_withdrawal(deposited: bigint, alreadyWithdrawn: bigint, request: bigint): number;
  wasm_deposit_status(deposited: bigint, withdrawn: bigint): number;
  wasm_cpc60_attachable_salary(netSalaryPaise: bigint): bigint;
  wasm_allocate_recovery(payment: bigint, costs: bigint, interest: bigint, principal: bigint, outPtr: number): void;
  wasm_execution_limitation(
    decreeY: number, decreeM: number, decreeD: number,
    asofY: number, asofM: number, asofD: number,
    outPtr: number,
  ): void;
  wasm_validate_date_order(y1: number, m1: number, d1: number, y2: number, m2: number, d2: number): number;
  wasm_validate_bounds(amountPaise: bigint, rateBps: bigint): number;
  wasm_sha256(inPtr: number, inLen: number, outPtr: number): void;
}

let wasmExports: LegalWasmExports | null = null;

export function isWasmActive(): boolean {
  return wasmExports !== null;
}

export async function initLegalWasm(wasmBytesOrUrl: Uint8Array | ArrayBuffer | string = '/wasm/legal_engine.wasm'): Promise<boolean> {
  try {
    let buffer: ArrayBuffer;
    if (typeof wasmBytesOrUrl === 'string') {
      const resp = await fetch(wasmBytesOrUrl);
      if (!resp.ok) return false;
      buffer = await resp.arrayBuffer();
    } else if (wasmBytesOrUrl instanceof Uint8Array) {
      buffer = wasmBytesOrUrl.buffer.slice(
        wasmBytesOrUrl.byteOffset,
        wasmBytesOrUrl.byteOffset + wasmBytesOrUrl.byteLength,
      ) as ArrayBuffer;
    } else {
      buffer = wasmBytesOrUrl;
    }
    const { instance } = await WebAssembly.instantiate(buffer, {});
    wasmExports = instance.exports as unknown as LegalWasmExports;
    return true;
  } catch {
    wasmExports = null;
    return false;
  }
}

export function resetWasmForTesting(): void {
  wasmExports = null;
}

// ---------- Exact BigInt TypeScript Fallback (100% parity with Rust i128) ----------

export function tsIsLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function tsDaysInMonth(year: number, month: number): number {
  switch (month) {
    case 1: case 3: case 5: case 7: case 8: case 10: case 12: return 31;
    case 4: case 6: case 9: case 11: return 30;
    case 2: return tsIsLeapYear(year) ? 29 : 28;
    default: return 0;
  }
}

export function tsIsValidDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12) return false;
  return day >= 1 && day <= tsDaysInMonth(year, month);
}

export function tsDaysFromCivil(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.trunc((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const doy = Math.trunc((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.trunc(yoe / 4) - Math.trunc(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function tsDaysBetween(y1: number, m1: number, d1: number, y2: number, m2: number, d2: number): number {
  if (!tsIsValidDate(y1, m1, d1) || !tsIsValidDate(y2, m2, d2)) return -1;
  const diff = tsDaysFromCivil(y2, m2, d2) - tsDaysFromCivil(y1, m1, d1);
  return diff < 0 ? 0 : diff;
}

function toSafeBigInt(n: number): bigint {
  if (!Number.isFinite(n)) return 0n;
  return BigInt(Math.round(n));
}

export function tsCalcSimpleInterestPaise(
  principalPaise: number,
  rateBps: number,
  days: number,
  dayBasis: number = 365,
): number {
  if (principalPaise <= 0 || rateBps <= 0 || days <= 0 || dayBasis <= 0) return 0;
  const num = toSafeBigInt(principalPaise) * toSafeBigInt(rateBps) * toSafeBigInt(days);
  const den = 10000n * toSafeBigInt(dayBasis);
  return Number((num + den / 2n) / den);
}

export function tsValidateWithdrawal(deposited: number, alreadyWithdrawn: number, request: number): number {
  if (request <= 0 || deposited <= 0 || alreadyWithdrawn < 0) return 1;
  if (toSafeBigInt(alreadyWithdrawn) + toSafeBigInt(request) > toSafeBigInt(deposited)) return 2;
  return 0;
}

export function tsDepositStatusCode(deposited: number, withdrawn: number): number {
  if (deposited <= 0) return 0;
  if (withdrawn < 0 || withdrawn > deposited) return -1;
  if (withdrawn === 0) return 1;
  if (withdrawn < deposited) return 2;
  return 3;
}

export function tsAllocateRecoveryPaise(
  payment: number,
  costs: number,
  interest: number,
  principal: number,
): [number, number, number, number] {
  if (payment <= 0) return [0, 0, 0, 0];
  let rem = payment;
  const toCosts = Math.min(rem, Math.max(0, costs));
  rem -= toCosts;
  const toInterest = Math.min(rem, Math.max(0, interest));
  rem -= toInterest;
  const toPrincipal = Math.min(rem, Math.max(0, principal));
  rem -= toPrincipal;
  return [toCosts, toInterest, toPrincipal, rem];
}

export function tsCpc60AttachableSalary(netSalaryPaise: number): number {
  const EXEMPT_BASE = 100000n; // Rs 1,000.00
  const net = toSafeBigInt(netSalaryPaise);
  if (net <= EXEMPT_BASE) return 0;
  return Number((net - EXEMPT_BASE) / 3n);
}

export function tsExecutionLimitation(
  decreeY: number, decreeM: number, decreeD: number,
  asofY: number, asofM: number, asofD: number,
): [number, number] {
  if (!tsIsValidDate(decreeY, decreeM, decreeD) || !tsIsValidDate(asofY, asofM, asofD)) {
    return [-999999, 0];
  }
  const expY = decreeY + 12;
  const expD = Math.min(decreeD, tsDaysInMonth(expY, decreeM));
  const twoY = decreeY + 2;
  const twoD = Math.min(decreeD, tsDaysInMonth(twoY, decreeM));
  const asofS = tsDaysFromCivil(asofY, asofM, asofD);
  const expS = tsDaysFromCivil(expY, decreeM, expD);
  const twoS = tsDaysFromCivil(twoY, decreeM, twoD);
  return [expS - asofS, asofS >= twoS ? 1 : 0];
}

// ---------- Unified Public Bridge (Rust WASM primary -> TS BigInt fallback) ----------

export function isValidDate(year: number, month: number, day: number): boolean {
  if (wasmExports) return wasmExports.wasm_is_valid_date(year, month, day) === 1;
  return tsIsValidDate(year, month, day);
}

export function daysBetween(y1: number, m1: number, d1: number, y2: number, m2: number, d2: number): number {
  if (wasmExports) return Number(wasmExports.wasm_days_between(y1, m1, d1, y2, m2, d2));
  return tsDaysBetween(y1, m1, d1, y2, m2, d2);
}

export function calcSimpleInterestPaise(
  principalPaise: number,
  rateBps: number,
  days: number,
  dayBasis: number = 365,
): number {
  if (wasmExports) {
    return Number(
      wasmExports.wasm_simple_interest(
        toSafeBigInt(principalPaise),
        toSafeBigInt(rateBps),
        toSafeBigInt(days),
        toSafeBigInt(dayBasis),
      ),
    );
  }
  return tsCalcSimpleInterestPaise(principalPaise, rateBps, days, dayBasis);
}

export function validateWithdrawal(depositedPaise: number, alreadyWithdrawnPaise: number, requestPaise: number): number {
  if (wasmExports) {
    return wasmExports.wasm_validate_withdrawal(
      toSafeBigInt(depositedPaise),
      toSafeBigInt(alreadyWithdrawnPaise),
      toSafeBigInt(requestPaise),
    );
  }
  return tsValidateWithdrawal(depositedPaise, alreadyWithdrawnPaise, requestPaise);
}

export function depositStatusCode(depositedPaise: number, withdrawnPaise: number): number {
  if (wasmExports) {
    return wasmExports.wasm_deposit_status(toSafeBigInt(depositedPaise), toSafeBigInt(withdrawnPaise));
  }
  return tsDepositStatusCode(depositedPaise, withdrawnPaise);
}

export function allocateRecoveryPaise(
  paymentPaise: number,
  costsPaise: number,
  interestPaise: number,
  principalPaise: number,
): [number, number, number, number] {
  if (wasmExports) {
    const outPtr = wasmExports.alloc(32);
    try {
      wasmExports.wasm_allocate_recovery(
        toSafeBigInt(paymentPaise),
        toSafeBigInt(costsPaise),
        toSafeBigInt(interestPaise),
        toSafeBigInt(principalPaise),
        outPtr,
      );
      const view = new BigInt64Array(wasmExports.memory.buffer, outPtr, 4);
      return [Number(view[0] ?? 0n), Number(view[1] ?? 0n), Number(view[2] ?? 0n), Number(view[3] ?? 0n)];
    } finally {
      wasmExports.dealloc(outPtr, 32);
    }
  }
  return tsAllocateRecoveryPaise(paymentPaise, costsPaise, interestPaise, principalPaise);
}

export function cpc60AttachableSalary(netSalaryPaise: number): number {
  if (wasmExports) {
    return Number(wasmExports.wasm_cpc60_attachable_salary(toSafeBigInt(netSalaryPaise)));
  }
  return tsCpc60AttachableSalary(netSalaryPaise);
}

export function executionLimitation(
  decreeY: number, decreeM: number, decreeD: number,
  asofY: number, asofM: number, asofD: number,
): [number, number] {
  if (wasmExports) {
    const outPtr = wasmExports.alloc(16);
    try {
      wasmExports.wasm_execution_limitation(decreeY, decreeM, decreeD, asofY, asofM, asofD, outPtr);
      const view = new BigInt64Array(wasmExports.memory.buffer, outPtr, 2);
      return [Number(view[0] ?? 0n), Number(view[1] ?? 0n)];
    } finally {
      wasmExports.dealloc(outPtr, 16);
    }
  }
  return tsExecutionLimitation(decreeY, decreeM, decreeD, asofY, asofM, asofD);
}

export function validateDateOrder(y1: number, m1: number, d1: number, y2: number, m2: number, d2: number): number {
  if (wasmExports) return wasmExports.wasm_validate_date_order(y1, m1, d1, y2, m2, d2);
  if (!tsIsValidDate(y1, m1, d1) || !tsIsValidDate(y2, m2, d2)) return 1;
  return tsDaysFromCivil(y2, m2, d2) < tsDaysFromCivil(y1, m1, d1) ? 2 : 0;
}

export function validateFinancialBounds(amountPaise: number, rateBps: number): number {
  if (wasmExports) return wasmExports.wasm_validate_bounds(toSafeBigInt(amountPaise), toSafeBigInt(rateBps));
  if (amountPaise < 0 || amountPaise > 1_000_000_000_000) return 3;
  if (rateBps < 0 || rateBps > 10_000) return 4;
  return 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  if (wasmExports) {
    const inLen = data.byteLength;
    const inPtr = inLen > 0 ? wasmExports.alloc(inLen) : 0;
    const outPtr = wasmExports.alloc(32);
    try {
      if (inLen > 0) {
        new Uint8Array(wasmExports.memory.buffer, inPtr, inLen).set(data);
      }
      wasmExports.wasm_sha256(inPtr, inLen, outPtr);
      const digest = new Uint8Array(wasmExports.memory.buffer, outPtr, 32).slice();
      return bytesToHex(digest);
    } finally {
      if (inLen > 0) wasmExports.dealloc(inPtr, inLen);
      wasmExports.dealloc(outPtr, 32);
    }
  }
  const cleanBuf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', cleanBuf);
  return bytesToHex(new Uint8Array(hashBuf));
}
