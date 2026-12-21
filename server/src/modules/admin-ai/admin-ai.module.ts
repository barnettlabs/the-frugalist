import { Module } from '@nestjs/common';

import { AdminAiController } from './admin-ai.controller.js';

@Module({ controllers: [AdminAiController] })
export class AdminAiModule {}
