import { computeFinance, computeLease, computeMortgage } from '@frugalist/contracts';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';

import { Public } from '../../common/auth/access.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
// The schemas still live beside the Hono routes, which stay the served API
// until the Nest version reaches parity. Importing them, rather than copying
// them here, means the two cannot drift in the meantime; they move into this
// module when routes/ is deleted.
import {
	echoInputs,
	financeSchema,
	leaseSchema,
	mortgageSchema,
	resolveIncludeSchedule,
} from '../../routes/calculators.js';

/**
 * Public compute endpoints. The same maths backs the UI and the AI agents, so
 * these are the single source of truth for a payment number.
 *
 * The response envelope is `{ inputs, computed }`; why `inputs` echoes only the
 * keys that were sent is explained with the schemas.
 */
@Public()
@Controller('calculators')
export class CalculatorsController {
	// 200, not Nest's default 201 for POST: these compute and create nothing.
	@Post('finance/compute')
	@HttpCode(200)
	finance(@Body(new ZodValidationPipe(financeSchema)) data: z.infer<typeof financeSchema>) {
		const inputs = echoInputs(data);

		return { inputs, computed: computeFinance(inputs, resolveIncludeSchedule(data.with_schedule)) };
	}

	@Post('lease/compute')
	@HttpCode(200)
	lease(@Body(new ZodValidationPipe(leaseSchema)) data: z.infer<typeof leaseSchema>) {
		const inputs = echoInputs(data);

		return { inputs, computed: computeLease(inputs, resolveIncludeSchedule(data.with_schedule)) };
	}

	@Post('mortgage/compute')
	@HttpCode(200)
	mortgage(@Body(new ZodValidationPipe(mortgageSchema)) data: z.infer<typeof mortgageSchema>) {
		const inputs = echoInputs(data);

		return { inputs, computed: computeMortgage(inputs, resolveIncludeSchedule(data.with_schedule)) };
	}
}
