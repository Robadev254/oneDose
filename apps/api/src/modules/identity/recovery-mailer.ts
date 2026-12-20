import { Injectable, Logger } from "@nestjs/common";
import nodemailer from "nodemailer";
import { webOrigin } from "../../common/api-config.js";
import { normalizeRecoveryEmail } from "./recovery-email.js";

function mailConfiguration() {
  const { SMTP_URL, MAIL_FROM, NODE_ENV } = process.env;
  if (!SMTP_URL && !MAIL_FROM) return null;
  const from = normalizeRecoveryEmail(MAIL_FROM ?? "");
  let url: URL;
  try {
    url = new URL(SMTP_URL ?? "");
  } catch {
    throw new Error("Set SMTP_URL to an SMTP server URL.");
  }
  if (!from || !["smtp:", "smtps:"].includes(url.protocol) || !url.hostname
      || (url.pathname && url.pathname !== "/") || url.search || url.hash
      || Boolean(url.username) !== Boolean(url.password)) {
    throw new Error("Configure a valid SMTP_URL and MAIL_FROM address for password recovery.");
  }
  const secure = url.protocol === "smtps:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = ["127.0.0.1", "::1", "localhost"].includes(host);
  return {
    from,
    transport: nodemailer.createTransport({
      host,
      port: Number(url.port || (secure ? 465 : local ? 1025 : 587)),
      secure,
      requireTLS: !secure && (NODE_ENV === "production" || !local),
      auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      disableFileAccess: true,
      disableUrlAccess: true,
    }),
  };
}

@Injectable()
export class RecoveryMailer {
  private readonly configuration = mailConfiguration();
  private readonly logger = new Logger(RecoveryMailer.name);
  private pending = 0;

  get configured() {
    return this.configuration !== null;
  }

  enqueue(work: () => Promise<void>): boolean {
    if (!this.configuration || this.pending >= 20) return false;
    this.pending += 1;
    setImmediate(() => {
      void work().catch(() => this.logger.error("Password recovery mail could not be processed."))
        .finally(() => { this.pending -= 1; });
    });
    return true;
  }

  async sendReset(to: string, token: string) {
    const link = new URL("/reset-password", webOrigin());
    link.hash = token;
    await this.send(to, "Reset your OneDose password", [
      "OneDose received a request to reset your staff account password.",
      "To set a new password, open this link within 30 minutes:",
      link.href,
      "If you did not request a reset, you can ignore this email.",
    ].join("\n\n"));
  }

  async sendConfirmation(to: string) {
    await this.send(to, "Your OneDose password was changed",
      "Your staff account password was reset and existing sessions were signed out. Contact your facility administrator if you did not make this change.");
  }

  private async send(address: string, subject: string, text: string) {
    if (!this.configuration) return;
    const { from, transport } = this.configuration;
    await transport.sendMail({
      from: { address: from, name: "OneDose" },
      to: { address, name: "" },
      subject,
      text,
    });
  }
}
