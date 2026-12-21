import { describe, expect, it } from 'vitest';

import { expectParity } from '../../test/parity.js';

/**
 * The admin and admin AI surfaces, Hono against Nest.
 *
 * The two controllers were converted from routes/admin.ts and
 * routes/admin-ai.ts handler by handler, and the copied tests reach only a few
 * of their 39 routes. These walk the rest on both apps and require the same
 * status and body from each.
 *
 * Lists are compared by shape rather than content: other test files add rows
 * to the same tables while this runs.
 */

const json = (body: unknown) => JSON.stringify(body);
const post = (body: unknown) => ({ method: 'POST', body: json(body) });
const put = (body: unknown) => ({ method: 'PUT', body: json(body) });
const patch = (body: unknown) => ({ method: 'PATCH', body: json(body) });
const del = { method: 'DELETE' };

/** A tag unique to one run of a scenario, scrubbed before the runs are compared. */
const tag = () => `px${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
const scrub = /px[a-z0-9]{8}/g;

/** The keys of the first row under `key`, and whether there is a list at all. */
const shapeOf = (key: string) => (body: unknown) => {
	const list = (body as Record<string, unknown>)[key];
	return Array.isArray(list) ? Object.keys((list[0] as object) ?? {}).sort() : `not a list: ${typeof list}`;
};

/** A paginator envelope without its rows or counts. */
const pageShape = (body: unknown) => {
	const page = body as Record<string, unknown>;
	const rows = page.data as object[] | undefined;
	return { keys: Object.keys(page).sort(), per_page: page.per_page, rowKeys: Object.keys(rows?.[0] ?? {}).sort() };
};

describe('admin, Hono against Nest', () => {
	it('answers every route the same way', async () => {
		const { steps } = await expectParity(
			async ({ asAdmin, asUser, asGuest, record }) => {
				const t = tag();

				// The gate, on real and unknown paths.
				for (const path of ['/admin/retailers', '/admin/users', '/admin/bug-reports', '/admin/announcements', '/admin/nope']) {
					await record(`guest ${path}`, asGuest(path));
					await record(`non-admin ${path}`, asUser(path));
				}
				await record('admin unknown path', asAdmin('/admin/nope'));

				// Retailers. Nothing is created: a retailer's slug is unique and must
				// name a registered service, so two runs cannot both create one.
				await record('retailers', asAdmin('/admin/retailers'), shapeOf('retailers'));
				await record('available slugs', asAdmin('/admin/retailers/available-slugs'), (b) => (b as { registered: string[] }).registered);
				await record('retailer missing', asAdmin('/admin/retailers/999999999'));
				await record('retailer bad id', asAdmin('/admin/retailers/abc'));
				await record('retailer create empty', asAdmin('/admin/retailers', post({})));
				await record('retailer create unregistered slug', asAdmin('/admin/retailers', post({ name: 'X', slug: 'not-a-retailer', api_base_url: 'https://example.test' })));
				await record('retailer create bad slug', asAdmin('/admin/retailers', post({ name: 'X', slug: 'no spaces', api_base_url: 'https://example.test' })));
				await record('retailer update missing', asAdmin('/admin/retailers/999999999', put({ name: 'X' })));
				await record('retailer delete missing', asAdmin('/admin/retailers/999999999', del));

				// Announcements.
				await record('announcements', asAdmin('/admin/announcements'), (b) => Array.isArray(b));
				const made = (await record('announcement create', asAdmin('/admin/announcements', post({ title: `Title ${t}`, message: 'Hello' })))) as Record<string, { id: number }>;
				const announcementId = Object.values(made)[0]?.id;
				await record('announcement show', asAdmin(`/admin/announcements/${announcementId}`));
				await record('announcement public show', asGuest(`/announcements/${announcementId}`));
				await record('announcement update', asAdmin(`/admin/announcements/${announcementId}`, put({ title: `New ${t}` })));
				await record('announcement too long', asAdmin('/admin/announcements', post({ title: 'x'.repeat(300) })));
				await record('announcement empty', asAdmin('/admin/announcements', post({})));
				await record('announcement delete', asAdmin(`/admin/announcements/${announcementId}`, del));
				await record('announcement show deleted', asAdmin(`/admin/announcements/${announcementId}`));
				await record('announcement update deleted', asAdmin(`/admin/announcements/${announcementId}`, put({ title: 'x' })));
				await record('announcement delete again', asAdmin(`/admin/announcements/${announcementId}`, del));

				// Users.
				await record('users', asAdmin('/admin/users'), (b) => pageShape((b as { users: unknown }).users));
				await record('users page 2', asAdmin('/admin/users?page=2'), (b) => (b as { users: { current_page: number } }).users.current_page);
				await record('users bad page', asAdmin('/admin/users?page=abc'), (b) => (b as { users: { current_page: number } }).users.current_page);
				await record('users search miss', asAdmin(`/admin/users?search=nobody-${t}`));
				await record('user missing', asAdmin('/admin/users/999999999'));
				await record('user update missing', asAdmin('/admin/users/999999999', patch({ first_name: 'X' })));
				await record('user update bad email', asAdmin('/admin/users/999999999', patch({ email: 'nope' })));

				// Bug reports: one filed by a user, then worked through as an admin.
				const filed = (await record('bug report file', asUser('/bug-reports', post({ subject: `Bug ${t}`, description: 'It broke', page_url: '/x' })))) as { bug_report: { id: number } };
				const bugId = filed.bug_report.id;
				await record('bug reports', asAdmin('/admin/bug-reports'), pageShape);
				await record('bug reports by status', asAdmin('/admin/bug-reports?status=new'), pageShape);
				await record('bug reports odd status', asAdmin(`/admin/bug-reports?status=${t}`));
				await record('bug report show', asAdmin(`/admin/bug-reports/${bugId}`));
				await record('bug report bad status', asAdmin(`/admin/bug-reports/${bugId}`, put({ status: 'vibes' })));
				await record('bug report no status', asAdmin(`/admin/bug-reports/${bugId}`, put({})));
				for (const status of ['new', 'in_progress', 'resolved', 'closed', 'open']) {
					await record(`bug report set ${status}`, asAdmin(`/admin/bug-reports/${bugId}`, put({ status })));
				}
				await record('bug report delete', asAdmin(`/admin/bug-reports/${bugId}`, del));
				await record('bug report show deleted', asAdmin(`/admin/bug-reports/${bugId}`));
				await record('bug report delete again', asAdmin(`/admin/bug-reports/${bugId}`, del));
			},
			{ scrub },
		);

		expect(steps).toBeGreaterThan(50);
	});
});

describe('admin AI, Hono against Nest', () => {
	it('answers every route the same way', async () => {
		const { steps } = await expectParity(
			async ({ asAdmin, asUser, asGuest, record }) => {
				const t = tag();

				await record('guest', asGuest('/admin/ai/providers'));
				await record('non-admin', asUser('/admin/ai/providers'));
				await record('guest unknown path', asGuest('/admin/ai/nope'));
				await record('non-admin unknown path', asUser('/admin/ai/nope'));

				// Providers. Port 1 refuses connections at once, so nothing here waits
				// on a network.
				await record('providers', asAdmin('/admin/ai/providers'), shapeOf('providers'));
				await record('provider create empty', asAdmin('/admin/ai/providers', post({})));
				await record('provider create no url', asAdmin('/admin/ai/providers', post({ name: `P ${t}` })));
				const provider = (await record('provider create', asAdmin('/admin/ai/providers', post({ name: `Provider ${t}`, base_url: 'http://127.0.0.1:1', api_key: 'secret', default_model: 'm', timeout_seconds: 5 })))) as { provider: { id: number; slug: string } };
				const providerId = provider.provider.id;
				await record('provider duplicate slug', asAdmin('/admin/ai/providers', post({ name: 'Other', slug: provider.provider.slug, base_url: 'http://127.0.0.1:1' })));
				await record('provider bad slug', asAdmin('/admin/ai/providers', post({ name: 'Other', slug: 'no spaces', base_url: 'http://127.0.0.1:1' })));
				await record('provider show', asAdmin(`/admin/ai/providers/${providerId}`));
				await record('provider update PUT', asAdmin(`/admin/ai/providers/${providerId}`, put({ name: `Renamed ${t}`, enabled: false })));
				await record('provider update PATCH', asAdmin(`/admin/ai/providers/${providerId}`, patch({ api_key: null, enabled: true })));
				await record('provider update bad timeout', asAdmin(`/admin/ai/providers/${providerId}`, patch({ timeout_seconds: 500 })));
				await record('provider update missing', asAdmin('/admin/ai/providers/999999999', patch({ name: 'x' })));
				await record('provider missing', asAdmin('/admin/ai/providers/999999999'));
				await record('provider test', asAdmin(`/admin/ai/providers/${providerId}/test`, { method: 'POST' }), (b) => (b as { ok: boolean }).ok);
				await record('provider test missing', asAdmin('/admin/ai/providers/999999999/test', { method: 'POST' }));
				await record('provider models', asAdmin(`/admin/ai/providers/${providerId}/models`), (b) => Object.keys(b as object).sort());

				// Agents, versions and rollback.
				await record('agents', asAdmin('/admin/ai/agents'), shapeOf('agents'));
				await record('agent create empty', asAdmin('/admin/ai/agents', post({})));
				const agent = (await record('agent create', asAdmin('/admin/ai/agents', post({ name: `Agent ${t}`, slug: `agent-${t}`, provider_id: providerId, system_prompt: 'You grade deals.', user_prompt_template: 'Grade {{deal}}', response_format: 'json_object', temperature: 0.2, max_tokens: 256, rate_limit_per_user_day: 1 })))) as { agent: { id: number } };
				const agentId = agent.agent.id;
				await record('agent duplicate slug', asAdmin('/admin/ai/agents', post({ name: 'Other', slug: `agent-${t}`, system_prompt: 'x', user_prompt_template: 'y' })));
				await record('agent bad temperature', asAdmin('/admin/ai/agents', post({ name: 'Other', temperature: 9 })));
				await record('agent show', asAdmin(`/admin/ai/agents/${agentId}`));
				await record('agent versions before', asAdmin(`/admin/ai/agents/${agentId}/versions`));
				await record('agent update PUT', asAdmin(`/admin/ai/agents/${agentId}`, put({ system_prompt: 'You grade deals strictly.' })));
				await record('agent update PATCH', asAdmin(`/admin/ai/agents/${agentId}`, patch({ description: 'Second edit', enabled: true })));
				await record('agent update missing', asAdmin('/admin/ai/agents/999999999', patch({ name: 'x' })));
				await record('agent versions after', asAdmin(`/admin/ai/agents/${agentId}/versions`));
				await record('agent rollback', asAdmin(`/admin/ai/agents/${agentId}/rollback/1`, { method: 'POST' }));
				await record('agent rollback unknown version', asAdmin(`/admin/ai/agents/${agentId}/rollback/99`, { method: 'POST' }));
				await record('agent rollback bad version', asAdmin(`/admin/ai/agents/${agentId}/rollback/abc`, { method: 'POST' }));
				await record('agent missing', asAdmin('/admin/ai/agents/999999999'));

				// Preview and the user-facing run: both reach the provider, which refuses.
				const outcome = (b: unknown) => {
					const r = b as Record<string, unknown>;
					return { ok: r.ok, error: r.error, cached: r.cached, keys: Object.keys(r).sort() };
				};
				await record('preview no body', asAdmin(`/admin/ai/agents/${agentId}/preview`, { method: 'POST' }));
				await record('preview no context', asAdmin(`/admin/ai/agents/${agentId}/preview`, post({})));
				await record('preview', asAdmin(`/admin/ai/agents/${agentId}/preview`, post({ context: { deal: 'x' } })), outcome);
				await record('preview missing agent', asAdmin('/admin/ai/agents/999999999/preview', post({ context: {} })));

				await record('run guest', asGuest(`/ai/agents/agent-${t}/run`, post({ context: {} })));
				await record('run invalid', asUser(`/ai/agents/agent-${t}/run`, post({ context: 'nope' })));
				await record('run empty body', asUser(`/ai/agents/agent-${t}/run`, { method: 'POST' }));
				await record('run too large', asUser(`/ai/agents/agent-${t}/run`, post({ context: { blob: 'x'.repeat(40 * 1024) } })));
				await record('run unknown agent', asUser(`/ai/agents/no-agent-${t}/run`, post({ context: {} })));
				await record('run upstream failure', asUser(`/ai/agents/agent-${t}/run`, post({ context: { deal: 'x' } })), (b) => (b as { error: string }).error);
				await record('run over daily limit', asUser(`/ai/agents/agent-${t}/run`, post({ context: { deal: 'x' } })));
				await record('agent disable', asAdmin(`/admin/ai/agents/${agentId}`, patch({ enabled: false, rate_limit_per_user_day: 0 })), (b) => (b as { agent: { enabled: boolean } }).agent.enabled);
				await record('run disabled agent', asUser(`/ai/agents/agent-${t}/run`, post({ context: { deal: 'x' } })), (b) => (b as { error: string }).error);

				// Routes.
				await record('routes', asAdmin('/admin/ai/routes'), shapeOf('routes'));
				await record('route create empty', asAdmin('/admin/ai/routes', post({})));
				const route = (await record('route create', asAdmin('/admin/ai/routes', post({ context_key: `ctx.${t}`, agent_id: agentId, priority: 5 })))) as { route: { id: number } };
				const routeId = route.route.id;
				await record('route update PUT', asAdmin(`/admin/ai/routes/${routeId}`, put({ enabled: false })));
				await record('route update PATCH', asAdmin(`/admin/ai/routes/${routeId}`, patch({ priority: 9 })));
				await record('route update missing', asAdmin('/admin/ai/routes/999999999', patch({ priority: 1 })));
				await record('route delete', asAdmin(`/admin/ai/routes/${routeId}`, del));
				await record('route delete again', asAdmin(`/admin/ai/routes/${routeId}`, del));

				// The invocation log, filtered to this run's agent.
				const log = (await record('invocations', asAdmin(`/admin/ai/invocations?agent_id=${agentId}`), (b) => ({ ...pageShape(b), total: (b as { total: number }).total, statuses: (b as { data: { status: string }[] }).data.map((r) => r.status) }))) as { data: { id: number }[] };
				await record('invocations errors only', asAdmin(`/admin/ai/invocations?agent_id=${agentId}&errors_only=1&per_page=1`), (b) => ({ per_page: (b as { per_page: number }).per_page, rows: (b as { data: unknown[] }).data.length }));
				await record('invocations odd per_page', asAdmin(`/admin/ai/invocations?agent_id=${agentId}&per_page=9999`), (b) => (b as { per_page: number }).per_page);
				await record('invocations since', asAdmin(`/admin/ai/invocations?agent_id=${agentId}&since=2999-01-01&status=success`));
				await record('invocation show', asAdmin(`/admin/ai/invocations/${log.data[0]?.id}`), (b) => Object.keys((b as { invocation: object }).invocation).sort());
				await record('invocation missing', asAdmin('/admin/ai/invocations/999999999'));

				// Clean up in dependency order, which is also the delete routes.
				await record('agent delete', asAdmin(`/admin/ai/agents/${agentId}`, del));
				await record('agent delete again', asAdmin(`/admin/ai/agents/${agentId}`, del));
				await record('provider delete', asAdmin(`/admin/ai/providers/${providerId}`, del));
				await record('provider delete again', asAdmin(`/admin/ai/providers/${providerId}`, del));
			},
			{ scrub },
		);

		expect(steps).toBeGreaterThan(60);
	});
});
