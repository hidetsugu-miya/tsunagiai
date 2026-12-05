# Where each explanation goes

## Split the explanation four ways

### The code says how, a test says what, the commit says why, and a comment says why not

Each kind of explanation has one place, so that none is written twice and none drifts from the code (at the owner's instruction, 2026-12-05).

| Place | It says | How |
|-------|---------|-----|
| Code | How it works | Names of functions, variables and types that read as the steps |
| Test | What it guarantees | The name of an `it` or a `#[test]` states the behavior checked, as a sentence |
| Commit message | Why it changed | The body states the reason (`versioning.md`, "Write why in the body of every commit") |
| Comment | Why not the obvious way | Only what the code cannot say: the obvious way that was not taken, and why (a platform quirk, a limit, an order that matters) |

A comment that restates what the code does, or what a requirement says, is not written: when it is needed to read the code, rename or split the code instead.
A requirement ID or an issue number may follow a why-not comment, as its source.
Doc comments (`///` in Rust, a block before a TS function) follow the same rule.
An existing comment that only says what is rewritten or removed when its code is next changed, as the help text of a screen is (`frontend.md`); a change does not rewrite comments it does not touch.
A comment that a change makes wrong is fixed in the same change, whatever it says (#2129: `orcaShown` still named `#orca-dock` after the resources moved to `#orca-footer`).

```ts
// Good: the obvious way, and why not
// Not `opacity: 0`: a transparent element still takes the click (frontend.md).
row.style.visibility = "hidden";

// Bad: restates the code
// Local `HH:MM` from Unix seconds.
function formatTime(unixSecs: number): string {
```

```text
Good: it("keeps the focus on a project's edit button when the list is drawn again")
Bad:  it("test focus 2")
```
