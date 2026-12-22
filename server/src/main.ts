/*
 * Sentry is initialised before anything else is imported.
 *
 * Its instrumentation patches modules as they load, so anything imported before
 * this call is not traced. That makes import order load-bearing here rather than
 * stylistic.
 */
import { initSentry } from './observability/sentry.js';

initSentry();

import { env } from './config/env.js';
import { createNestApp } from './create-app.js';
import { closeDb } from './db/client.js';
import { logger } from './lib/logger.js';
import { shutdownAnalytics } from './observability/analytics.js';
import { flushSentry } from './observability/sentry.js';

/**
 * The NestJS API entry point. Not yet the one the container starts: server.ts
 * (Hono) stays the served API until this reaches parity.
 */
const config = env();
const log = logger();
const app = await createNestApp();

// 0.0.0.0, not Fastify's default of localhost, which is unreachable from
// outside a container.
await app.listen(config.PORT, '0.0.0.0');

/**
 * Drain in-flight requests before exiting. The platform sends SIGTERM and waits
 * before SIGKILL; closing the pool after the server stops accepting means a
 * deploy does not sever a request mid-transaction.
 */
async function shutdown(signal: string) {
	log.info({ signal }, 'shutting down');

	setTimeout(() => {
		log.error('forced exit after shutdown timeout');
		process.exit(1);
	}, 10_000).unref();

	await app.close();
	// Telemetry is flushed before the process exits, otherwise the reports
	// from the crash you most want to see are the ones that get lost.
	await Promise.all([flushSentry(), shutdownAnalytics()]);
	await closeDb();
	process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
