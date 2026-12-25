import { createServer, type Server, type Socket } from "node:net";

/** A tiny SMTP server that keeps what the api sends (the stack points SMTP_* here). */
export class Mailbox {
  readonly mails: { to: string; raw: string }[] = [];
  private server?: Server;

  async open(port = 2525) {
    this.server = createServer((socket) => this.talk(socket));
    await new Promise<void>((resolve) => this.server!.listen(port, resolve));
  }

  close() {
    this.server?.close();
  }

  to(address: string) {
    return this.mails.filter((m) => m.to === address);
  }

  private talk(socket: Socket) {
    let buffer = "";
    let recipients: string[] = [];
    let inData = false;
    socket.on("error", () => undefined);
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        const end = buffer.indexOf(inData ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          // Undo quoted-printable, enough to read the text.
          const raw = text
            .replace(/=\r\n/g, "")
            .replace(/(?:=[0-9A-F]{2})+/g, (m) =>
              Buffer.from(m.replaceAll("=", ""), "hex").toString("utf8"),
            );
          for (const to of recipients) this.mails.push({ to, raw });
          recipients = [];
          socket.write("250 ok\r\n");
        } else if (/^RCPT TO:/i.test(text)) {
          recipients.push(text.match(/<(.*)>/)![1]!);
          socket.write("250 ok\r\n");
        } else if (/^DATA/i.test(text)) {
          inData = true;
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(text)) {
          socket.end("221 bye\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  }
}
