import { Controller, Get, Inject, Req, Res } from '@nestjs/common';
import { sql as rawSql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { Public } from '../../common/auth/access.js';
import { DATABASE, type Database } from '../../common/database.module.js';

@Public()
@Controller()
export class HealthController {
	constructor(@Inject(DATABASE) private readonly db: Database) {}

	/**
	 * Liveness. Deliberately does not touch the database - a platform health check
	 * that fails on a slow query causes the platform to restart a process that was
	 * fine, turning a database blip into an outage.
	 */
	@Get('up')
	up() {
		return { status: 'ok' };
	}

	/** Readiness. Checks the dependencies the process actually needs to serve. */
	@Get('health')
	async health(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
		const checks: Record<string, 'ok' | 'error'> = {};

		try {
			await this.db.execute(rawSql`select 1`);
			checks.database = 'ok';
		} catch (err) {
			request.log.error({ err }, 'health: database check failed');
			checks.database = 'error';
		}

		const healthy = Object.values(checks).every((v) => v === 'ok');

		reply.code(healthy ? 200 : 503);
		return { status: healthy ? 'ok' : 'degraded', checks };
	}
}
