import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { assertNoEviction } from '../../jobs/connection.js';
import { QUEUE_NAMES, REPEATABLE_JOBS } from '../../jobs/queues.js';
import { logger } from '../../lib/logger.js';

/**
 * Registers the repeatable schedule when the worker starts.
 *
 * The schedule stays in BullMQ (job schedulers) rather than moving to
 * @nestjs/schedule, deliberately. An in-process cron fires in every running
 * instance and has no retries; a BullMQ scheduler emits one job per tick however
 * many workers are up, and the job gets the queue's retries, backoff and
 * history. Upserting by id is idempotent, so this is safe on every boot.
 *
 * Overlap prevention is not here - see withoutOverlapping() in jobs/lock.ts,
 * which the handlers wrap themselves in.
 */
@Injectable()
export class ScheduleRegistrar implements OnApplicationBootstrap {
	constructor(
		@InjectQueue(QUEUE_NAMES.priceChecks) private readonly priceChecks: Queue,
		@InjectQueue(QUEUE_NAMES.notifications) private readonly notifications: Queue,
	) {}

	async onApplicationBootstrap(): Promise<void> {
		// A queue that silently drops jobs is worse than a worker that refuses to
		// start - see assertNoEviction.
		await assertNoEviction(logger());

		const queues = {
			[QUEUE_NAMES.priceChecks]: this.priceChecks,
			[QUEUE_NAMES.notifications]: this.notifications,
		};

		for (const job of REPEATABLE_JOBS) {
			await queues[job.queue].upsertJobScheduler(job.id, { pattern: job.pattern }, { name: job.name, data: job.data });
		}
	}
}
