/** Background failures go to stderr, which is daemon.log locally and `docker compose logs` in a container. */
export function logFailure(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${new Date().toISOString()} ${context}: ${message}\n`);
}
