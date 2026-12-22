import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { env } from '../../config/env.js';
import { defaultJobOptions, QUEUE_NAMES } from '../../jobs/queues.js';
import { PriceCheckProcessor, SendAlertsProcessor } from './processors.js';
import { ScheduleRegistrar } from './schedule.registrar.js';

/**
 * The background worker: two queues, their processors, and the schedule.
 *
 * Imported by WorkerModule only. The API process does not import it, so a long
 * price-check run cannot compete with request handling for the event loop -
 * the worker is the same container image with a different start command.
 */
@Module({
	imports: [
		BullModule.forRootAsync({
			useFactory: () => ({
				connection: {
					url: env().REDIS_URL,
					// Not optional: BullMQ's workers hold blocking connections, and
					// ioredis's default retry limit aborts a blocking command that is
					// doing exactly what it should. See jobs/connection.ts.
					maxRetriesPerRequest: null,
					enableReadyCheck: true,
				},
			}),
		}),
		BullModule.registerQueue(
			{ name: QUEUE_NAMES.priceChecks, defaultJobOptions },
			{ name: QUEUE_NAMES.notifications, defaultJobOptions },
		),
	],
	providers: [PriceCheckProcessor, SendAlertsProcessor, ScheduleRegistrar],
})
export class JobsModule {}
