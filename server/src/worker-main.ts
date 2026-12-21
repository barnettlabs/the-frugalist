// Initialised before anything else - see the note in main.ts.
import { initSentry } from './observability/sentry.js';

initSentry();

import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';

import { NestPinoLogger } from './common/nest-logger.js';
import { env } from './config/env.js';
import { closeDb } from './db/client.js';
import { closeRedis } from './jobs/connection.js';
import { logger } from './lib/logger.js';
import { shutdownAnalytics } from './observability/analytics.js';
import { flushSentry } from './observability/sentry.js';
import { WorkerModule } from './worker.module.js';

/**
 * The NestJS background worker entry point. Replaces Horizon and the Laravel
 * scheduler, as worker.ts did; not yet the one the container starts.
 *
 * An application context rather than an application: the worker serves no
 * HTTP, so there is no adapter and no port.
 */

// Calling env() here (rather than lazily, later) makes a misconfigured worker
// fail at boot with a message naming the bad key, instead of throwing inside
// the first job it picks up.
env();

const log = logger();

log.info('worker starting');

const app = await NestFactory.createApplicationContext(WorkerModule, { logger: new NestPinoLogger() });

log.info('worker listening');

/**
 * Drain before exiting. Closing the context waits for the in-flight job to
 * finish rather than killing it mid-run, which matters here: a price check
 * interrupted between writing price_history and raising the alert would leave
 * the row looking checked with no notification sent.
 */
async function shutdown(signal: string) {
	log.info({ signal }, 'worker shutting down');

	setTimeout(() => {
		log.error('forced exit after shutdown timeout');
		process.exit(1);
	}, 30_000).unref();

	// Workers first, then their queues - @nestjs/bullmq orders that itself.
	await app.close();
	await Promise.all([flushSentry(), shutdownAnalytics()]);
	// The overlap lock's own Redis connection (jobs/lock.ts).
	await closeRedis();
	await closeDb();

	process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
