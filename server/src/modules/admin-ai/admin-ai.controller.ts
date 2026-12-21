import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';

import { AdminOnly, CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { queryParam } from '../../common/query.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { aiAgentRoutes, aiAgentVersions, aiAgents, aiInvocations, aiProviders, users } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { HttpError } from '../../http/errors.js';
import { parseId } from '../../http/ownership.js';
import { pageFromQuery, paginate } from '../../http/paginate.js';
// Schemas, column lists and query helpers still live beside the Hono routes and
// are imported rather than copied - see the note in calculators.controller.ts.
import {
	agentSchema,
	assertAgentSlugFree,
	assertProviderSlugFree,
	clearOtherDefaults,
	ERROR_STATUSES,
	loadAgent,
	loadProvider,
	presentProvider,
	providerSchema,
	routeSchema,
	slugify,
	snapshotAgent,
	toProviderConfig,
} from '../../routes/admin-ai.js';
import { listModels, ping } from '../../services/ai/client.js';
import { AgentService } from '../ai/agent.service.js';

/**
 * Admin AI surface: providers, agents, routes and the invocation log.
 *
 * Ports the four controllers under App\Http\Controllers\Admin. Two behaviours
 * carry over deliberately:
 *
 *   - A provider is presented with `has_api_key` rather than the key itself.
 *     The admin UI needs to know whether one is configured, never what it is,
 *     and this is the only place the key could leak.
 *   - Saving an agent snapshots the previous version into ai_agent_versions and
 *     bumps `version`, which is what makes the rollback endpoint possible. The
 *     version also participates in the invocation cache key, so a prompt edit
 *     invalidates cached responses automatically rather than serving output from
 *     the old prompt.
 *
 * Admin-only, stated once with @AdminOnly() on the controller. The handler
 * bodies are the Hono handlers' bodies from routes/admin-ai.ts, statement for
 * statement.
 */
@AdminOnly()
@Controller('admin/ai')
export class AdminAiController {
	constructor(private readonly agents: AgentService) {}

	@Get('providers')
	async getProviders() {
		const rows = await db().select().from(aiProviders).orderBy(desc(aiProviders.isDefault), aiProviders.name);
		return { providers: rows.map(presentProvider) };
	}

	@Get('providers/:id')
	async getProvidersById(@Param() params: Record<string, string>) {
		const row = await loadProvider(parseId(params.id));
		return { provider: presentProvider(row) };
	}

	@Post('providers')
	@HttpCode(200)
	async postProviders(
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(providerSchema)) data: z.infer<typeof providerSchema>,
	) {
		for (const field of ['name', 'base_url'] as const) {
			if (!data[field]) throw HttpError.field(field, `The ${field.replace('_', ' ')} field is required.`);
		}

		const slug = data.slug ?? slugify(data.name!);
		await assertProviderSlugFree(slug, null);

		const now = new Date();

		const [created] = await db()
			.insert(aiProviders)
			.values({
				slug,
				name: data.name!,
				baseUrl: data.base_url!,
				apiKey: data.api_key ?? null,
				defaultModel: data.default_model ?? null,
				enabled: data.enabled ?? true,
				isDefault: data.is_default ?? false,
				sendsDataExternally: data.sends_data_externally ?? true,
				timeoutSeconds: data.timeout_seconds ?? 30,
				settings: data.settings ?? null,
				createdAt: now,
				updatedAt: now,
			} as typeof aiProviders.$inferInsert)
			.returning();

		if (created?.isDefault) await clearOtherDefaults(Number(created.id));

		reply.code(201);
		return { provider: presentProvider(created!) };
	}

	// PUT and PATCH both update, as Laravel's resource routes did; the web sends PATCH.
	// Both verbs: Laravel's apiResource routed PUT and PATCH to update, and the
	// clients use both. Two thin methods because a Nest handler carries one verb.
	@Put('providers/:id')
	async saveProvidersByIdWithPut(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(providerSchema)) data: z.infer<typeof providerSchema>,
	) {
		return this.saveProvidersById(params, data);
	}

	@Patch('providers/:id')
	async saveProvidersByIdWithPatch(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(providerSchema)) data: z.infer<typeof providerSchema>,
	) {
		return this.saveProvidersById(params, data);
	}

	private async saveProvidersById(params: Record<string, string>, data: z.infer<typeof providerSchema>) {
		const id = parseId(params.id);
		await loadProvider(id);


		if (data.slug !== undefined) await assertProviderSlugFree(data.slug, id);

		const patch: Record<string, unknown> = { updatedAt: new Date() };
		const map = {
			slug: 'slug',
			name: 'name',
			base_url: 'baseUrl',
			default_model: 'defaultModel',
			enabled: 'enabled',
			is_default: 'isDefault',
			sends_data_externally: 'sendsDataExternally',
			timeout_seconds: 'timeoutSeconds',
			settings: 'settings',
		} as const;

		for (const [key, column] of Object.entries(map)) {
			const value = (data as Record<string, unknown>)[key];
			if (value !== undefined) patch[column] = value;
		}

		/*
		 * An omitted api_key leaves the stored one alone; an explicit null clears it.
		 *
		 * This matters because the admin UI never receives the key - it cannot send
		 * it back on save, so treating "absent" as "clear" would wipe the credential
		 * every time someone edited the provider's name.
		 */
		if (data.api_key !== undefined) patch.apiKey = data.api_key;

		const [updated] = await db()
			.update(aiProviders)
			.set(patch)
			.where(eq(aiProviders.id, id))
			.returning();

		if (updated?.isDefault) await clearOtherDefaults(id);

		return { provider: presentProvider(updated!) };
	}

	@Delete('providers/:id')
	async deleteProvidersById(@Param() params: Record<string, string>) {
		const id = parseId(params.id);
		const deleted = await db().delete(aiProviders).where(eq(aiProviders.id, id)).returning({ id: aiProviders.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Provider deleted.' };
	}

	@Post('providers/:id/test')
	@HttpCode(200)
	async postProvidersByIdTest(@Param() params: Record<string, string>) {
		const row = await loadProvider(parseId(params.id));
		const result = await ping(toProviderConfig(row));

		return {
			ok: result.success,
			latency_ms: result.latencyMs,
			error: result.error,
			content: result.content,
		};
	}

	@Get('providers/:id/models')
	async getProvidersByIdModels(@Param() params: Record<string, string>) {
		const row = await loadProvider(parseId(params.id));
		return await listModels(toProviderConfig(row));
	}

	@Get('agents')
	async getAgents() {
		const rows = await db().select().from(aiAgents).orderBy(aiAgents.name);
		return { agents: serializeRows(rows) };
	}

	@Get('agents/:id')
	async getAgentsById(@Param() params: Record<string, string>) {
		const row = await loadAgent(parseId(params.id));
		return { agent: serializeRow(row) };
	}

	@Post('agents')
	@HttpCode(200)
	async postAgents(
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(agentSchema)) data: z.infer<typeof agentSchema>,
	) {
		for (const field of ['name', 'system_prompt', 'user_prompt_template'] as const) {
			if (!data[field]) {
				throw HttpError.field(field, `The ${field.replace(/_/g, ' ')} field is required.`);
			}
		}

		const slug = data.slug ?? slugify(data.name!);
		await assertAgentSlugFree(slug, null);

		const now = new Date();

		const [created] = await db()
			.insert(aiAgents)
			.values({
				slug,
				name: data.name!,
				description: data.description ?? null,
				providerId: data.provider_id ?? null,
				model: data.model ?? null,
				systemPrompt: data.system_prompt!,
				userPromptTemplate: data.user_prompt_template!,
				responseFormat: data.response_format ?? 'json_object',
				outputSchema: data.output_schema ?? null,
				temperature: String(data.temperature ?? 0.2),
				topP: String(data.top_p ?? 1),
				maxTokens: data.max_tokens ?? 1024,
				enabled: data.enabled ?? true,
				rateLimitPerUserDay: data.rate_limit_per_user_day ?? 0,
				settings: data.settings ?? null,
				version: 1,
				createdAt: now,
				updatedAt: now,
			} as typeof aiAgents.$inferInsert)
			.returning();

		reply.code(201);
		return { agent: serializeRow(created!) };
	}

	// Both verbs: Laravel's apiResource routed PUT and PATCH to update, and the
	// clients use both. Two thin methods because a Nest handler carries one verb.
	@Put('agents/:id')
	async saveAgentsByIdWithPut(
		@CurrentUser() user: AuthUser,
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(agentSchema)) data: z.infer<typeof agentSchema>,
	) {
		return this.saveAgentsById(user, params, data);
	}

	@Patch('agents/:id')
	async saveAgentsByIdWithPatch(
		@CurrentUser() user: AuthUser,
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(agentSchema)) data: z.infer<typeof agentSchema>,
	) {
		return this.saveAgentsById(user, params, data);
	}

	private async saveAgentsById(user: AuthUser, params: Record<string, string>, data: z.infer<typeof agentSchema>) {
		const id = parseId(params.id);
		const existing = await loadAgent(id);

		if (data.slug !== undefined) await assertAgentSlugFree(data.slug, id);

		// Snapshot before mutating, so rollback has something to restore.
		await snapshotAgent(existing, user.id);

		const patch: Record<string, unknown> = {
			updatedAt: new Date(),
			// Bumping the version also invalidates the invocation cache, since the
			// version is part of the cache key - a prompt edit must not keep serving
			// responses generated by the old prompt.
			version: (existing.version ?? 1) + 1,
		};

		const map = {
			slug: 'slug',
			name: 'name',
			description: 'description',
			provider_id: 'providerId',
			model: 'model',
			system_prompt: 'systemPrompt',
			user_prompt_template: 'userPromptTemplate',
			response_format: 'responseFormat',
			output_schema: 'outputSchema',
			max_tokens: 'maxTokens',
			enabled: 'enabled',
			rate_limit_per_user_day: 'rateLimitPerUserDay',
			settings: 'settings',
		} as const;

		for (const [key, column] of Object.entries(map)) {
			const value = (data as Record<string, unknown>)[key];
			if (value !== undefined) patch[column] = value;
		}

		// numeric(3,2) columns - written as strings so Postgres keeps the precision.
		if (data.temperature !== undefined) patch.temperature = String(data.temperature);
		if (data.top_p !== undefined) patch.topP = String(data.top_p);

		const [updated] = await db().update(aiAgents).set(patch).where(eq(aiAgents.id, id)).returning();

		return { agent: serializeRow(updated!) };
	}

	@Delete('agents/:id')
	async deleteAgentsById(@Param() params: Record<string, string>) {
		const id = parseId(params.id);
		const deleted = await db().delete(aiAgents).where(eq(aiAgents.id, id)).returning({ id: aiAgents.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Agent deleted.' };
	}

	@Get('agents/:id/versions')
	async getAgentsByIdVersions(@Param() params: Record<string, string>) {
		const id = parseId(params.id);
		await loadAgent(id);

		const rows = await db()
			.select()
			.from(aiAgentVersions)
			.where(eq(aiAgentVersions.agentId, id))
			.orderBy(desc(aiAgentVersions.version));

		return { versions: serializeRows(rows) };
	}

	@Post('agents/:id/rollback/:version')
	@HttpCode(200)
	async postAgentsByIdRollbackByVersion(@CurrentUser() user: AuthUser, @Param() params: Record<string, string>) {
		const id = parseId(params.id);
		const version = parseId(params.version);
		const existing = await loadAgent(id);

		const [snapshot] = await db()
			.select()
			.from(aiAgentVersions)
			.where(and(eq(aiAgentVersions.agentId, id), eq(aiAgentVersions.version, version)))
			.limit(1);

		if (!snapshot) throw HttpError.notFound();

		// The current state is snapshotted first, so a rollback is itself undoable.
		await snapshotAgent(existing, user.id);

		const restored = (snapshot.snapshot ?? {}) as Record<string, unknown>;

		const [updated] = await db()
			.update(aiAgents)
			.set({
				systemPrompt: (restored.system_prompt as string) ?? existing.systemPrompt,
				userPromptTemplate: (restored.user_prompt_template as string) ?? existing.userPromptTemplate,
				responseFormat: (restored.response_format as string) ?? existing.responseFormat,
				outputSchema: (restored.output_schema ?? existing.outputSchema) as never,
				model: (restored.model as string) ?? existing.model,
				temperature: String(restored.temperature ?? existing.temperature),
				topP: String(restored.top_p ?? existing.topP),
				maxTokens: (restored.max_tokens as number) ?? existing.maxTokens,
				version: (existing.version ?? 1) + 1,
				updatedAt: new Date(),
			})
			.where(eq(aiAgents.id, id))
			.returning();

		return { agent: serializeRow(updated!), rolled_back_to: version };
	}

	@Post('agents/:id/preview')
	@HttpCode(200)
	async postAgentsByIdPreview(
		@CurrentUser() user: AuthUser,
		@Param() params: Record<string, string>,
		@Body() rawBody: unknown,
	) {
		const agent = await loadAgent(parseId(params.id));

		// Read without the validation pipe: an empty or unreadable body is an empty
		// context, which the check below then reports.
		const body = (rawBody ?? {}) as { context?: Record<string, unknown>; use_cache?: boolean };

		if (!body.context || typeof body.context !== 'object') {
			throw HttpError.field('context', 'The context field is required.');
		}

		// Preview defaults to *not* caching, so an operator iterating on a prompt
		// sees fresh output rather than their first attempt.
		const result = await this.agents.runAgent({
			agent,
			context: body.context,
			userId: user.id,
			contextKey: 'admin.preview',
			useCache: body.use_cache ?? false,
		});

		return {
			ok: result.ok,
			response: result.ok ? result.data : null,
			cached: result.ok ? result.cached : false,
			error: result.ok ? null : result.code,
			message: result.ok ? null : result.message,
			messages: result.messages ?? null,
			request_payload: result.requestPayload ?? null,
			raw_response: result.rawBody ?? null,
		};
	}

	@Get('routes')
	async getRoutes() {
		const rows = await db()
			.select()
			.from(aiAgentRoutes)
			.orderBy(aiAgentRoutes.contextKey, desc(aiAgentRoutes.priority));

		return { routes: serializeRows(rows) };
	}

	@Post('routes')
	@HttpCode(200)
	async postRoutes(
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(routeSchema)) data: z.infer<typeof routeSchema>,
	) {
		const now = new Date();

		const [created] = await db()
			.insert(aiAgentRoutes)
			.values({
				contextKey: data.context_key,
				agentId: data.agent_id,
				priority: data.priority ?? 0,
				enabled: data.enabled ?? true,
				createdAt: now,
				updatedAt: now,
			} as typeof aiAgentRoutes.$inferInsert)
			.returning();

		reply.code(201);
		return { route: serializeRow(created!) };
	}

	// Both verbs: Laravel's apiResource routed PUT and PATCH to update, and the
	// clients use both. Two thin methods because a Nest handler carries one verb.
	@Put('routes/:id')
	async saveRoutesByIdWithPut(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(routeSchema.partial())) data: Partial<z.infer<typeof routeSchema>>,
	) {
		return this.saveRoutesById(params, data);
	}

	@Patch('routes/:id')
	async saveRoutesByIdWithPatch(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(routeSchema.partial())) data: Partial<z.infer<typeof routeSchema>>,
	) {
		return this.saveRoutesById(params, data);
	}

	private async saveRoutesById(params: Record<string, string>, data: Partial<z.infer<typeof routeSchema>>) {
		const id = parseId(params.id);

		const patch: Record<string, unknown> = { updatedAt: new Date() };
		if (data.context_key !== undefined) patch.contextKey = data.context_key;
		if (data.agent_id !== undefined) patch.agentId = data.agent_id;
		if (data.priority !== undefined) patch.priority = data.priority;
		if (data.enabled !== undefined) patch.enabled = data.enabled;

		const [updated] = await db()
			.update(aiAgentRoutes)
			.set(patch)
			.where(eq(aiAgentRoutes.id, id))
			.returning();

		if (!updated) throw HttpError.notFound();

		return { route: serializeRow(updated) };
	}

	@Delete('routes/:id')
	async deleteRoutesById(@Param() params: Record<string, string>) {
		const id = parseId(params.id);
		const deleted = await db().delete(aiAgentRoutes).where(eq(aiAgentRoutes.id, id)).returning({ id: aiAgentRoutes.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Route deleted.' };
	}

	@Get('invocations')
	async getInvocations(@Req() request: FastifyRequest) {
		const filters = [];

		const agentId = queryParam(request, 'agent_id');
		if (agentId) filters.push(eq(aiInvocations.agentId, Number(agentId)));

		const status = queryParam(request, 'status');
		if (status) filters.push(eq(aiInvocations.status, status));

		const since = queryParam(request, 'since');
		if (since) {
			const parsed = new Date(since);
			if (!Number.isNaN(parsed.getTime())) filters.push(gte(aiInvocations.createdAt, parsed));
		}

		if (queryParam(request, 'errors_only') === 'true' || queryParam(request, 'errors_only') === '1') {
			filters.push(inArray(aiInvocations.status, ERROR_STATUSES));
		}

		const perPage = Number(queryParam(request, 'per_page') ?? 50);

		const page = await paginate({
			table: aiInvocations,
			where: filters.length > 0 ? and(...filters) : undefined,
			orderBy: [desc(aiInvocations.id)],
			page: pageFromQuery(queryParam(request, 'page')),
			perPage: Number.isSafeInteger(perPage) && perPage > 0 && perPage <= 200 ? perPage : 50,
		});

		return { ...page, data: serializeRows(page.data) };
	}

	@Get('invocations/:id')
	async getInvocationsById(@Param() params: Record<string, string>) {
		const id = parseId(params.id);

		const [row] = await db()
			.select({
				invocation: aiInvocations,
				agent: { id: aiAgents.id, slug: aiAgents.slug, name: aiAgents.name },
				user: {
					id: users.id,
					email: users.email,
					first_name: users.firstName,
					last_name: users.lastName,
				},
			})
			.from(aiInvocations)
			.leftJoin(aiAgents, eq(aiInvocations.agentId, aiAgents.id))
			.leftJoin(users, eq(aiInvocations.userId, users.id))
			.where(eq(aiInvocations.id, id))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return {
			invocation: {
				...serializeRow(row.invocation),
				agent: row.agent ? serializeRow(row.agent) : null,
				user: row.user ? serializeRow(row.user) : null,
			},
		};
	}
}
