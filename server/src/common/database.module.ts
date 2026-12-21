import { Global, Module } from '@nestjs/common';

import { db, type Database } from '../db/client.js';

/** Injection token for the Drizzle instance: `@Inject(DATABASE) db: Database`. */
export const DATABASE = Symbol('DATABASE');

/**
 * The Drizzle instance as a provider.
 *
 * It is the same lazily-built singleton db() returns everywhere else, so the
 * framework-independent code (services, jobs, the seed) and Nest's controllers
 * share one pool. Injecting it, rather than calling db() in a controller, is
 * what lets a test swap it and lets plain-TypeScript code be handed a handle.
 */
@Global()
@Module({
	providers: [{ provide: DATABASE, useFactory: (): Database => db() }],
	exports: [DATABASE],
})
export class DatabaseModule {}

export type { Database };
