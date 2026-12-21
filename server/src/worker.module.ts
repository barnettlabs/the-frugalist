import { Module } from '@nestjs/common';

import { JobsModule } from './modules/jobs/jobs.module.js';

/** Root module of the worker process. No HTTP: see worker-main.ts. */
@Module({ imports: [JobsModule] })
export class WorkerModule {}
