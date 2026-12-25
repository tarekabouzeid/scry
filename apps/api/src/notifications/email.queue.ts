import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { Queue, Worker } from "bullmq";
import type Redis from "ioredis";
import { REDIS_CONNECTION } from "../jobs/queue.module";
import { NotificationsService } from "./notifications.service";
import { EMAIL_QUEUE, EMAIL_QUEUE_TOKEN, type EmailJob } from "./notifications.constants";

export const emailQueueProvider = {
  provide: EMAIL_QUEUE_TOKEN,
  useFactory: (connection: Redis) => new Queue<EmailJob>(EMAIL_QUEUE, { connection }),
  inject: [REDIS_CONNECTION],
};

/** Emails notifications to the people who asked for that, a few at a time. */
@Injectable()
export class EmailProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailProcessor.name);
  private worker?: Worker<EmailJob>;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly connection: Redis,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.worker = new Worker<EmailJob>(
      EMAIL_QUEUE,
      (job) => this.notifications.sendNotificationEmail(job.data.notificationId),
      { connection: this.connection, concurrency: 4 },
    );
    this.worker.on("failed", (job, err) =>
      this.logger.warn(`Notification email ${job?.id} failed: ${err.message}`),
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }
}
