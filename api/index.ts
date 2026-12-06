import { createRewindApp } from '../server.ts';
import { loadRuntimeConfig } from '../server/config.ts';
import { TenantManager } from '../server/tenantManager.ts';

const runtimeConfig = loadRuntimeConfig();
const tenants = new TenantManager(runtimeConfig);
const app = createRewindApp(tenants, runtimeConfig);

export default app;
