/** Postgres' error code. Drizzle wraps the driver's error, so it's on the cause. */
function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.cause?.code ?? e?.code;
}

/** Someone else inserted the same thing first. */
export const isUniqueViolation = (err: unknown) => pgCode(err) === "23505";
