# Contributing

Thank you for helping. For anything bigger than a small fix, open an issue first so we can agree on the approach before you write the code.

## Setup

You need [Bun](https://bun.com) 1.4.5 and an OpenSSH client (`ssh`, `ssh-keygen`).

```sh
bun install
bun run check
```

`bun run check` runs the type checks, Biome and every test. It must pass before a pull request is merged; CI runs it too.

## Gates

The chat must never stutter or flicker. Two local gates drive a headless Chrome against a hub with a fake Claude:

- `bun run gate:flicker` must report `no flicker found` after any change to the web app.
- `bun run gate` measures the speed scenarios against the budgets in `tools/perf-gate/src/budgets.json`. Run it after changes to the chat, the sidebar, the realtime socket or anything on the streaming path.

Both look for Chrome at the Windows default path; elsewhere set `APEX_GATE_CHROME` to your Chrome or Chromium binary.

## Code style

- No code comments or docstrings. Names, types and tests carry the meaning.
- Don't silence the type checker with `any`, casts or ignore comments; fix the cause.
- English for code, commit messages and docs. Every user-facing string goes through the string catalogs in English and Turkish.
- A commit message is one sentence saying what changes for the person using the hub.
- No real people's names, private host names or secrets in tracked files, tests included.

## License of contributions

By opening a pull request you agree that your contribution is licensed under the project's license, the [FSL-1.1-ALv2](LICENSE), including its change to the Apache License, Version 2.0 two years after each release.
