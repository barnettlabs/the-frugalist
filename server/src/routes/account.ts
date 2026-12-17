import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { currentUser, requireAuth } from '../http/auth-middleware.js';
import { webHeaders } from '../http/web.js';
import { auth } from '../lib/auth.js';
import { confirmPassword } from '../lib/password-confirmation.js';
import { trackEvent } from '../observability/analytics.js';

/**
 * Account deletion.
 *
 * Not optional: the App Store requires an in-app way to delete an account for
 * any app that lets you create one, so this has to exist before the mobile
 * client can ship against the new service.
 *
 * Mounted on two paths because the clients disagree - the Vue app sends
 * `DELETE /profile` with a password in the body, the Expo app sends
 * `DELETE /user`. Both are honoured rather than picking one and breaking a
 * client.
 *
 * Deletion is a hard delete, and it cascades. Every table holding the user's own
 * content - sheets, tracked products, price history and alerts through them,
 * devices, notifications, sessions, credentials - is ON DELETE CASCADE, so the
 * row going away takes the data with it. ai_invocations and bug_reports are ON
 * DELETE SET NULL instead, which keeps aggregate cost and defect history intact
 * while detaching it from a person. That is the behaviour a deletion request
 * should have, so it is left as it is.
 */

const deleteSchema = z.object({
	password: z
		.union([z.string(), z.null()])
		.optional()
		.transform((v) => v ?? undefined),
});

async function deleteAccount(request: FastifyRequest, reply: FastifyReply) {
	const user = currentUser(request);

	// An empty body is allowed - see below.
	const parsed = deleteSchema.safeParse(request.body ?? {});
	const password = parsed.success ? parsed.data.password : undefined;

	// Only when the account has a password to confirm - see confirmPassword.
	await confirmPassword(user.id, password, 'password');

	// Revoke sessions before the row goes, so a token in flight cannot be used
	// against a half-deleted account.
	try {
		await auth().api.revokeSessions({ headers: webHeaders(request) });
	} catch {
		// The cascade removes auth_sessions anyway; this is belt and braces.
	}

	trackEvent('account_deleted', { userId: user.id });

	await db().delete(users).where(eq(users.id, user.id));

	return reply.send({ message: 'Account deleted successfully.' });
}

/*
 * requireAuth is applied per route, not to the plugin with protect().
 *
 * This plugin registers at the root rather than under a prefix of its own,
 * because the two client paths (/profile and /user) sit under different owners.
 * protect() also claims the not-found handler for its prefix, and at the root
 * that would answer 401 to *every* unmatched request instead of letting the 404
 * handler respond - which is both wrong and confusing to debug from a client.
 */
export const accountRoutes: FastifyPluginAsync = async (app) => {
	app.delete('/profile', { onRequest: requireAuth }, deleteAccount);
	app.delete('/user', { onRequest: requireAuth }, deleteAccount);
};
