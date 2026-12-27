import { Global, Module } from "@nestjs/common";
import { NotificationsController } from "./notifications.controller";
import { InboxController } from "./inbox.controller";
import { NotificationsService } from "./notifications.service";
import { MailerService } from "./mailer.service";
import { EmailProcessor, emailQueueProvider } from "./email.queue";
import { DigestProcessor } from "./digest.processor";
import { DigestQueueInitializer, digestQueueProvider } from "./digest.queue";

// Global so any feature can call notify() without an import chain.
@Global()
@Module({
  controllers: [NotificationsController, InboxController],
  providers: [
    NotificationsService,
    MailerService,
    digestQueueProvider,
    DigestQueueInitializer,
    DigestProcessor,
    emailQueueProvider,
    EmailProcessor,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
