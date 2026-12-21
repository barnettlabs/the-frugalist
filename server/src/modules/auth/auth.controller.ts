import { Body, Controller, Get, HttpCode, Post, Put, Req, Res } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

import { CurrentUser, Public } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { webHeaders } from '../../common/auth/web.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { serializeRow } from '../../db/serialize.js';
import { HttpError } from '../../http/errors.js';
import { auth, verifiedCallbackUrl } from '../../lib/auth.js';
// Imported rather than copied while the Hono routes still exist - see the note
// in calculators.controller.ts.
import {
	forgotSchema,
	loginSchema,
	NATIVE_ORIGIN,
	passwordUpdateSchema,
	registerSchema,
	resetSchema,
} from '../../routes/auth.js';

/**
 * The auth endpoints both clients call, backed by Better Auth.
 *
 * POST /login, /register, /logout, /forgot-password, /reset-password and
 * /email/verification-notification, GET /user and PUT /password. Better Auth
 * does the work under /auth/*; these routes give it the API's own shape:
 *
 *   - errors in the 422 envelope, on the field the forms display them under,
 *     where Better Auth answers `{ code, message }`
 *   - `{ user, token }` back from sign-in and sign-up, with the user as the
 *     same snake_case record every other endpoint returns
 *   - first and last name and a password confirmation on sign-up
 *   - one reply to a reset request whether or not the address exists
 *   - email links that land on the web app rather than the API host
 *
 * They began as a bridge for the Laravel-era clients and stayed because that
 * shape is worth keeping; calling Better Auth directly would push all of the
 * above into both clients.
 *
 * Mounted at the root, so access is stated per route: the sign-in and recovery
 * routes are @Public(), the rest take the default and need a session.
 */
@Controller()
export class AuthController {
	@Public()
	@Post('login')
	@HttpCode(200)
	async login(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(loginSchema)) data: z.infer<typeof loginSchema>,
	) {
		const response = await forward(request, '/auth/sign-in/email', {
			email: data.email,
			password: data.password,
		});

		if (!response.ok) {
			// Laravel threw a ValidationException keyed on `email` for bad
			// credentials, and both clients surface it under that field.
			throw HttpError.field('email', 'The provided credentials are incorrect.');
		}

		const token = response.headers.get('set-auth-token');
		if (!token) throw HttpError.unauthenticated();

		// Carry the session cookie through as well, so the Vue app keeps working
		// whether it uses the cookie or the bearer token.
		copyCookies(response, reply);

		return { user: await userPayload(data.email), token };
	}

	@Public()
	@Post('register')
	async register(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(registerSchema)) data: z.infer<typeof registerSchema>,
	) {
		// Laravel's `confirmed` rule. Checked here rather than in the schema so the
		// error lands on `password`, which is where the forms display it.
		assertConfirmed(data);

		const [existing] = await db()
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, data.email.toLowerCase()))
			.limit(1);

		if (existing) throw HttpError.field('email', 'The email has already been taken.');

		const response = await forward(request, '/auth/sign-up/email', {
			email: data.email.toLowerCase(),
			password: data.password,
			name: `${data.first_name} ${data.last_name}`.trim(),
			firstName: data.first_name,
			lastName: data.last_name,
			// The verification email Better Auth sends on sign-up redirects here.
			callbackURL: verifiedCallbackUrl(),
		});

		if (!response.ok) {
			const detail = await response.text();
			request.log.warn({ status: response.status, detail }, 'sign-up rejected');
			throw HttpError.field('email', 'Registration failed. Please try again.');
		}

		const token = response.headers.get('set-auth-token');
		if (!token) throw HttpError.unauthenticated();

		copyCookies(response, reply);

		// 201, Nest's default for a POST.
		return { user: await userPayload(data.email.toLowerCase()), token };
	}

	// Public: signing out with no session, or an expired one, is not an error.
	@Public()
	@Post('logout')
	@HttpCode(200)
	async logout(@Req() request: FastifyRequest) {
		const headers = webHeaders(request);
		if (!headers.get('Origin')) headers.set('Origin', NATIVE_ORIGIN);

		await auth().handler(new Request('http://localhost/auth/sign-out', { method: 'POST', headers }));

		return { message: 'Logged out successfully.' };
	}

	@Get('user')
	async user(@CurrentUser() user: AuthUser) {
		return userPayload(user.email);
	}

	@Public()
	@Post('forgot-password')
	@HttpCode(200)
	async forgotPassword(
		@Req() request: FastifyRequest,
		@Body(new ZodValidationPipe(forgotSchema)) data: z.infer<typeof forgotSchema>,
	) {
		// The link itself is built in lib/auth.ts and points at the web app, so no
		// redirectTo is needed. The old one was this request's own origin - the API
		// host - which has no reset page.
		const response = await forward(request, '/auth/request-password-reset', {
			email: data.email.toLowerCase(),
		});

		if (!response.ok) {
			// Logged, never surfaced: the reply below must not vary.
			request.log.error(
				{ status: response.status, detail: await response.text() },
				'password reset request rejected',
			);
		}

		// Always the same response, whether or not the address exists - Laravel's
		// Password::sendResetLink did the same, and anything else is an account
		// enumeration oracle.
		return { message: 'Password reset link sent to your email.' };
	}

	@Public()
	@Post('reset-password')
	@HttpCode(200)
	async resetPassword(
		@Req() request: FastifyRequest,
		@Body(new ZodValidationPipe(resetSchema)) data: z.infer<typeof resetSchema>,
	) {
		assertConfirmed(data);

		const response = await forward(request, '/auth/reset-password', {
			token: data.token,
			newPassword: data.password,
		});

		if (!response.ok) {
			throw HttpError.field('email', 'This password reset token is invalid.');
		}

		return { message: 'Password has been reset successfully.' };
	}

	@Post('email/verification-notification')
	@HttpCode(200)
	async resendVerification(@Req() request: FastifyRequest, @CurrentUser() user: AuthUser) {
		const [row] = await db()
			.select({ verifiedAt: users.emailVerifiedAt })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);

		if (row?.verifiedAt) {
			return { message: 'Email already verified.' };
		}

		await forward(request, '/auth/send-verification-email', {
			email: user.email,
			// A relative path resolved against the API host, which has no such page.
			callbackURL: verifiedCallbackUrl(),
		});

		return { message: 'Verification link sent.' };
	}

	@Put('password')
	async updatePassword(
		@Req() request: FastifyRequest,
		@Body(new ZodValidationPipe(passwordUpdateSchema)) data: z.infer<typeof passwordUpdateSchema>,
	) {
		assertConfirmed(data);

		const response = await forward(request, '/auth/change-password', {
			currentPassword: data.current_password,
			newPassword: data.password,
			revokeOtherSessions: false,
		});

		if (!response.ok) {
			// Laravel's `current_password` rule reported on this field.
			throw HttpError.field('current_password', 'The provided password is incorrect.');
		}

		return { message: 'Password updated successfully.' };
	}
}

/** Calls Better Auth in-process, as the caller, with a JSON body of our making. */
function forward(request: FastifyRequest, path: string, body: unknown): Promise<Response> {
	const headers = webHeaders(request);
	headers.set('Content-Type', 'application/json');

	// Native clients send no Origin; Better Auth needs a trusted one.
	if (!headers.get('Origin')) headers.set('Origin', NATIVE_ORIGIN);

	return auth().handler(
		new Request(new URL(path, 'http://localhost').toString(), {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
		}),
	);
}

async function userPayload(email: string) {
	const [row] = await db().select().from(users).where(eq(users.email, email)).limit(1);
	if (!row) throw HttpError.unauthenticated();

	// The whole row is safe to return now: credentials live on auth_accounts,
	// and users.password / users.remember_token were dropped with Laravel.
	return serializeRow(row);
}

function assertConfirmed(data: { password: string; password_confirmation?: string | undefined }): void {
	if (data.password_confirmation !== undefined && data.password_confirmation !== data.password) {
		throw HttpError.field('password', 'The password field confirmation does not match.');
	}
}

function copyCookies(from: Response, reply: FastifyReply): void {
	// Read as a list, never joined and split: a cookie's Expires holds a comma.
	const cookies = from.headers.getSetCookie();
	if (cookies.length > 0) reply.header('set-cookie', cookies);
}
