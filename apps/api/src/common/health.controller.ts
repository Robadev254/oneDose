import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { HealthResponse } from "@onedose/shared";
import { Database } from "./database.js";

@ApiTags("Platform")
@Controller()
export class HealthController {
  constructor(private readonly database: Database) {}

  @Get("health")
  @ApiOperation({ summary: "Check whether the API process is running" })
  health(): HealthResponse {
    return { status: "ok", service: "onedose-api" };
  }

  @Get("ready")
  @ApiOperation({ summary: "Check whether the database has the baseline schema" })
  async ready(): Promise<{ status: "ready"; database: "ready" }> {
    if (!(await this.database.isReady())) {
      throw new ServiceUnavailableException({
        code: "DATABASE_NOT_READY",
        message: "The database is unreachable or requires migration.",
      });
    }
    return { status: "ready", database: "ready" };
  }
}
