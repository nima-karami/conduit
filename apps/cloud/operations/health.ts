import { routes } from '../identity/sessions';
import type { CloudContext, CloudModule } from '../module';
export function createHealthModule(ctx: CloudContext): CloudModule {
  return {
    migrations: [],
    register(app) {
      const route = routes(app, ctx);
      route('GET health', () => {
        ctx.db.prepare('SELECT name FROM migrations LIMIT 1').get();
        return { ok: true };
      });
    },
    async close() {},
  };
}
