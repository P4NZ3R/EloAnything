/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // the database tests run every migration on an in-process Postgres: slow when many files run at once
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
