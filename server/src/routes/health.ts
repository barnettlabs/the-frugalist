import { sql as rawSql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';

import { db } from '../db/client.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {

	/**
	 * Liveness. Deliberately does not touch the database - a platform health check
	 * that fails on a slow query causes the platform to restart a process that was
	 * fine, turning a database blip into an outage.
	 */
	app.get('/up', (request, reply) => reply.send({ status: 'ok' }));

	/** Readiness. Checks the dependencies the process actually needs to serve. */
	app.get('/health', async (request, reply) => {
		const checks: Record<string, 'ok' | 'error'> = {};

		try {
			await db().execute(rawSql`select 1`);
			checks.database = 'ok';
		} catch (err) {
			request.log.error({ err }, 'health: database check failed');
			checks.database = 'error';
		}

		const healthy = Object.values(checks).every((v) => v === 'ok');

		return reply.code(healthy ? 200 : 503).send({ status: healthy ? 'ok' : 'degraded', checks });
	});
};
