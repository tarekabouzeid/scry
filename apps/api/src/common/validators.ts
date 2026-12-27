import { BadRequestException, type ArgumentMetadata, type PipeTransform } from "@nestjs/common";
import { Transform } from "class-transformer";
import { ValidateBy, ValidateIf, buildMessage, isISO8601 } from "class-validator";

/** Trim before the length checks, so spaces alone don't count as text. */
export const Trimmed = () =>
  Transform(({ value }) => (typeof value === "string" ? value.trim() : value));

/**
 * May be left out, but not sent as null. (class-validator's IsOptional lets
 * null through, which then fails in the database.) Use IsOptional where null
 * means "clear it".
 */
export const OptionalNotNull = () => ValidateIf((_, value) => value !== undefined);

/** A real calendar day Postgres can store: `2026-02-28`, or a timestamp starting with one. */
export function isDay(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const [, y, m, d, time] = /^(?!0000)(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(value) ?? [];
  if (!y || !m || !d || (time && !isISO8601(value))) return false;
  // Not a string round trip: Date reads the first century as 1900-1999.
  const day = new Date(0);
  day.setUTCFullYear(Number(y), Number(m) - 1, Number(d));
  return day.getUTCMonth() === Number(m) - 1 && day.getUTCDate() === Number(d);
}

export const IsDay = () =>
  ValidateBy({
    name: "isDay",
    validator: {
      validate: isDay,
      defaultMessage: buildMessage((each) => `${each}$property must be a date like 2026-02-28`),
    },
  });

/** Postgres can't store NUL in text, and nobody types one: refuse it before it's a 500. */
function hasNul(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some(hasNul);
  if (value && typeof value === "object") return Object.values(value).some(hasNul);
  return false;
}

export class RefuseNulPipe implements PipeTransform {
  transform(value: unknown, { type }: ArgumentMetadata) {
    if (type !== "custom" && hasNul(value)) {
      throw new BadRequestException("The text contains a character that can't be saved");
    }
    return value;
  }
}
