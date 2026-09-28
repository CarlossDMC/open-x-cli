import { homedir } from "node:os";
import { join } from "node:path";

export interface OpenXPathSet {
  directory: string;
  config: string;
  state: string;
  log: string;
  pid: string;
  browserProfile: string;
}

export function resolvePaths(environment: NodeJS.ProcessEnv = process.env): OpenXPathSet {
  const base = environment.XDG_CONFIG_HOME ?? join(environment.HOME ?? homedir(), ".config");
  const directory = join(base, "open-x");
  return {
    directory,
    config: join(directory, "config.json"),
    state: join(directory, "state.json"),
    log: join(directory, "daemon.log"),
    pid: join(directory, "daemon.pid"),
    browserProfile: join(directory, "browser-profile")
  };
}
