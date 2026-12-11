---
name: orca-source
description: Settles how Orca behaves (RPCs, events, schemas, permissions, selectors, project keys, storage, and UI behavior) by reading the open-source repository stablyai/orca on GitHub at the installed app's version tag instead of inspecting /Applications/Orca.app (app.asar) or guessing from a single response sample. Use whenever investigating Orca behavior, planning an Orca-related issue, or verifying how Orca handles a feature.
---

# orca-source

Orca is open source (`https://github.com/stablyai/orca`). Settle how Orca names, keys, stores, authorizes, or answers something from its source on GitHub — never from a guess, a single sample response, or the minified bundle in `/Applications/Orca.app` (`app.asar`).

## Steps

1. **Read the installed Orca version** on this Mac:

   ```sh
   defaults read /Applications/Orca.app/Contents/Info.plist CFBundleShortVersionString
   ```

   Use the matching release tag `v{version}` (verify the tag name with `gh api repos/stablyai/orca/git/refs/tags/v{version}` if needed).

2. **Read the source on GitHub at that tag**:
   - Locate candidate files with `gh search code --repo stablyai/orca "<query>"` or directory listings via `gh api "repos/stablyai/orca/contents/{dir}?ref=v{version}" --jq '.[].name'`.
   - Read exact lines at the installed tag:

     ```sh
     gh api "repos/stablyai/orca/contents/{path}?ref=v{version}" --jq '.content' | base64 -d | nl -ba
     ```

   - Do not inspect `/Applications/Orca.app/Contents/Resources/app.asar` to determine Orca's contract, event names, or fields.

3. **Cite the primary source**:
   - In your reply, issue verification, plan, and handoff to the implementer, state the Orca tag (`v{version}`), the file path(s), and the line range(s) you read.
