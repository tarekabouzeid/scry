import { BadRequestException } from "@nestjs/common";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_LOOKUP_IDS = 200;

/** `?ids=a,b,…` → distinct ids; at least one, at most 200. `name` is the parameter's. */
export function parseIds(raw: string | undefined, name: string): string[] {
  const ids = [
    ...new Set(
      (raw ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) throw new BadRequestException(`${name} is required`);
  if (ids.length > MAX_LOOKUP_IDS) {
    throw new BadRequestException(`At most ${MAX_LOOKUP_IDS} ${name} at a time`);
  }
  if (!ids.every((id) => UUID.test(id))) throw new BadRequestException(`${name} must be ids`);
  return ids;
}
