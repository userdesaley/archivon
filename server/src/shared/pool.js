/** Runs `job` for every item, with at most `places` at the same time. */
export async function pool(items, places, job) {
  const rest = items[Symbol.iterator]();
  await Promise.all(Array.from({ length: places }, async () => { for (const item of rest) await job(item); }));
}
