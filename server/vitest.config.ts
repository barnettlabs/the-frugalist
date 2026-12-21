import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	// Vitest's default transform (esbuild) does not emit the decorator metadata
	// NestJS reads to work out what to inject, so a controller would construct
	// with undefined dependencies. SWC does emit it; its options are in .swcrc,
	// shared with the dev:nest script, and mirror the decorator settings in
	// tsconfig.json.
	plugins: [swc.vite()],
	test: {
		include: ['src/**/*.test.ts'],
		environment: 'node',
		setupFiles: ['./src/test/setup.ts'],
		pool: 'forks',
	},
});
