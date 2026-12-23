import { defineConfig } from 'cypress';

export default defineConfig({
  e2e: {
    baseUrl: 'http://127.0.0.1:4173',
    viewportWidth: 1440,
    viewportHeight: 900,
    supportFile: false,
    video: false,
    screenshotOnRunFailure: false,
  },
});
