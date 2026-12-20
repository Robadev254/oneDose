const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

function requiredUrl(name: string, value: string | undefined, protocols: string[]): URL {
  let url: URL | undefined;
  try {
    if (value) url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL.`);
  }
  if (!url || !url.hostname || !protocols.includes(url.protocol)) {
    throw new Error(`${name} must use ${protocols.join(" or ")}.`);
  }
  return url;
}

function boundedInteger(name: string, value: string, min: number, max: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

export function webOrigin(env: NodeJS.ProcessEnv = process.env): URL {
  const production = env.NODE_ENV === "production";
  const url = requiredUrl("WEB_URL", env.WEB_URL ?? (production ? undefined : "http://localhost:5173"),
    production ? ["https:"] : ["http:", "https:"]);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("WEB_URL must contain just the web origin.");
  }
  return url;
}

export function allowedWebOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const url = webOrigin(env);
  const origins = [url.origin];
  if (env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname)) {
    url.hostname = url.hostname === "localhost" ? "127.0.0.1" : "localhost";
    origins.push(url.origin);
  }
  return origins;
}

export function readApiConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV !== undefined && !["development", "test", "production"].includes(env.NODE_ENV)) {
    throw new Error("NODE_ENV must be development, test or production.");
  }
  const production = env.NODE_ENV === "production";
  const origin = webOrigin(env);
  const registrationKey = env.REGISTRATION_DATA_KEY;
  if ((production || registrationKey) && !/^[a-f0-9]{64}$/i.test(registrationKey ?? "")) {
    throw new Error("REGISTRATION_DATA_KEY must contain exactly 64 hexadecimal characters.");
  }
  if (production && env.NODE_DEBUG) throw new Error("Unset NODE_DEBUG for production.");
  if (production && env.MIGRATION_DATABASE_URL) {
    throw new Error("Keep MIGRATION_DATABASE_URL out of the API runtime environment.");
  }
  if (production || env.DATABASE_URL) {
    const url = requiredUrl("DATABASE_URL", env.DATABASE_URL, ["postgres:", "postgresql:"]);
    if (!url.username || url.pathname.length < 2
      || (production && (!url.password || /^(?:replace_on_setup|change[-_]?me|password)$/i.test(url.password)))) {
      throw new Error("Configure DATABASE_URL with a dedicated database and credentials.");
    }
    if (production) {
      const allowedParameters = new Set(["sslmode", "sslrootcert"]);
      if ([...url.searchParams.keys()].some((key) => !allowedParameters.has(key))
        || url.searchParams.getAll("sslmode").length > 1 || url.searchParams.getAll("sslrootcert").length > 1
        || (url.searchParams.has("sslmode") && url.searchParams.get("sslmode") !== "verify-full")
        || (!loopback.has(url.hostname) && url.searchParams.get("sslmode") !== "verify-full")) {
        throw new Error("Use a verified TLS connection for production PostgreSQL outside loopback.");
      }
    }
  }
  return {
    production,
    origin,
    port: boundedInteger("API_PORT", env.API_PORT ?? "3000", 1, 65535),
    requestsPerMinute: boundedInteger("API_RATE_LIMIT_PER_MINUTE", env.API_RATE_LIMIT_PER_MINUTE ?? "600", 1, 100000),
  };
}
