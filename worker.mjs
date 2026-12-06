import { production } from './database.mjs';
import { startWorker } from './workspace.mjs';
import { startCalendar } from './integrations.mjs';
import { startIndexWorker } from './index-jobs.mjs';
if (!production) throw new Error('The separate worker requires PostgreSQL.');
await startWorker();
startCalendar();
startIndexWorker();
