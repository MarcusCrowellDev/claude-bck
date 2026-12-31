# bck: module map

One bullet per file, at most 800 characters.

- **`hooks/register.tsx`:** the hooks module, and the only file that calls the engine: it turns session events into state, says what the main display's buttons do, sends the pings, keeps a waiting idle summary out while the warmer holds the cache, opens and closes the pane, answers `/bck`, and reads the settings and the end of a reopened session's transcript. Reads theme-hub's published theme while drawing. Export `register`. Owns the `$.state` keys under `bck`, and `live`: the 5-second timer behind the pings and the redraws at the clock's steps, and what it is doing now.
- **`hooks/core.ts`:** every rule, as pure functions: a turn's figures and whether it was a rebuild (`addTurnRequest`), the agents' spending, the bar's segments, the cache's state, also from a transcript (`resumedOf`) or as it was before an idle summary that renewed too little of it (`readingOf`, `isRenewed`), the clock and the alert (`faceOf`), what the main display (`displayOf`) and the pane (`paneView`) say, the pane's time track (`trackOf`), when a ping is due (`isPingDue`), when an idle summary is kept out (`isHolding`, `hasRoom`), what a ping came to (`pingTrouble`), the warmer's number and wording, the stale-price check, and the colors. Owns no state.
- **`hooks/display.tsx`:** the main display's two rows, from a `DisplayView` and the surface's elements: `drawDisplay`, with icons and a border on the desktop and in text elsewhere. `sizesOf` gives the cells that each thing takes, which `displayOf` fits to the window. Decides no wording or figures, and never sees `$`.
- **`hooks/art.ts`:** the SVG sources of the bar, the time track, the clock, the flame, the pane icon and the chevron, and `paintOf`: the colors for them and for what must match them.
- **`hooks/pane.tsx`:** the pane's layout at each width, from a `PaneView` and the surface's elements: `drawPane`, with the time track in the Cache box. Also `drawBar`, `drawTime` and `Look`, which the main display uses too. Bars and the track are drawings with round ends on the desktop, and Boxes elsewhere. Decides no wording or figures, and never sees `$`.
- **`hooks/prices.ts`:** the price table, updated by hand, with the date it was last checked, `priceOf` and `plainModel`. An unknown model has no price.
- **`hooks/ttl.tsx`:** the ticking cache timer of the main display and the pane, run on the surface's own clock. Owns its tick.
- **`hooks/hooks.json`:** names the hooks module.
- **`types/index.d.ts`:** the shape of every `$.state` value BCK keeps.
- **`tests/bck.test.ts`:** all tests, run under `claude plugin test`.
- **`README.md`:** the public page: what the mod does, how to install and use it, what it can reach, and its limits. Update it with every change to a command, a setting, a default or a call.
- **`docs/media/`:** the README's pictures: the main display and the pane. No private text may show in them.
- **`LICENSE`:** the MIT license.
- **`CHANGELOG.md`:** what each release changed, for users.
- **`CONTRIBUTING.md`:** how to try a copy, and what must pass before a pull request.
- **`SECURITY.md`:** how to report a security problem, and what the mod can do.
- **`.github/`:** the CI workflow and the issue forms.
- **`.gitignore`, `.gitattributes`:** what git leaves out, and LF line endings.
