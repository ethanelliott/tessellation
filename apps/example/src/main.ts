import { bootstrapApplication } from '@tessellation/core';

import { appProviders } from './app.ts';

await bootstrapApplication({ providers: appProviders() });
