# Contributing

Issues and pull requests are welcome. For a larger change, please open an issue first.

## Try your copy

```
git clone https://github.com/MarcusCrowellDev/claude-bck
cd claude-bck
claude --plugin-dir .
```

This loads your copy for one session, in place of an installed BCK. After a change, run `/reload-plugins`.

## Before a pull request

These must pass:

```
claude plugin validate --strict .
claude plugin test .
```

[CI](.github/workflows/ci.yml) runs them on Windows, macOS and Linux. It also runs the tests on the oldest Claude Code version that BCK supports.

## Good to know

- **[`MAP.md`](MAP.md)** says what each file does. Update it when you add or change one.
- **Prices** are updated by hand in `hooks/prices.ts`. Take them from Claude's own docs, and change the date there and in the README.
- **Rules go in `hooks/core.ts`,** as pure functions with tests. `hooks/register.tsx` is the only file that calls Claude Code.
- **The oldest supported version** is in two places: `engines` in `.claude-plugin/plugin.json`, which CI reads, and the README. Change them together.
- **The README** says what the mod can reach. Update it when a change adds a hook or a call.
- **`CHANGELOG.md`:** add a line for anything a user would notice, under **Unreleased** at the top. Add that heading if it is missing.
