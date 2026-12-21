import { Body, Controller, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
// Imported rather than copied while the Hono routes still exist - see the note
// in calculators.controller.ts.
import { isOverDailyLimit, MAX_REQUEST_BYTES, runSchema } from '../../routes/ai.js';
import { AgentService } from './agent.service.js';

/**
 * User-facing agent invocation.
 *
 * Ports App\Http\Controllers\AiAgentController. The status codes are part of
 * the contract the clients branch on, and they are unusual enough to be worth
 * stating: a disabled agent is 503 (temporarily unavailable), any other
 * pipeline failure is 502 (the upstream provider failed), an oversized request
 * is 413, and exceeding the per-agent daily limit is 429.
 */
@Controller('ai')
export class AiController {
	constructor(private readonly agents: AgentService) {}

	@Post('agents/:slug/run')
	@HttpCode(200)
	async run(
		@CurrentUser() user: AuthUser,
		@Param('slug') slug: string,
		@Body() body: unknown,
		@Res({ passthrough: true }) reply: FastifyReply,
	) {
		// Parsed here rather than through ZodValidationPipe: this endpoint reports
		// a bare `error` rather than the 422 envelope - the original validated then
		// returned its own codes, and the deal-grade card in both clients switches
		// on `error`.
		const parsed = runSchema.safeParse(body);

		if (!parsed.success) {
			reply.code(422);
			return { error: 'invalid_request' };
		}

		if (Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') > MAX_REQUEST_BYTES) {
			reply.code(413);
			return { error: 'request_too_large' };
		}

		const agent = await this.agents.resolveAgentBySlug(slug);

		if (!agent) {
			reply.code(404);
			return { error: 'agent_not_found' };
		}

		if (await isOverDailyLimit(user.id, agent.id, agent.rateLimitPerUserDay ?? 0)) {
			reply.code(429);
			return { error: 'rate_limit_exceeded' };
		}

		const result = await this.agents.runAgent({
			agent,
			context: parsed.data.context,
			userId: user.id,
			contextKey: parsed.data.context_key ?? null,
			useCache: parsed.data.use_cache ?? true,
		});

		if (!result.ok) {
			// A disabled agent is a configuration state, not an upstream failure.
			reply.code(result.code === 'agent_disabled' ? 503 : 502);
			return { error: result.code, message: result.message };
		}

		return {
			agent: { slug: agent.slug, version: agent.version },
			response: result.data,
			cached: result.cached,
		};
	}
}
