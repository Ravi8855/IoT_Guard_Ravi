import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 30000,
    hookTimeout: 60000,
    coverage: {
      provider: 'v8',
      all: false,
      include: ['src/**/*.js'],
      exclude: ['src/server.js'],
      reporter: ['text', 'json-summary'],
    },
  },
});
