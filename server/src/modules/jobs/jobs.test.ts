import { getQueueToken } from '@nestjs/bullmq';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { closeRedis } from '../../jobs/connection.js';
import { QUEUE_NAMES } from '../../jobs/queues.js';

/**
 * The NestJS worker, booted for real against Redis.
 *
 * What a job does is tested where it lives (jobs/check-prices.test.ts and
 * friends). This covers the wiring this module adds: that each queue's
 * processor is attached and hands the job to the right handler, and that
 * starting the worker registers the schedule.
 */

const runPriceCheck = vi.fn(async (_data: unknown) => ({ checked: 0 }));
const runSendAlerts = vi.fn(async () => ({ sent: 0 }));

vi.mock('../../jobs/handlers.js', () => ({
	runPriceCheck: (data: unknown) => runPriceCheck(data),
	runSendAlerts: () => runSendAlerts(),
}));

const { WorkerModule } = await import('../../worker.module.js');

let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;
let priceChecks: Queue;
let notifications: Queue;

/** Resolves once `fn` has been called `times` more times than it has been so far. */
const calledAgain = (fn: { mock: { calls: unknown[] } }, times = 1) => {
	const target = fn.mock.calls.length + times;
	return vi.waitFor(() => expect(fn.mock.calls.length).toBeGreaterThanOrEqual(target), { timeout: 10_000 });
};

beforeAll(async () => {
	app = await NestFactory.createApplicationContext(WorkerModule, { logger: false });
	priceChecks = app.get<Queue>(getQueueToken(QUEUE_NAMES.priceChecks));
	notifications = app.get<Queue>(getQueueToken(QUEUE_NAMES.notifications));
});

afterAll(async () => {
	await app.close();
	await closeRedis();
});

describe('the worker', () => {
	it('registers the repeatable schedule on start', async () => {
		const prices = await priceChecks.getJobSchedulers();
		const alerts = await notifications.getJobSchedulers();

		expect(prices.map((s) => [s.key, s.pattern]).sort()).toEqual([
			['hourly-price-check', '0 * * * *'],
			['twice-daily-price-check', '0 9,21 * * *'],
		]);
		expect(alerts.map((s) => [s.key, s.pattern])).toEqual([['send-price-alerts', '*/15 * * * *']]);
	});

	it('does not stack duplicates when the schedule is registered again', async () => {
		const { ScheduleRegistrar } = await import('./schedule.registrar.js');

		await app.get(ScheduleRegistrar).onApplicationBootstrap();

		expect(await priceChecks.getJobSchedulers()).toHaveLength(2);
		expect(await notifications.getJobSchedulers()).toHaveLength(1);
	});

	it('hands a price-check job to the price-check handler with its data', async () => {
		const done = calledAgain(runPriceCheck);

		await priceChecks.add('check-prices', { limit: 7, force: true });
		await done;

		expect(runPriceCheck).toHaveBeenLastCalledWith({ limit: 7, force: true });
	});

	it('hands a notifications job to the send-alerts handler', async () => {
		const done = calledAgain(runSendAlerts);

		await notifications.add('send-alerts', {});
		await done;
	});

	it('applies the retry policy to jobs added through the injected queue', async () => {
		const job = await priceChecks.add('check-prices', { limit: 1 });

		expect(job.opts.attempts).toBe(3);
		expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 30_000 });
	});
});
