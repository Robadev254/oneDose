import { Module } from "@nestjs/common";
import { HealthController } from "./common/health.controller.js";
import { DatabaseModule } from "./common/database.module.js";
import { CatalogueController } from "./common/catalogue.controller.js";
import { domainModules } from "./modules/index.js";

@Module({
  imports: [DatabaseModule, ...domainModules],
  controllers: [HealthController, CatalogueController],
})
export class AppModule {}
