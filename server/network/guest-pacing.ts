import {
  GUEST_FRAME_BUDGET_BYTES,
  GUEST_FRAME_WINDOW_MS,
  LINK_FRAME_MAX_BYTES,
} from '../../src/contracts/link-protocol';

const GUEST_SEND_BUDGET = GUEST_FRAME_BUDGET_BYTES - LINK_FRAME_MAX_BYTES - 1024 * 1024;

export function createGuestPacer(now = () => performance.now()) {
  const senderWindow = GUEST_FRAME_WINDOW_MS + 10_000;
  const recent: { at: number; bytes: number }[] = [];
  let used = 0;
  const expire = (at: number) => {
    while (recent[0] && at - recent[0].at >= senderWindow) {
      const oldest = recent.shift();
      used -= oldest?.bytes ?? 0;
    }
  };
  return {
    record(bytes: number) {
      const at = now();
      expire(at);
      recent.push({ at, bytes });
      used += bytes;
    },
    delay(bytes: number): number {
      const at = now();
      expire(at);
      let remaining = used;
      for (const item of recent) {
        if (remaining + bytes <= GUEST_SEND_BUDGET) break;
        remaining -= item.bytes;
        if (remaining + bytes <= GUEST_SEND_BUDGET) return Math.ceil(item.at + senderWindow - at);
      }
      return 0;
    },
  };
}
