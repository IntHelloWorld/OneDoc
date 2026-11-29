/**
 * Compile-time exhaustiveness guard with fail-fast runtime throw.
 * Strictly rejects unexpected union variants at runtime (no silent fallback).
 */
export function assertNever(x: never, context?: string): never {
  const detail =
    x !== null && typeof x === "object" && "type" in x
      ? String((x as { type?: unknown }).type)
      : String(x);
  throw new Error(
    context
      ? `Unexpected exhaustive value in ${context}: ${detail}`
      : `Unexpected exhaustive value: ${detail}`
  );
}
