import { Body, Controller, Delete, Req } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { webHeaders } from '../../common/auth/web.js';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { auth } from '../../lib/auth.js';
import { confirmPassword } from '../../lib/password-confirmation.js';
import { trackEvent } from '../../observability/analytics.js';
import { deleteSchema } from '../../routes/account.js';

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
 * client. That is also why this is a controller of its own at the root: the two
 * paths sit under different owners (ProfileController, AuthController).
 *
 * Deletion is a hard delete, and it cascades. Every table holding the user's own
 * content - sheets, tracked products, price history and alerts through them,
 * devices, notifications, sessions, credentials - is ON DELETE CASCADE, so the
 * row going away takes the data with it. ai_invocations and bug_reports are ON
 * DELETE SET NULL instead, which keeps aggregate cost and defect history intact
 * while detaching it from a person. That is the behaviour a deletion request
 * should have, so it is left as it is.
 */
@Controller()
export class AccountController {
	@Delete('profile')
	deleteViaProfile(@Req() request: FastifyRequest, @CurrentUser() user: AuthUser, @Body() body: unknown) {
		return this.deleteAccount(request, user, body);
	}

	@Delete('user')
	deleteViaUser(@Req() request: FastifyRequest, @CurrentUser() user: AuthUser, @Body() body: unknown) {
		return this.deleteAccount(request, user, body);
	}

	private async deleteAccount(request: FastifyRequest, user: AuthUser, body: unknown) {
		// Parsed leniently rather than through the validation pipe: an empty or
		// odd body is allowed, and simply means no password was supplied.
		const parsed = deleteSchema.safeParse(body ?? {});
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

		return { message: 'Account deleted successfully.' };
	}
}
