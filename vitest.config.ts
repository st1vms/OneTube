import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __BUILD_MODE__: JSON.stringify('cws'),
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/unit/**/*.test.ts'],
  },
});
