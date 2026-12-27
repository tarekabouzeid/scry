import { Controller, Get, Inject, Res } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { sql } from "drizzle-orm";
import type { Response } from "express";
import type { Db } from "@scry/db";
import { DB } from "../db/db.module";

const READY_TIMEOUT_MS = 2000;

@SkipThrottle()
@ApiTags("health")
@Controller("health")
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Liveness: the process is up. A restart wouldn't bring the database back, so it isn't checked. */
  @Get()
  @ApiOkResponse({ description: "API is up." })
  check() {
    return { status: "ok", service: "scry-api" };
  }

  /**
   * Readiness: it can serve requests. Only Postgres counts; without Redis
   * requests still work (rate limits fail open, jobs wait).
   */
  @Get("ready")
  @ApiOkResponse({ description: "API can serve requests." })
  @ApiServiceUnavailableResponse({ description: "The database can't be reached." })
  async ready(@Res({ passthrough: true }) res: Response) {
    let timer: NodeJS.Timeout | undefined;
    const up = await Promise.race([
      this.db.execute(sql`select 1`).then(
        () => true,
        () => false,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!up) res.status(503);
    return { status: up ? "ok" : "unavailable", database: up ? "ok" : "unreachable" };
  }
}
