import { recoverAdmin, startHub } from "@apex-hub/server-app";
import { parseArgs, USAGE } from "./args";
import { recoverText } from "./recover";

const command = parseArgs(process.argv.slice(2));

switch (command.kind) {
  case "help":
    console.log(USAGE);
    break;
  case "error":
    console.error(`${command.message}\n\n${USAGE}`);
    process.exitCode = 2;
    break;
  case "recover": {
    const result = await recoverAdmin(process.env, command.username);
    if (result.ok) {
      console.log(recoverText(result));
    } else {
      console.error(recoverText(result));
      process.exitCode = 1;
    }
    break;
  }
  case "serve": {
    const hub = await startHub(process.env);
    let stopping = false;
    const stop = async (): Promise<void> => {
      if (stopping) {
        return;
      }
      stopping = true;
      await hub.stop();
      process.exit(0);
    };
    process.on("SIGINT", () => void stop());
    process.on("SIGTERM", () => void stop());
    break;
  }
}
