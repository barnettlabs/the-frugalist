import { Global, Module } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';

import { AuthGuard } from './auth.guard.js';
import { ProtectedPrefixes } from './protected-prefixes.js';

@Global()
@Module({
	imports: [DiscoveryModule],
	providers: [ProtectedPrefixes, { provide: APP_GUARD, useClass: AuthGuard }],
	exports: [ProtectedPrefixes],
})
export class AuthModule {}
