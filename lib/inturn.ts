// Jobs with one key run one after another: a client's message that came while the bot was thinking got its own answer alongside, blind to the first one (16.12.2026).
// shortcut: in memory, so one CRM container only (as lib/ratelimit.ts); a lock in Postgres if a second instance ever appears
const tails = new Map<string, Promise<void>>();

export function inTurn<T>(key: string, job: () => Promise<T>): Promise<T> {
  const next = (tails.get(key) ?? Promise.resolve()).then(job);
  const tail = next.then(
    () => {},
    () => {},
  );
  tails.set(key, tail);
  void tail.then(() => tails.get(key) === tail && tails.delete(key));
  return next;
}
