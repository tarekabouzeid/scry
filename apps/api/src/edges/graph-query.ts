import { BadRequestException } from "@nestjs/common";
import { parseIds } from "../common/ids";
import { MAX_HOPS, NEIGHBOURHOOD_MAX } from "@scry/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?initiativeIds=a,b,…` → ids; required, since nothing should need every edge. */
export const parseInitiativeIds = (raw: string | undefined) => parseIds(raw, "initiativeIds");

export interface NeighbourhoodQuery {
  initiativeId?: string;
  teamId?: string;
  hops: number;
  limit: number;
}

/** Exactly one of initiativeId or teamId; hops 1–2 (default 1); limit ≤ 300. */
export function parseNeighbourhoodQuery(q: {
  initiativeId?: string;
  teamId?: string;
  hops?: string;
  limit?: string;
}): NeighbourhoodQuery {
  const initiativeId = q.initiativeId?.trim() || undefined;
  const teamId = q.teamId?.trim() || undefined;
  if (!initiativeId === !teamId) {
    throw new BadRequestException("Give either initiativeId or teamId");
  }
  if (![initiativeId, teamId].every((id) => id === undefined || UUID.test(id))) {
    throw new BadRequestException("initiativeId and teamId must be ids");
  }
  const int = (raw: string | undefined, fallback: number, max: number, name: string) => {
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > max) {
      throw new BadRequestException(`${name} must be a whole number from 1 to ${max}`);
    }
    return n;
  };
  return {
    initiativeId,
    teamId,
    hops: int(q.hops, 1, MAX_HOPS, "hops"),
    limit: int(q.limit, NEIGHBOURHOOD_MAX, NEIGHBOURHOOD_MAX, "limit"),
  };
}
