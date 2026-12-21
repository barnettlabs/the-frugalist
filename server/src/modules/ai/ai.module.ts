import { Module } from '@nestjs/common';

import { AgentService, llmClientProvider } from './agent.service.js';
import { AiController } from './ai.controller.js';

@Module({
	controllers: [AiController],
	providers: [AgentService, llmClientProvider],
	// The admin preview runs agents too.
	exports: [AgentService],
})
export class AiModule {}
