# BCK: Brother's Cache Keeper

**See what every Claude Code turn cost, and how long your prompt cache stays warm.** If you step away, BCK can keep the cache warm for you.

![The BCK line above the prompt: 59:28 left, a cost bar that is mostly cache writes, a turn cost of $1.85, and a breakdown of read, write, output and cache rebuild costs](docs/media/bck.png)

BCK is a mod for the Claude Code desktop app and terminal.

## Why the cache matters

Claude Code sends your whole conversation with every request. While the prompt cache is warm, most of that is read back at a small part of the normal price. When the cache runs out, usually after an hour without a message, the next message has to write all of it again.

For a conversation of 200,000 tokens, at list prices and with a cache that lasts an hour:

| Model | Read from a warm cache | Rebuild a cold one |
|---|---|---|
| Opus 5.6 | about $0.04 | about $1.60 |
| Sonnet 5.6 | about $0.02 | about $0.80 |
| Fable 5.2 | about $0.04 | about $3.20 |
| Haiku 5.5 | about $0.01 | about $0.20 |

Within a Claude plan's included usage you don't pay these amounts. Read them as a weight: they show which turns use up more.

With an API key, a cloud provider or usage credits, the cache lasts 5 minutes unless you choose an hour. A rebuild then costs less, about $1.00 on Opus 5.6, but is needed after a much shorter break.

## Install

In a Claude Code terminal session, or in the shell with `claude plugin` in place of `/plugin`:

```
/plugin marketplace add MarcusCrowellDev/marcusmods
/plugin install bck@marcusmods
/reload-plugins
```

The desktop app reads the same settings, so the mod works there too, from the next session on. Send a message, and a line with the time left and the turn's cost appears above the prompt.

The install can print a warning that "a hook may approve or rewrite every tool call before you're asked". Claude Code shows it because it couldn't check the mod's code. BCK has no such hook: it never approves or changes a tool call. [What it can reach](#what-it-can-reach) says what it does and how to check that yourself.

You need Claude Code 2.1.341 or later. That is the oldest version its automated tests passed on, and 2.1.333 is too old. It has been used by hand on 2.1.358.

## What you see

**Above the prompt,** from left to right:

- **Clock and time:** how long the cache stays warm, then `Cold`. The clock and the border change color under 10 minutes (under 1 minute on a 5-minute cache), unless BCK is about to renew the cache.
- **Flame and stepper:** the warmer, and how many times it may still renew the cache. See [The warmer](#the-warmer).
- **Bar:** the last turn's cost, split into cache reads, cache writes and output. A lot of the write color doesn't by itself mean that the turn rebuilt the cache: on Opus 5.6, writing a token costs up to 40 times as much as reading one.
- **Turn cost:** press it for the breakdown.
- **Pane button:** opens the details. `/bck` does the same.

After a turn that rebuilt the cache, the breakdown opens by itself. `Write` is what the rebuild cost, and `Cache Rebuild` is what the next one would cost if you let the cache run out. Once the cache is cold, it says what your next message will cost.

**In the pane:** the session's total cost and what it went to, a timeline of the cache, each subagent's cost and context, and your last 50 turns.

![The Brother's Cache Keeper pane with four boxes: Cache, Session, Agents and Turns](docs/media/bck-pane.png)

## The warmer

**It is off until you turn it on.** Press `+` to say how many times BCK may renew the cache while you are away, up to 8. Press `-` down to 0 to turn it off. The number counts for this session only, and each message you send fills it up again.

A renewal, or ping, is a tiny request that reads the conversation from the cache, 58 minutes after its last use. It leaves nothing in your conversation.

| Pings | Keeps the cache warm for about |
|---|---|
| 1 | 2 hours |
| 3 | 4 hours |
| 8 | 8 hours 45 minutes |

- **What a ping costs:** about one read of your conversation, as in the table above. It counts toward your usage, and the pane adds up what your pings cost.
- **When it pays:** if you come back. Pings before a break you don't return from are wasted.
- **When it stops:** by itself, if a ping fails or misses the cache. The conversation then gets a line that says so.
- **What it needs:** a cache that lasts an hour, a computer that stays awake, and Claude Code running. With a 5-minute cache, the stepper is dimmed and does nothing.

## Settings

Run `/plugin configure bck@marcusmods` in a terminal session. The desktop app uses the same settings.

| Setting | Default | Does |
|---|---|---|
| `pings` | `0` | How many pings a new session starts with, 0 to 8. `0` is off |
| `resumeWarning` | `on` | Says what the next message costs once the cache is cold |
| `openPane` | `off` | `on` opens the pane when a session starts |

## What it can reach

Mods aren't sandboxed: they run inside Claude Code with your permissions. So here is what BCK does with them.

- **It reads** the session's usage and cost figures and your subagents' costs, with the short task name Claude gave each one. It uses nothing else that you or Claude write. When a session starts or is reopened, it also reads the end of that session's transcript file on your computer, up to 1 MB, to find out when the cache was last used.
- **It sends** nothing while the warmer is off. A ping goes to Claude through your own Claude Code login, and to no one else.
- **It can hold back one thing:** Claude Code prepares a summary of a long conversation you have stepped away from, and swaps it in when you come back. While the warmer is on and the cache is warm, BCK keeps that swap out, so that you find your whole conversation. `/compact` and the compaction of a full context always work.
- **It writes no files, starts no programs, and makes no other requests.** Its figures end with the session.

You can check this yourself: `claude plugin validate` on a copy of this repository lists everything the mod listens to and calls.

## Where it works

| | State |
|---|---|
| Desktop app on Windows | Tested |
| Terminal on Windows | Tested. Text in place of the clock, flame and border |
| macOS and Linux | Automated tests pass. Nobody has checked how it looks there yet |
| VS Code | Not tested. The time there doesn't tick |
| Phones, through Remote Control | Not tested. By Claude Code's docs, BCK shows only in the terminal on your computer |

It should run on macOS and Linux as it is. If you try it there, please [open an issue](https://github.com/MarcusCrowellDev/claude-bck/issues) and say how it looks, with a screenshot if you can.

Claude Code doesn't run mods in the desktop app's WSL sessions, or in its SSH sessions when they are installed only on your computer.

## Limits

- **Prices are estimates.** They come from a table of list prices, last checked on 2026-12-27. For a model that isn't in it, BCK shows the parts of a turn in tokens. The totals of the turn and the session, and what each subagent cost, stay in dollars: those figures are Claude Code's own. If the table looks out of date, the pane says so.
- **Colors that look the same:** in many themes, the write and output parts of the bar have one color. With theme-hub, you can ask Claude for a variation of the theme.
- **`Cold` a few minutes early:** this can happen after a ping that missed the cache.
- **Team and Enterprise logins:** Claude Code keeps some events from mods that you install yourself. A reopened session then shows no cost for its next message, and BCK can't hold back the summary described in [What it can reach](#what-it-can-reach). So even with the warmer on, a long break can still replace your conversation with its summary.

## Update or remove

In your shell:

```
claude plugin update bck@marcusmods
claude plugin disable bck@marcusmods
claude plugin uninstall bck@marcusmods
```

An update loads in your next session, or in an open one after `/reload-plugins`. Updates don't come by themselves unless you turn on auto-update for `marcusmods`, under **Marketplaces** in `/plugin`.

## Inspired by

- **[Cache Clock](https://github.com/xyzbuilds/cache-clock) by xyzbuilds:** a line under the prompt with the cache's time left, its hit rate and what the next message costs.
- **[Cache Keeper](https://github.com/nateherkai/claude-code-mods) by Nate Herk:** a line above the prompt, pings that keep a conversation's cache warm, and a warning before you send into a cold one.

## My other mods

- **[theme-hub](https://github.com/MarcusCrowellDev/claude-theme-hub):** pick, switch and make themes and text styles. BCK takes its colors from it.
- **[holodeck](https://github.com/MarcusCrowellDev/claude-holodeck):** a live dashboard of your context, limits, permission checks and subagents.

BCK works without either.

## License

[MIT](LICENSE), copyright (c) 2026 Marcus G Crowell.

This is an unofficial project. Anthropic didn't make it and doesn't endorse it.
