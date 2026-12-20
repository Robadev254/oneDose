import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Catch, HttpException, InternalServerErrorException, Logger } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import type { readApiConfig } from "./api-config.js";

type HttpRequest = IncomingMessage & { ip?: string; secure?: boolean };
type Configuration = ReturnType<typeof readApiConfig>;
const minute = 60000;
const apiPolicy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function reject(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ statusCode: status, message }));
}

export function secureHttp(config: Configuration) {
  const requests = new Map<string, number>();
  const logger = new Logger("HTTP");
  let window = 0;
  return (request: HttpRequest, response: ServerResponse, next: () => void) => {
    const reference = randomUUID();
    response.setHeader("X-Request-ID", reference);
    response.once("finish", () => {
      if (response.statusCode >= 500) logger.error(`HTTP ${response.statusCode} request ${reference}`);
    });
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=()");
    response.setHeader("Cache-Control", "no-store");
    const swaggerUi = !config.production && /^\/api\/docs(?:\/|[-?]|$)/.test(request.url ?? "");
    response.setHeader("Content-Security-Policy", swaggerUi ? "frame-ancestors 'none'; base-uri 'none'" : apiPolicy);

    if (config.production) {
      if (!request.secure || request.headers.host !== config.origin.host) {
        return reject(response, 403, "Use the configured HTTPS origin.");
      }
      response.setHeader("Strict-Transport-Security", "max-age=31536000");
    }

    const now = Date.now();
    const currentWindow = Math.floor(now / minute);
    if (currentWindow !== window) {
      requests.clear();
      window = currentWindow;
    }
    const client = request.ip ?? request.socket.remoteAddress ?? "unknown";
    const used = requests.get(client);
    if ((used ?? 0) >= config.requestsPerMinute || (used === undefined && requests.size >= 10000)) {
      response.setHeader("Retry-After", String(Math.ceil((minute - now % minute) / 1000)));
      return reject(response, 429, "Too many requests. Try again shortly.");
    }
    requests.set(client, (used ?? 0) + 1);

    const hasBody = Boolean(request.headers["transfer-encoding"])
      || (request.headers["content-length"] !== undefined && request.headers["content-length"] !== "0");
    const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    if (hasBody && contentType !== "application/json") {
      return reject(response, 415, "Send an application/json request.");
    }
    next();
  };
}

export function handleBodyError(error: unknown, _request: IncomingMessage, response: ServerResponse, next: (cause: unknown) => void) {
  if (typeof error !== "object" || error === null || !("status" in error)) return next(error);
  switch (error.status) {
    case 413: return reject(response, 413, "Request body is too large.");
    case 415: return reject(response, 415, "Unsupported request encoding.");
    case 400: return reject(response, 400, "Invalid request body.");
    default: return next(error);
  }
}

@Catch()
export class SafeExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException) return super.catch(exception, host);
    return super.catch(new InternalServerErrorException(), host);
  }
}
