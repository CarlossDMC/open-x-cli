import { randomUUID } from "node:crypto";
import { EnvelopeSchema, PROTOCOL_VERSION, type ClientCommand, type Result } from "@open-x/shared";
import WebSocket from "ws";

export class DaemonUnavailableError extends Error {}

export interface DaemonClientOptions {
  port: number;
  token: string;
  /** Defaults to OPEN_X_DAEMON_HOST, then 127.0.0.1. */
  host?: string;
  timeoutMs?: number;
}

export type CommandInput = ClientCommand extends infer Variant
  ? Variant extends { id: string }
    ? Omit<Variant, "id">
    : never
  : never;

export class DaemonClient {
  constructor(private readonly options: DaemonClientOptions) {}

  async command(command: CommandInput): Promise<Result> {
    const id = randomUUID();
    const host = this.options.host ?? process.env.OPEN_X_DAEMON_HOST ?? "127.0.0.1";
    const socket = new WebSocket(`ws://${host}:${this.options.port}`);
    return new Promise<Result>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.close();
        reject(new DaemonUnavailableError("Daemon request timed out"));
      }, this.options.timeoutMs ?? 130_000);
      const fail = (error: Error): void => {
        clearTimeout(timeout);
        reject(new DaemonUnavailableError(`Cannot connect to daemon: ${error.message}`));
      };
      socket.once("error", fail);
      socket.once("open", () => {
        socket.off("error", fail);
        socket.on("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        socket.send(JSON.stringify({ kind: "hello", version: PROTOCOL_VERSION, role: "client", token: this.options.token }));
        socket.send(JSON.stringify({ kind: "client-command", version: PROTOCOL_VERSION, command: { ...command, id } }));
      });
      socket.on("message", (raw, binary) => {
        if (binary) return;
        let envelope: ReturnType<typeof EnvelopeSchema.parse>;
        try {
          envelope = EnvelopeSchema.parse(JSON.parse(raw.toString()));
        } catch {
          return;
        }
        if (envelope.kind !== "result" || envelope.result.id !== id) return;
        clearTimeout(timeout);
        socket.close();
        resolve(envelope.result);
      });
      socket.once("close", (code) => {
        if (code !== 1000 && code !== 1005) {
          clearTimeout(timeout);
          reject(new DaemonUnavailableError(`Daemon closed the connection (${code})`));
        }
      });
    });
  }
}
