import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ApiExceptionFilter } from './common/api-exception.filter.js';
import { AuthModule } from './common/auth/auth.module.js';
import { DatabaseModule } from './common/database.module.js';
import { AccountModule } from './modules/account/account.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { AdminAiModule } from './modules/admin-ai/admin-ai.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { AuthEndpointsModule } from './modules/auth/auth.module.js';
import { CalculatorsModule } from './modules/calculators/calculators.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DevicesModule } from './modules/devices/devices.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { PublicModule } from './modules/public/public.module.js';
import { SheetsModule } from './modules/sheets/sheets.module.js';
import { WatchModule } from './modules/watch/watch.module.js';

/**
 * The NestJS API, built up one module at a time beside the Hono app in http/
 * and routes/, which stays the served API until this one answers every route.
 */
@Module({
	imports: [DatabaseModule, AuthModule, HealthModule, CalculatorsModule, DevicesModule, SheetsModule,
		AuthEndpointsModule, AccountModule, ProfileModule,
		NotificationsModule, DashboardModule, PublicModule, WatchModule,
		AiModule, AdminModule, AdminAiModule],
	providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule {}
