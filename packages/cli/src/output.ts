import { EXIT_CODES, type Result } from "@open-x/shared";

export function printResult(result: Result, json: boolean): number {
  if (json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else if (result.ok) {
    const data = result.data;
    if ("status" in data) {
      process.stdout.write(`Daemon: connected\nBrowser: ${data.status.browserRunning ? "running" : "stopped"}\nMode: ${data.status.headless ? "headless" : "headed"}\nX login: ${data.status.loggedIn === null ? "unknown" : data.status.loggedIn ? "logged in" : "logged out"}\n`);
    } else if ("tweets" in data) {
      for (const tweet of data.tweets) process.stdout.write(`@${tweet.author.handle}: ${tweet.text}\n${tweet.url}\n`);
    } else if ("notifications" in data) {
      for (const notification of data.notifications) process.stdout.write(`${notification.type} from @${notification.actor.handle}\n`);
    } else if ("tweet" in data) {
      process.stdout.write(`${data.tweet.url}\n`);
    } else if ("validated" in data) {
      process.stdout.write("Composer input validated; nothing was published.\n");
    } else {
      process.stdout.write("Delivered\n");
    }
    return 0;
  } else {
    process.stderr.write(`${result.error.code}: ${result.error.message}\n`);
  }
  return result.ok ? 0 : EXIT_CODES[result.error.code];
}
