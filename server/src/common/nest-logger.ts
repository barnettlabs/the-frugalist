import type { LoggerService } from '@nestjs/common';

import { logger } from '../lib/logger.js';

/**
 * Sends Nest's own log lines (module initialised, route mapped, startup
 * failures) through the app's pino instance, so they share the JSON format and
 * redaction list of every other line instead of arriving as coloured text.
 */
export class NestPinoLogger implements LoggerService {
	log(message: unknown, context?: string): void {
		// Nest logs one line per module and per route at startup; useful when
		// debugging wiring, noise otherwise.
		logger().debug({ context }, String(message));
	}

	warn(message: unknown, context?: string): void {
		logger().warn({ context }, String(message));
	}

	error(message: unknown, stack?: string, context?: string): void {
		logger().error({ context, stack }, String(message));
	}

	debug(message: unknown, context?: string): void {
		logger().debug({ context }, String(message));
	}

	verbose(message: unknown, context?: string): void {
		logger().trace({ context }, String(message));
	}

	fatal(message: unknown, context?: string): void {
		logger().fatal({ context }, String(message));
	}
}
