import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '../../db/client.js';
import { aiAgents, aiInvocations, aiProviders } from '../../db/schema.js';
import type { ChatResult } from '../../services/ai/client.js';
import { createAgentPipeline, type LlmClient } from '../../services/ai/pipeline.js';
import { createLegacyUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';
import { AgentService } from './agent.service.js';

/**
 * The agent pipeline with its dependencies handed in.
 *
 * Three levels, each with a stub in place of a real model: the plain function
 * (no NestJS at all), the thin service around it, and the HTTP route through
 * the whole Nest app. The last is also the only test of a *successful* model
 * call through the run endpoint; the parity scenario only reaches a provider
 * that refuses the connection.
 */

function reply(content: string): ChatResult {
	return {
		success: true,
		content,
		rawBody: content,
		latencyMs: 12,
		promptTokens: 10,
		completionTokens: 5,
		error: null,
		requestPayload: { stub: true },
	};
}

/** Stands in for services/ai/client.ts when the whole app is under test. */
const appChat = vi.fn<LlmClient['chat']>();

vi.mock('../../services/ai/client.js', async () => ({
	...(await vi.importActual<typeof import('../../services/ai/client.js')>('../../services/ai/client.js')),
	chat: (...args: Parameters<LlmClient['chat']>) => appChat(...args),
}));

const suffix = Math.random().toString(36).slice(2, 10);
let agentId = 0;
let providerId = 0;

beforeAll(async () => {
	const now = new Date();

	const [provider] = await db()
		.insert(aiProviders)
		.values({
			slug: `stub-${suffix}`,
			name: 'Stub',
			baseUrl: 'http://stub.invalid/v1',
			defaultModel: 'stub-model',
			enabled: true,
			createdAt: now,
			updatedAt: now,
		} as typeof aiProviders.$inferInsert)
		.returning();
	providerId = Number(provider!.id);

	const [agent] = await db()
		.insert(aiAgents)
		.values({
			slug: `grader-${suffix}`,
			name: 'Grader',
			providerId,
			systemPrompt: 'You grade deals.',
			userPromptTemplate: 'Grade {{deal}}',
			responseFormat: 'json_object',
			enabled: true,
			createdAt: now,
			updatedAt: now,
		} as typeof aiAgents.$inferInsert)
		.returning();
	agentId = Number(agent!.id);
});

afterAll(async () => {
	await db().delete(aiAgents).where(eq(aiAgents.id, agentId));
	await db().delete(aiProviders).where(eq(aiProviders.id, providerId));
});

describe('the pipeline as a plain function', () => {
	it('runs against the database handle and LLM client it is given', async () => {
		const chat = vi.fn<LlmClient['chat']>(async () => reply('{"grade":"A"}'));
		const pipeline = createAgentPipeline({ db: db(), llm: { chat } });

		const agent = await pipeline.resolveAgentBySlug(`grader-${suffix}`);
		const result = await pipeline.runAgent({ agent: agent!, context: { deal: 'one' }, useCache: false });

		expect(result).toMatchObject({ ok: true, data: { grade: 'A' }, cached: false });
		expect(chat).toHaveBeenCalledTimes(1);

		// The client it was given is the one that was called, with this agent's
		// provider and the rendered prompt.
		const [provider, messages] = chat.mock.calls[0]!;
		expect(provider.baseUrl).toBe('http://stub.invalid/v1');
		expect(messages.at(-1)?.content).toContain('Grade one');
	});

	it('retries once when the model does not return JSON, on the same client', async () => {
		const chat = vi
			.fn<LlmClient['chat']>()
			.mockResolvedValueOnce(reply('Sure! Here you go.'))
			.mockResolvedValueOnce(reply('{"grade":"B"}'));

		const pipeline = createAgentPipeline({ db: db(), llm: { chat } });
		const agent = await pipeline.resolveAgentBySlug(`grader-${suffix}`);
		const result = await pipeline.runAgent({ agent: agent!, context: { deal: 'two' }, useCache: false });

		expect(result).toMatchObject({ ok: true, data: { grade: 'B' } });
		expect(chat).toHaveBeenCalledTimes(2);
	});
});

describe('AgentService', () => {
	it('is the same pipeline over the injected pair', async () => {
		const chat = vi.fn<LlmClient['chat']>(async () => reply('{"grade":"C"}'));
		const service = new AgentService(db(), { chat });

		const agent = await service.resolveAgentBySlug(`grader-${suffix}`);
		const result = await service.runAgent({ agent: agent!, context: { deal: 'three' }, useCache: false });

		expect(result).toMatchObject({ ok: true, data: { grade: 'C' } });
		expect(chat).toHaveBeenCalledTimes(1);
	});
});

describe('POST /ai/agents/:slug/run on the Nest app', () => {
	it('returns the model output and logs the invocation', async () => {
		const app = await createTestApp();

		try {
			const user = await createLegacyUser();
			const token = await signIn(app, user);
			appChat.mockResolvedValue(reply('{"grade":"A+"}'));

			const res = await app.request(`/ai/agents/grader-${suffix}/run`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
				body: JSON.stringify({ context: { deal: 'four' }, use_cache: false }),
			});

			expect(res.status, await res.clone().text()).toBe(200);
			expect(await res.json()).toEqual({
				agent: { slug: `grader-${suffix}`, version: 1 },
				response: { grade: 'A+' },
				cached: false,
			});

			const logged = await db().select().from(aiInvocations).where(eq(aiInvocations.userId, user.id));
			expect(logged).toHaveLength(1);
			expect(logged[0]).toMatchObject({ status: 'success', cached: false });
		} finally {
			await app.close();
		}
	});
});
