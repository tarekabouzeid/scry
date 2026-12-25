import { JOB_RETRY } from "../jobs/jobs.constants";

export const DIGEST_QUEUE = "digest";
export const DIGEST_JOB_NAME = "weekly-digest";
export const DEFAULT_DIGEST_CRON = "0 9 * * 1"; // Monday 09:00

export const EMAIL_QUEUE = "notification-email";
export const EMAIL_QUEUE_TOKEN = Symbol("EMAIL_QUEUE");
/** How many initiatives the digest names under each heading; the rest are counted. */
export const DIGEST_LIST_MAX = 20;

/** Only the id travels through Redis; what it says is read when it's sent. */
export interface EmailJob {
  notificationId: string;
}

export const EMAIL_JOB = { ...JOB_RETRY, removeOnComplete: true, removeOnFail: 100 } as const;
