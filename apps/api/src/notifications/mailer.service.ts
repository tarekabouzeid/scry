import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Transporter } from "nodemailer";

/** Plain-text email through the SMTP server in the environment, if there is one. */
@Injectable()
export class MailerService {
  private transport?: Promise<Transporter>;

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
    return !!this.config.get<string>("SMTP_HOST");
  }

  private async connect(): Promise<Transporter> {
    const nodemailer = await import("nodemailer");
    const port = Number(this.config.get<string>("SMTP_PORT")) || 587;
    const user = this.config.get<string>("SMTP_USER");
    return nodemailer.createTransport({
      host: this.config.get<string>("SMTP_HOST"),
      port,
      // 465 speaks TLS from the start; the others upgrade with STARTTLS.
      secure: port === 465,
      auth: user ? { user, pass: this.config.get<string>("SMTP_PASS") } : undefined,
    });
  }

  async send(mail: { to: string; subject: string; text: string }): Promise<void> {
    if (!this.configured) throw new Error("SMTP_HOST isn't set");
    this.transport ??= this.connect();
    await (
      await this.transport
    ).sendMail({
      from: this.config.get<string>("SMTP_FROM") ?? "scry@localhost",
      ...mail,
      // One line, whatever people typed.
      subject: mail.subject.replace(/\s+/g, " ").trim(),
    });
  }
}
