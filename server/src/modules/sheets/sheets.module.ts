import { Module } from '@nestjs/common';

import { financeSheetOptions, leaseSheetOptions, mortgageSheetOptions } from '../../routes/sheets.js';
import { createSheetsController } from './sheets.controller.js';

@Module({
	controllers: [
		createSheetsController('vehicle-finance-sheets', financeSheetOptions),
		createSheetsController('vehicle-lease-sheets', leaseSheetOptions),
		createSheetsController('mortgage-sheets', mortgageSheetOptions),
	],
})
export class SheetsModule {}
