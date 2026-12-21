import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from './app.module.js';
import { mountBetterAuth } from './common/auth/better-auth.js';
import { createFastifyInstance } from './common/fastify-instance.js';
import { NestPinoLogger } from './common/nest-logger.js';
import { env } from './config/env.js';

/**
 * Builds the Nest application without listening, so main.ts and the tests
 * start from exactly the same wiring.
 */
export async function createNestApp(): Promise<NestFastifyApplication> {
	const config = env();

	const instance = createFastifyInstance();
	mountBetterAuth(instance);

	const app = await NestFactory.create<NestFastifyApplication>(
		AppModule,
		// The cast is the adapter's generics, not a real mismatch: it is typed for
		// the instance it would have built itself.
		new FastifyAdapter(instance as never),
		{
			// The Fastify instance already has the one parser this API uses.
			bodyParser: false,
			logger: new NestPinoLogger(),
		},
	);

	app.enableCors({
		origin: config.CORS_ORIGINS,
		// Sanctum's SPA flow used cookies. Credentials stay on so the Vue app
		// keeps working whether it uses the cookie or the bearer token.
		credentials: true,
		allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
		methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
		maxAge: 86_400,
	});

	await app.init();
	await app.getHttpAdapter().getInstance().ready();

	return app;
}
