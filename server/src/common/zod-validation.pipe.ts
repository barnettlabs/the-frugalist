import type { PipeTransform } from '@nestjs/common';
import type { ZodTypeAny, z } from 'zod';

/**
 * Request validation that fails the way Laravel failed.
 *
 * Nest's own ValidationPipe is built on class-validator and answers with its
 * error format, which no client here can read. The schemas are Zod, shared with
 * both clients through @frugalist/contracts, so this pipe parses with the schema
 * it is given and lets the ZodError reach ApiExceptionFilter, which turns it
 * into the 422 envelope.
 *
 *     @Post() create(@Body(new ZodValidationPipe(schema)) data: z.infer<typeof schema>)
 *
 * An unreadable body has already become `{}` by the time it gets here - see the
 * parser in fastify-instance.ts - so the schema reports the missing fields.
 */
export class ZodValidationPipe<T extends ZodTypeAny> implements PipeTransform<unknown, z.infer<T>> {
	constructor(private readonly schema: T) {}

	transform(value: unknown): z.infer<T> {
		return this.schema.parse(value) as z.infer<T>;
	}
}
