import { Inject, Injectable } from '@nestjs/common';

import { DATABASE, type Database } from '../../common/database.module.js';
import { chat } from '../../services/ai/client.js';
import { createAgentPipeline, type AgentPipeline, type LlmClient } from '../../services/ai/pipeline.js';

/** Injection token for the LLM client: `@Inject(LLM_CLIENT) llm: LlmClient`. */
export const LLM_CLIENT = Symbol('LLM_CLIENT');

/** The real client, as a provider. A test module can override LLM_CLIENT with a stub. */
export const llmClientProvider = { provide: LLM_CLIENT, useValue: { chat } satisfies LlmClient };

/**
 * The agent pipeline, for NestJS.
 *
 * Deliberately thin. All of the agent logic - prompt rendering, the cache, the
 * retry on invalid JSON, the invocation log - is in services/ai/pipeline.ts,
 * which is plain TypeScript taking a database handle and an LLM client and
 * imports nothing from NestJS. This class only hands it the injected pair, so
 * the same logic runs unchanged from a controller, a job, a script or a test.
 */
@Injectable()
export class AgentService {
	private readonly pipeline: AgentPipeline;

	constructor(@Inject(DATABASE) db: Database, @Inject(LLM_CLIENT) llm: LlmClient) {
		this.pipeline = createAgentPipeline({ db, llm });
	}

	resolveAgentBySlug(slug: string) {
		return this.pipeline.resolveAgentBySlug(slug);
	}

	resolveAgentByContextKey(contextKey: string) {
		return this.pipeline.resolveAgentByContextKey(contextKey);
	}

	runAgent(options: Parameters<AgentPipeline['runAgent']>[0]) {
		return this.pipeline.runAgent(options);
	}
}
