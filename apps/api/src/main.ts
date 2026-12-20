import "reflect-metadata";
import { url as inspectorUrl } from "node:inspector";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { apiPrefix } from "@onedose/shared";
import { AppModule } from "./app.module.js";
import { allowedWebOrigins, readApiConfig } from "./common/api-config.js";
import { Database } from "./common/database.js";
import { handleBodyError, SafeExceptionFilter, secureHttp } from "./common/http-security.js";

const config = readApiConfig();
if (config.production && inspectorUrl()) throw new Error("Disable the Node.js inspector for production.");
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  bodyParser: false,
  logger: config.production ? ["log", "warn", "error"] : undefined,
});
app.enableShutdownHooks();
app.setGlobalPrefix(apiPrefix.slice(1));
app.disable("x-powered-by");
if (config.production) app.set("trust proxy", "loopback");
app.use(secureHttp(config));
app.useBodyParser("json", { limit: "192kb", inflate: false });
app.use(handleBodyError);

app.useGlobalFilters(new SafeExceptionFilter(app.getHttpAdapter()));
if (config.production) {
  await app.get(Database).assertProductionAccess();
} else {
  app.enableCors({
    origin: allowedWebOrigins(), methods: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "X-OneDose-Request"],
    exposedHeaders: ["X-Request-ID"],
  });
  const configuration = new DocumentBuilder()
    .setTitle("OneDose API").setDescription("Development endpoints for OneDose.").setVersion("1").build();
  SwaggerModule.setup("api/docs", app, () => SwaggerModule.createDocument(app, configuration));
}

const server = app.getHttpServer();
server.requestTimeout = 15000;
server.headersTimeout = 10000;
await app.listen(config.port, "127.0.0.1");
