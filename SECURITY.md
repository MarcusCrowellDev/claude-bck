# Security

## Report a problem

Please report security problems in private, through [GitHub's report form](https://github.com/MarcusCrowellDev/claude-bck/security/advisories/new), and not in a public issue. One person maintains this project, so there is no promised response time.

Only the latest release is supported.

## What this mod can do

Mods aren't sandboxed: BCK runs inside Claude Code with your permissions. It reads the session's usage figures and the end of its transcript file. While the warmer is on, it sends small requests to Claude through your own login. It writes no files, starts no programs and makes no other requests.

The full list is in the README, under [What it can reach](README.md#what-it-can-reach). To check it yourself, run `claude plugin validate` on a copy of this repository.
