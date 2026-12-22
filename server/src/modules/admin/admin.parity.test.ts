import { describe, expect, it } from 'vitest';

import { expectParity } from '../../test/parity.js';

/**
 * The admin surface, Hono against Nest.
 *
 * The controller was converted from routes/admin.ts handler by handler, and the
 * copied tests reach only a few of its 18 routes. This walks the rest on both
 * apps and requires the same status and body from each.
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
