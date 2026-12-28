<h1 align="center">apex-hub</h1>

<p align="center">
  <b>Tell it what you want. Leave. Follow from anywhere.</b><br>
  Coding agents on your own server, in one browser tab. Everything stays under your control.
</p>

<p align="center">Claude Code today. Codex, Grok and Gemini are next.</p>

<p align="center">
  <a href="https://apexdock.net"><b>Website</b></a> ·
  <a href="https://apexdock.net/docs/">Docs</a> ·
  <a href="https://apexdock.net/changelog/">What's new</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#license">License</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset=".github/readme/still.webp">
  <img src=".github/readme/demo.webp" width="100%" alt="A person tells the agent what they want and leaves; it works on in auto mode, the person follows on a phone and comes back to finished work, a running site and the changed lines">
</picture>

<p align="center"><sub>The real app, with a scripted sample session.</sub></p>

## Why apex-hub

- **Say it once, then go.** In auto mode the agent looks for the cause, changes the code, runs the tests and goes on without asking at every step. Close the laptop: it runs on the machine, not in your browser.
- **Follow from anywhere.** The same session, live, on every device you sign in from. Read along, add a line or stop it. If you want to approve each step, switch to manual and answer from your phone.
- **Your server, your rules.** Your code, chats and keys live on machines you own. There is no server of ours in between, and no seats or hours to pay us for.
- **Everything it needs is there.** Your databases, Docker, GPU and private network are right where the agent works.
- **Many at once.** All sessions on all machines in one list: which one works, which one is done and which one needs you.
- **Open what it built.** The link to a site on the machine opens through the hub, although nothing on the machine is open to the outside. Share one page, or all of it, with someone who has no account.
- **Read every line that changed,** and take the agent's file changes back to any message.
- **Work as a team.** You decide who gets which machine and which user on it, or let people open containers of their own.

## Let your AI set it up

Paste this into Claude Code or another agent on the Linux host that should run the hub:

```text
Read https://apexdock.net/install.md and set up apex-hub on this machine with me.
```

Or do it yourself: you need Docker and [a few commands](#quick-start).

## Agents

| Agent       | In the hub  |
| ----------- | ----------- |
| Claude Code | works today |
| Codex (GPT) | planned     |
| Grok        | planned     |
| Gemini      | planned     |

> **Status:** early release. What the sections below describe works with Claude Code. The code is [fair source](#license): use it, change it and host it yourself for anything but a competing product.

## What it does

- Runs Claude Code sessions on your machines over SSH. No daemon is installed on the machines; Claude Code runs unmodified, signed in with your own Claude account.
- Sessions keep running when you close the browser or the hub restarts. Loops (`CronCreate`, `ScheduleWakeup`) keep going too.
- A chat screen built for speed: streaming replies, folded tool rows, permission requests that you allow once or together with the rule Claude offers to keep, Claude's questions and plans answered right in the chat, model, effort and permission mode, a `/` menu with Claude's own commands, the files of the project when you type `@`, Claude's guess for your next message (Tab takes it), how much of the account's limit is used, and what fills the context.
- What Claude did, and the way back: every file that differs from the last commit with its lines, the output of a command while it runs in the background, taking back Claude's file changes since any message, and a new session that starts from any message.
- The files Claude names, opened where you read about them: code and documents, pictures, films, sounds and PDFs, straight from the machine, on the phone too.
- Search (Ctrl+K) over everything you and Claude said in all your sessions; a hit opens the conversation right at that message.
- Conversations you had with Claude Code before the hub: `/resume` in a session, or **Bring in a past conversation** on the New session page, lists those on the machine. The one you pick comes in with its messages and goes on where it stopped.
- [Sites on the machine](#sites-on-the-machine): a web server that Claude started opens from its link in the chat, and you can share one page, some pages or the whole site with people who have no account.
- MCP servers: a sign when one did not connect or needs a sign-in, and a window to connect it again, sign in or switch it off.
- [Files and images in the chat](#files-in-the-chat): pick, paste or drop them; Claude gets the file, not a wall of base64.
- Claude accounts: add several, put them in order, and sessions move to the next account when one hits its usage limit.
- Personal spaces and teams. Each space has its own SSH key; you decide who gets which machine and which machine user.
- Keeps Claude Code up to date on every machine, once an hour (can be turned off).
- Admins can turn a Debian 13 machine into a [container pool](#containers), so people open their own containers. The hub installs Incus there once you approve it.
- English and Turkish, light and dark theme.

## What comes next

In the works for the next version:

- **Sessions in tabs and side by side,** so that several chats stay open at once.
- **Windows PCs as machines,** beside your Linux servers.

After that, without dates: Codex (GPT), Grok and Gemini with the same chat, permissions and phone view; a terminal and a code editor in the browser; moving a session to another machine; the load of each machine; a voice assistant; apps for Windows and for phones.

[What's new](https://apexdock.net/changelog/) lists every release and where these stand. Something missing? [Open an issue](https://github.com/codezzium/apex-hub/issues).

## Requirements

- **The hub:** a Linux host with git, Docker and its Compose plugin. [Docker's own packages](https://docs.docker.com/engine/install/) include Compose; with Debian's packages install `docker.io` and `docker-compose`. Your user must be allowed to run `docker` (for example through the `docker` group). Docker Desktop works for trying it out.
- **Machines:** Linux, reachable over SSH from the hub, with [Claude Code installed](https://code.claude.com/docs/en/setup) for the SSH user. The usual `setsid`, `mkfifo`, `tail` and `dd` must be on the path; every common distribution has them.
- **HTTPS for other devices:** the sign-in cookie is `Secure`, so the hub works over plain HTTP only on `127.0.0.1`. See [Reaching the hub from other devices](#reaching-the-hub-from-other-devices).

## Quick start

```sh
git clone https://github.com/codezzium/apex-hub.git
cd apex-hub
cp .env.example .env && chmod 600 .env
docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml up -d --wait
docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml logs hub
```

The log prints a one-time code (`first run: open this hub in a browser and enter the code …`). Open http://127.0.0.1:8080, enter the code and create the first person, who becomes an admin.

If the hub runs on a server, the page opens only on that server. Until you set up HTTPS (see [below](#reaching-the-hub-from-other-devices)), reach it through SSH: run `ssh -L 8080:127.0.0.1:8080 you@server` on your own computer, keep it open and use the same address there.

The first page then leads you through three steps:

1. **Add a machine.** Press **Add machine**, sign in to the machine as the user Claude should work as, and run the line the dialog shows there; it lets the hub in. Then write the machine as `user@address` (a jump server and port are optional) and confirm its host key. The computer the hub runs on can be a machine too: use its network address (`hostname -I` shows it), not `localhost`, which inside Docker is the hub's own container.
2. **Add a Claude account.** Or run `claude` once as that machine user, sign in there, and go on with step 3.
3. **Start a session.** Pick the machine and a folder, then write to Claude.

In a team, you also pick who may use each machine and as which machine user.

Without a Claude account in the hub, sessions use the machine's own Claude sign-in. To add accounts, open the Claude accounts page and choose **Sign in with the browser** (the hub runs `claude setup-token` on a machine you pick; you sign in on Anthropic's page and paste the code back) or paste a token made with `claude setup-token`. Tokens are stored only on the machines you pick, never in the hub.

Admins add people on the Admin page; each new person gets a one-time link to set a password.

## If you forget your password

Ask an admin. They make you a new link on your page under **Admin**.

If you are the only admin, ask the running hub itself, on the computer it runs on:

```sh
docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml exec hub bun apps/cli/src/main.ts admin recover
```

It prints a one-time link that is good for 3 days. Put it right behind your hub's address, as in `https://hub.example.com/setup#...`, open it and choose a new password. Until then nothing changes; after that every other browser is signed out. With several admins, add the name behind `recover`. Without Docker, run `bun apps/cli/src/main.ts admin recover` with the same `APEX_HUB_DATA` as the hub.

The command reaches the hub through the file `hub.sock` in the data folder, which only the hub's own user can open. It does not work when the hub itself runs on Windows; Docker Desktop is fine.

## Reaching the hub from other devices

The compose file publishes the hub on `127.0.0.1` only. To use it from a laptop or phone, put an HTTPS reverse proxy that forwards WebSockets in front of it. With [Tailscale](https://tailscale.com), this keeps the hub inside your tailnet:

```sh
tailscale serve --bg 8080
```

A public reverse proxy such as Caddy or a Cloudflare Tunnel works the same way: point it at `127.0.0.1:8080`.

Wrong passwords are counted per address and, more loosely, per name. A browser that has signed in with your name before has a count of its own, so strangers who guess your password do not hold it up, however many addresses they use. They can still hold up your name in a new browser for up to 15 minutes at a time. A browser is known for 180 days after its last sign-in, also when you sign out; a new password makes every other browser new again. Whoever is signed in stays signed in, and a new link from an admin or a restart of the hub clears the count. Behind a proxy every request comes from the proxy, so set `APEX_HUB_TRUST_PROXY=1` in `.env` and run the `up` command again: the hub then takes the address from the last entry of `X-Forwarded-For`, which Tailscale Serve, Caddy and Cloudflare Tunnel all send. Set it only when nothing but the proxy can reach the hub's port, as with the compose file above; anyone who reaches the port directly could make up an address.

If you use another proxy, let it pass request bodies of 50 MB, or uploads fail there. nginx, for example, stops at 1 MB until you set `client_max_body_size 50m`.

## Files in the chat

A file goes to the hub first, as soon as you pick it. When you send the message, the hub decides how each file reaches Claude:

- **Images** (PNG, JPEG, GIF and WebP up to 5 MB) go inside the message, so Claude sees them at once.
- **Everything else** is saved on the session's machine, in `.tmp/apex-hub/<session>/` inside the project folder, and Claude gets the path. Claude may read there without asking.
- PDFs up to 5 MB and text up to 256 KB can go inside the message instead. Choose the default in your settings, or for one session in the mode menu under the message box. A message holds at most 10 MB inside; what does not fit goes to the folder.

Limits: 50 MB per file, 10 files per message, 200 MB of unsent files per person. When they reach 200 MB, the hub makes room by deleting the ones you added more than an hour ago, oldest first. After 24 hours it deletes every unsent file.

Uploaded files wait in the message box until you send them, for up to 24 hours, also when you reload the page. An upload that is still running during a reload is lost, and the box says so. If the hub no longer has a file when you send, your message comes back with that file marked: upload it again from there or, after a reload, remove it and add it again.

Good to know:

- The folder hides itself from git with its own `.gitignore`; your project's `.gitignore` is not touched. **Docker does not read it: add `.tmp` to your project's `.dockerignore`**, or `COPY . .` puts the files into your image. If a web server serves the project folder itself, keep `.tmp` out of it too.
- The hub keeps its own copy in `attachments` in the data folder until you delete the session, so the chat can still show the file. Plan room for it, and for the backup.
- The hub stops taking files when its disk has less than 1 GB left, so that the rest of the hub keeps working. Uploads work again once there is room.
- Deleting a session deletes its files on the hub at once and its folder on the machine. Files that a copy of the session still shows stay until that copy is deleted too. If the machine is off, the hub tries again for 30 days. If your access to the machine was removed or the machine was deleted from the hub, the folder stays there. Archiving deletes nothing.
- Only you can open the files of your sessions. Images open in the browser; every other type is offered as a download.
- To read some pages of a long PDF, Claude needs `pdftoppm` on the machine (package `poppler-utils`). Containers made by the hub have it.

### Files on the machine

When Claude names a file, or reads or writes one, its path in the chat is underlined. Click it to view the file, download it or copy its path.

- A path is looked up from the session's folder. If it is not there, the hub looks up to two folders below and opens it when exactly one file fits.
- Text up to 512 KB and images up to 10 MB are shown in the page; the rest is offered as a download, at any size. HTML and SVG files are shown as text and never run.
- The hub reads as the session's machine user and keeps no copy. A download link works only for you, for an hour.

## Sites on the machine

When Claude starts a web server and names its address, for example `http://127.0.0.1:8090/shop` or the same with the machine's own address, the link in its message opens through the hub, although nothing on the machine is open to the outside. Press it for a menu, or hold Ctrl (Cmd on a Mac) to open it in a new tab. Links in your own messages stay as you wrote them.

Only you can open the site, signed in to the hub. **Share…** gives someone without an account a link, for 7 days, 30 days or without end:

- **Only this page:** the page and what it loads, also what is embedded in it. The hub lists what it saw the page load when you opened it, so open the page once before.
- **What fits a pattern:** the paths you write, with `*` for anything or as regular expressions ([RE2 syntax](https://github.com/google/re2/wiki/Syntax)). The dialog says whether all that the page asks for opens with them.
- **The whole site:** every page on that port, sign-in and admin pages too.

Good to know:

- Without signing in, people can look but not send: forms and live connections (WebSockets) work only for you.
- The bar above the chat counts the public links of the session. Close one there and it stops at once. Deleting the session or removing the machine closes its links too.
- Servers need plain HTTP and a port from 1024 up. Listening on `127.0.0.1` is enough.
- Every site gets an address of its own, `<machine>-<port>.<domain>`. On the computer that runs the hub that is `<machine>-<port>.localhost`, without any setting. A hub that you reach from elsewhere needs a domain for them, see [below](#an-address-for-the-sites).

### An address for the sites

Point a wildcard domain, for example `*.preview.example.com`, at the same place as the hub, with a certificate that covers it, and set it in `.env`:

```sh
APEX_HUB_PREVIEWS=https://*.preview.example.com
```

The reverse proxy has to pass the `Host` header on. Better take a domain that nothing else uses: what runs there is code from your machines, not from the hub. Without the setting, such links stay plain links on a hub with a public address. Tailscale Serve has no wildcard names, so it cannot carry them.

## Containers

An admin can turn a Debian 13 machine into a pool of containers that people open for themselves:

1. Add the machine to a space, then press **Prepare for containers** on the Admin page. The hub first only looks at the machine and lists every step. Once you approve, it installs [Incus](https://linuxcontainers.org/incus/) from [Zabbly's stable channel](https://github.com/zabbly/incus), makes a btrfs file of the size you choose, adds the user `apex-incus`, lets Incus start with the machine and tests everything with a throwaway container. This needs root once: SSH as root, passwordless `sudo` of your own machine user, or the shown commands run by you. A machine that already has its own Incus works too: the same button shows what to run there.
2. Press **Make it a container pool**. Choose who may use it, how many containers each person gets and how big their disks may be. Limits for cores and memory are optional.
3. People press **New container** on their Machines page. The first one on a machine takes a few minutes, because the hub also builds its image there; later ones take seconds.

A container comes with SSH, Docker, Claude Code and a user `dev` that may use `sudo`. It reaches the internet, but not other containers, the host or private networks. Containers share the host's kernel, so open the pool only to people you trust.

Whoever is root on the host can enter every container. So on such a machine, people who are not hub admins can only work as machine users that cannot become root; the hub looks at this when access is given, when a pool is made and on every check. If you prepared the machine over SSH as root, take the space's key out of root's `authorized_keys` afterwards.

The hub keeps Incus at its version until an admin presses **Update Incus**; running containers keep going during the update. **Undo the preparation** removes what the hub set up, once the pool is stopped and no container is left.

## Updating

```sh
docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml pull
docker compose -p apex-hub --env-file .env -f deploy/compose.example.yaml up -d
```

If you build the image yourself, build it again instead of `pull`. From a git clone, `deploy/update.sh` pulls the code, builds the image on that machine and starts the hub with the settings in `.env`; `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` there name the project and its compose files. Database changes run on their own when the hub starts. All data (the database, the spaces' SSH keys, settings and the [files sent in chats](#files-in-the-chat)) lives in the `apex-hub-data` volume; back that volume up. With [your own Postgres](#using-your-own-postgres) the chats and settings live there instead, and the volume keeps the SSH keys, the `hub-id` and the files.

## Configuration

Copy `.env.example` to `.env` and change what you need. `bun run dev` reads `.env` from the repository root; Docker reads it through `--env-file .env`.

| Variable                  | Default                             | What it does                                                                                                |
| ------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `APEX_HUB_HOST`           | `127.0.0.1`                         | The address the hub listens on. The Docker image uses `0.0.0.0` inside the container.                       |
| `APEX_HUB_PORT`           | `8080`                              | The port the hub listens on.                                                                                |
| `APEX_HUB_DATA`           | `./data`                            | The folder for the database, keys and files.                                                                |
| `APEX_HUB_WEB_DIST`       | none                                | The built web app to serve, for example `apps/web/dist`.                                                    |
| `APEX_HUB_CLAUDE_UPDATES` | `1`                                 | `1` keeps Claude current on every machine, `0` turns that off.                                              |
| `APEX_HUB_HOST_CHECKS`    | `1`                                 | `1` looks at your container hosts twice a day, `0` turns that off.                                          |
| `APEX_HUB_TRUST_PROXY`    | `0`                                 | `1` when only your own reverse proxy can reach the hub (see above).                                         |
| `APEX_HUB_PREVIEWS`       | none                                | Where [sites on the machines](#an-address-for-the-sites) open, for example `https://*.preview.example.com`. |
| `APEX_HUB_IMAGE`          | `ghcr.io/codezzium/apex-hub:latest` | Docker only: the image to run.                                                                              |
| `APEX_HUB_PUBLISH_PORT`   | `8080`                              | Docker only: the port on this computer that reaches the hub.                                                |

With `APEX_HUB_CLAUDE_UPDATES=1` the hub reads Claude's latest version once an hour and runs `claude update` on every machine where it found an older Claude. Running sessions keep their Claude; new ones start on the new version. With `0` nothing runs on its own, but admins can still press Check now on the Admin page. Any other value stops the hub with an error.

With `APEX_HUB_HOST_CHECKS=1` the hub signs in a few minutes after it starts and then twice a day to every machine that carries its containers, and to its own machine if you marked it on the Admin page. It reads the Incus version, a kernel that waits for a restart and whether automatic security updates are on, and shows on the Admin page what needs you. A host whose Incus comes from Zabbly asks `pkgs.zabbly.com` for the newest version. The hub also has Incus save its list of running containers (`incus admin sql global .sync`), because Incus reads that list when the machine starts: without it, containers stay off after a power cut. It changes nothing else there until an admin approves it.

To check for Claude updates more or less often, set the minutes in `config.json` in the data folder: `{"modules":{"updates":{"settings":{"claudeUpdateMinutes":30}}}}`.

A session nobody has touched for 24 hours gets its Claude closed on the machine, unless it works, waits for you, runs a loop or waits for a usage limit; your next message starts it again where it was. Set other hours the same way, 0 keeps it open: `{"modules":{"runs":{"settings":{"idleCloseHours":48}}}}`.

While the hub is off or cannot reach a machine, Claude goes on working there. The machine itself closes a quiet Claude after 30 minutes and every other one after 24 hours, also one that still works or runs a loop. The setting above does not change this. Nothing in the chat is lost; your next message starts Claude again.

What you write to a machine that is away waits for up to a day after your last message and goes out by itself when the machine is back. A machine that refuses the hub's key gets one try every ten minutes, so that a guard such as fail2ban does not lock the hub out; **Test connection** on the Machines page tries at once, up to four refused tries in ten minutes.

### Using your own Postgres

Without these settings the hub keeps its data in SQLite in the data folder and needs nothing else.

| Variable      | Default   | Meaning                                                                           |
| ------------- | --------- | --------------------------------------------------------------------------------- |
| `DB_HOST`     | none      | The Postgres server. Once it is set, the hub uses Postgres and never SQLite.      |
| `DB_PORT`     | `5432`    | Its port.                                                                         |
| `DB_NAME`     | none      | The database. The hub makes its tables in the schema `apex_hub` of this database. |
| `DB_USER`     | none      | The user. It needs the right to create a schema in that database.                 |
| `DB_PASSWORD` | none      | The password.                                                                     |
| `DB_SSLMODE`  | `disable` | `disable`, `prefer`, `require`, `verify-ca` or `verify-full`.                     |

- PgBouncer works, also in transaction mode.
- If Postgres runs in another Compose project, join its network: put `-f deploy/docker-compose.shared.yml` behind `-f deploy/compose.example.yaml` in every command. The file expects the network `shared-db-net`; change the name if yours is different.
- One database belongs to one hub. A second hub on the same database waits for the first one to end, and a hub with another data folder is refused.
- The hub reads its small tables when it starts and is the only one that writes them. Rows you change by hand show up after the next start, and only if the hub was stopped while you changed them.
- If Postgres goes away, nothing new is answered until it is back; Claude keeps working on the machines. If it is away when the hub starts, the hub stops with the reason in its log and Docker tries again.
- Data that is already in SQLite is not moved. Set Postgres up before you start using the hub.
- Back up both: the Postgres database and the `apex-hub-data` volume.

## Development

Needs [Bun](https://bun.com) 1.4.5 and, for the tests, an OpenSSH client.

```sh
bun install
bun run check      # type checks, lint and all tests
bun run test:postgres  # the server tests on Postgres and PgBouncer (needs Docker)
bun run build:web  # build the web app into apps/web/dist
bun run dev        # start the hub on 127.0.0.1:8080 with data in ./data
```

Try the chat screen without machines or sign-in: `bun run dev:hub` starts a throwaway hub on 127.0.0.1:8790 with one signed-in person, two fake machines and a fake Claude (type `help` in a session; `ask` and `plan` show the question and plan cards). On the Claude accounts page the browser sign-in is faked too: the code is `fake-code`. Add two accounts and type `limit` in a session to watch the switch. A message with files is answered with the list of parts Claude got; a file with `fail` in its name ends like a full disk on the machine. It serves `apps/web/dist` when it exists; for live reload run Vite next to it:

```sh
bun run dev:hub
APEX_HUB_DEV_TARGET=http://127.0.0.1:8790 bun run --filter @apex-hub/web-app dev
```

Its data lives in `tmp/dev-hub` and is wiped at every start. Never expose it: anyone who reaches the port is signed in as the `dev` person, who is an admin.

Build the Docker image yourself:

```sh
docker build -f deploy/Dockerfile -t apex-hub:local .
```

Then set `APEX_HUB_IMAGE=apex-hub:local` in `.env` and start the hub as in the [quick start](#quick-start).

See [CONTRIBUTING.md](CONTRIBUTING.md) for the speed and flicker gates.

## Security

The hub holds the SSH keys that reach your machines. Run it for people you trust, keep it behind HTTPS, and report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

apex-hub is fair source: licensed under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

You can use, modify and self-host apex-hub for any purpose except offering a competing commercial product or service. Each release becomes available under the Apache License, Version 2.0 two years after it is published.

If you ship apex-hub or a product built on it, we kindly ask that you keep the apex-hub name visible in the app. This is a request, not a license condition.
