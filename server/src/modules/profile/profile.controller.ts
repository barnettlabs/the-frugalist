import { HttpError } from '@frugalist/contracts';
import { Body, Controller, Get, Put } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { confirmPassword } from '../../lib/password-confirmation.js';
import { assertUnique, profileFields, updateSchema } from '../../routes/profile.js';

/**
 * Profile read and update. (Deleting the account is AccountController.)
 *
 * Ports App\Http\Controllers\ProfileController and ProfileUpdateRequest. Two
 * details are contract, not preference:
 *
 *   - The response is a hand-picked subset of columns, not the user row. It
 *     deliberately excludes the password hash, is_admin and the verification
 *     timestamps, and the clients read exactly these six keys.
 *   - Changing the email clears email_verified_at, so the address has to be
 *     re-verified. Preserved, including the "only when actually changed" check -
 *     re-submitting the same address must not silently unverify the account.
 */
@Controller('profile')
export class ProfileController {
	@Get()
	async show(@CurrentUser() user: AuthUser) {
		const [row] = await db().select(profileFields).from(users).where(eq(users.id, user.id)).limit(1);

		if (!row) throw HttpError.notFound();

		return row;
	}

	@Put()
	async update(
		@CurrentUser() user: AuthUser,
		@Body(new ZodValidationPipe(updateSchema)) data: z.infer<typeof updateSchema>,
	) {
		// Zod cannot express `unique:users,email,{id}` - it needs the database. Both
		// checks return the same 422 envelope Laravel's Rule::unique produced.
		await assertUnique(users.email, data.email, user.id, 'email');

		if (data.username !== null && data.username !== undefined) {
			await assertUnique(users.username, data.username, user.id, 'username');
		}

		const [existing] = await db()
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);

		const emailChanged = existing?.email !== data.email;

		/*
		 * The email is the login identity and where password resets go, so changing
		 * it is an account takeover in one request for anyone holding a session -
		 * a stolen token, an unlocked phone. Re-confirming the password closes that.
		 */
		if (emailChanged) {
			await confirmPassword(user.id, data.current_password, 'current_password');
		}

		const { current_password: _confirmation, ...fields } = data;
		const patch: Record<string, unknown> = { updatedAt: new Date() };

		for (const [key, value] of Object.entries(fields)) {
			if (value === undefined) continue;
			patch[key.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase())] = value;
		}

		if (emailChanged) {
			// isDirty('email') in the original. A new address is unverified until
			// proven, and re-submitting the same one must not unverify the account.
			patch.emailVerifiedAt = null;
			patch.emailVerified = false;
		}

		await db().update(users).set(patch).where(eq(users.id, user.id));

		const [row] = await db().select(profileFields).from(users).where(eq(users.id, user.id)).limit(1);

		return row;
	}
}
