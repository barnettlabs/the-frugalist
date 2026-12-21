import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ApiExceptionFilter } from './common/api-exception.filter.js';
import { DatabaseModule } from './common/database.module.js';
import { CalculatorsModule } from './modules/calculators/calculators.module.js';
import { HealthModule } from './modules/health/health.module.js';

/**
 * The NestJS API, built up one module at a time beside the Hono app in http/
 * and routes/, which stays the served API until this one answers every route.
 */
@Module({
	imports: [DatabaseModule, HealthModule, CalculatorsModule],
	providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule {}
