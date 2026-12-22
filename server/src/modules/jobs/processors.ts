import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';

import { runPriceCheck, runSendAlerts } from '../../jobs/handlers.js';
import { QUEUE_NAMES, type PriceCheckJob } from '../../jobs/queues.js';
import { logger } from '../../lib/logger.js';
import { captureJobError } from '../../observability/sentry.js';

/**
 * The two queue workers, as NestJS processors.
 *
 * What a job does is in jobs/handlers.ts and has no NestJS in it; these only
 * attach it to a queue and report what happened.
 *
 * concurrency is 1 on both. Combined with the Redis lock in each handler, that
 * gives the same guarantee Laravel's withoutOverlapping() did: the lock covers
 * multiple worker instances and rolling deploys, the concurrency setting covers
 * the common single-instance case cheaply.
 */
abstract class ReportingProcessor extends WorkerHost {
	@OnWorkerEvent('completed')
	onCompleted(job: Job, result: unknown): void {
		logger().info({ queue: this.worker.name, jobId: job.id, result }, 'job completed');
	}

	@OnWorkerEvent('failed')
	onFailed(job: Job | undefined, err: Error): void {
		logger().error({ queue: this.worker.name, jobId: job?.id, attempts: job?.attemptsMade, err }, 'job failed');
		captureJobError(err, { queue: this.worker.name, jobId: job?.id, jobName: job?.name });
	}

	@OnWorkerEvent('error')
	onError(err: Error): void {
		logger().error({ queue: this.worker.name, err }, 'worker error');
		captureJobError(err, { queue: this.worker.name });
	}
}

@Processor(QUEUE_NAMES.priceChecks, { concurrency: 1 })
export class PriceCheckProcessor extends ReportingProcessor {
	process(job: Job<PriceCheckJob>) {
		return runPriceCheck(job.data);
	}
}

@Processor(QUEUE_NAMES.notifications, { concurrency: 1 })
export class SendAlertsProcessor extends ReportingProcessor {
	process() {
		return runSendAlerts();
	}
}
