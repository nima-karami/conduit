import { z } from 'zod';

const reportSchema = z.strictObject({ on: z.boolean().nullable() });
export function createDesktopStartup(emit: (on: boolean) => void) {
  let desktop: number | undefined;
  let value: boolean | null = null;
  let pending: ((confirmed: boolean) => void) | undefined;
  function close() {
    desktop = undefined;
    value = null;
    pending?.(false);
  }
  return {
    async get() {
      return value;
    },
    async set(on: boolean) {
      if (pending || value === null) throw Error('Desktop startup setting unavailable');
      if (on === value) return;
      return new Promise<void>((resolve, reject) => {
        const finish = (confirmed: boolean) => {
          clearTimeout(timer);
          pending = undefined;
          if (confirmed && value === on) resolve();
          else reject(Error('Desktop did not confirm the startup setting'));
        };
        const timer = setTimeout(() => finish(false), 5000);
        timer.unref();
        pending = finish;
        try {
          emit(on);
        } catch {
          finish(false);
        }
      });
    },
    report(connection: number, on: boolean | null) {
      if (connection !== desktop) close();
      desktop = connection;
      value = on;
      pending?.(true);
    },
    handle(connection: number, params: unknown) {
      const parsed = reportSchema.safeParse(params);
      if (!parsed.success) return false;
      this.report(connection, parsed.data.on);
      return true;
    },
    disconnected(connection: number) {
      if (connection === desktop) close();
    },
    close,
  };
}
