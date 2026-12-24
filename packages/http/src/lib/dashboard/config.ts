import { defineConfig, settings } from '@tessellation/core';

const dashboardShape = {
  /** Serve the dashboard. It shows queries, logs and configuration, so turn it on in development only. */
  enabled: settings.boolean().default(false),
  /** Where it is served, outside the server's prefix. */
  path: settings
    .string(/^(?:\/[\w.-]+)+$/, 'a path such as /dashboard')
    .default('/dashboard'),
  /** Answer only requests from this machine, sent to it as `localhost`. */
  localOnly: settings.boolean().default(true),
  /** How many requests, job runs and other traces to keep, in memory. */
  history: settings.integer(1, 10_000).default(200),
};

/** Settings under the `dashboard` config section. */
export type DashboardSettings = settings.Settings<typeof dashboardShape>;

/** The `dashboard` config section, registered by `provideDashboard()`. */
export const DashboardConfig = defineConfig('dashboard', dashboardShape, {
  registeredBy: 'provideDashboard()',
});
