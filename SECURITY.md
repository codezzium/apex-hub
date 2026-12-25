# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting instead: the **Report a vulnerability** button on the repository's **Security** tab.

Include what you can of:

- the apex-hub version or commit,
- how the hub is set up (Docker or not, the reverse proxy in front of it),
- the steps that reproduce the problem,
- what an attacker gains.

We read every report and reply as soon as we can. Please give us a reasonable time to ship a fix before you publish anything.

## Supported versions

Only the latest release gets security fixes.

## What the hub holds

- Each space's SSH private key, so the hub can run commands as the machine users it was given. Treat a compromised hub as compromised access to those machines.
- The database with people, password hashes and the content of every session.
- Claude tokens are not stored in the hub. When an account is added they pass through its memory and are written only to the machines picked for that account. Tokens in what Claude prints are masked before they are stored, with one exception: a tool call that waits for your permission is stored as Claude wrote it, because the answer has to repeat it exactly.

Problems in Claude Code itself belong to Anthropic; problems in Docker, OpenSSH or Incus belong to those projects.
