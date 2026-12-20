import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { facilityDefaults, modules, roles } from "@onedose/shared";
import { integrationCatalogue } from "../integrations/catalogue.js";

@ApiTags("Platform")
@Controller("catalogue")
export class CatalogueController {
  @Get()
  @ApiOperation({ summary: "List the development modules and integration boundaries" })
  catalogue() {
    return { facilityDefaults, roles, modules, integrations: integrationCatalogue };
  }
}
