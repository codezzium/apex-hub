import type { recoverAdmin } from "@apex-hub/server-app";

type Recovered = Awaited<ReturnType<typeof recoverAdmin>>;

const IN_DOCKER = `If the hub runs in Docker, run this in its folder:

  docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml exec hub bun apps/cli/src/main.ts admin recover`;

export function recoverText(result: Recovered): string {
  if (result.ok) {
    return `One-time link for ${result.username}, good for 3 days:

  /setup#${result.link}

Put it right behind your hub's address, with one slash between them, as in
https://hub.example.com/setup#..., and open it in a browser to choose a new
password. Until then nothing changes; after that every other browser is signed
out.`;
  }
  switch (result.reason) {
    case "refused":
      return result.message;
    case "unsupported":
      return `${result.message}. ${IN_DOCKER}`;
    case "no-hub":
      return `${result.message}.
Start the hub first, or set APEX_HUB_DATA to its data folder. If it is running, its log says why it cannot be reached.
${IN_DOCKER}`;
  }
}
