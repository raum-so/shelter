// The API and worker share the server clock. A timestamp from the future
// or a stale measurement cannot establish that the worker is available.
export function isWorkerOnline(heartbeat: string | null | undefined, now = Date.now()) {
  const age = now - Date.parse(heartbeat ?? "");
  return age >= 0 && age < 15_000;
}
