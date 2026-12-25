import {
  bootstrapApplication,
  provideHealthServer,
  provideMetrics,
} from '@tessellation/core';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { provideDatabase } from '@tessellation/sqlite';

import { noteRoutes, notes } from './notes.ts';

await bootstrapApplication({
  providers: [
    provideHealthServer(),
    provideMetrics(),
    provideDatabase({ tables: [notes] }),
    provideRoutes(noteRoutes),
    provideHttp({ prefix: '/api' }),
  ],
});
