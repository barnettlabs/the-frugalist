import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module.js';
import { AdminAiController } from './admin-ai.controller.js';

@Module({ imports: [AiModule], controllers: [AdminAiController] })
export class AdminAiModule {}
