import { Module } from '@nestjs/common';

import { AuthController } from './auth.controller.js';

/** The clients' auth endpoints. The guard and Better Auth mount are in common/auth. */
@Module({ controllers: [AuthController] })
export class AuthEndpointsModule {}
