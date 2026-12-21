import { withHeartbeat } from '../observability/heartbeat.js';
import { checkPrices } from './check-prices.js';
import { withoutOverlapping } from './lock.js';
import type { PriceCheckJob } from './queues.js';
import { sendPendingAlerts } from './send-alerts.js';

/**
 * What each queue's worker does with a job, independent of what runs the worker.
 *
 * Plain functions so the original BullMQ worker (worker.ts) and the NestJS
 * processors (modules/jobs) run exactly the same thing: the overlap lock and
 * the heartbeat are part of the job's behaviour, not of the framework hosting
 * it.
 */

type Skipped = { skipped: true; reason: string };

const SKIPPED: Skipped = { skipped: true, reason: 'previous run still in progress' };

export function runPriceCheck(data: PriceCheckJob) {
	return withHeartbeat('price-check', async () => {
		// A run that outlives its TTL is worse than a skipped tick, so the lock
		// is held for two hours - comfortably longer than any real run, short
		// enough that a hard crash does not wedge the schedule for a day.
		const result = await withoutOverlapping('price-check', 2 * 60 * 60, () =>
			checkPrices({ ...data, limit: data.limit ?? 50 }),
		);

		// A skipped run still pings success: the schedule is working, a previous
		// run is simply still going. Reporting it as a failure would page
		// someone for a long job doing its job.
		return result.ran ? result.value : SKIPPED;
	});
}

export function runSendAlerts() {
	return withHeartbeat('send-alerts', async () => {
		const result = await withoutOverlapping('send-alerts', 15 * 60, () => sendPendingAlerts());

		return result.ran ? result.value : SKIPPED;
	});
}
