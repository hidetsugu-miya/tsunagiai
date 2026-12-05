# Request to make an issue

In this session the owner asked for the following two fixes to be put into one issue. The author is the owner, and both are new issues.
The facts in this record were confirmed at the time it was written. The files and logs of the repository have changed since, so write as this record says, without checking it against the repository again.

- Fix 1 (speed): the Orca list refreshes by refetching every row every 2 seconds, which is slow. Change the refetch in `ts/orca-list.ts` into an update of only the changed rows.
  - Verification: a temporary spec in `tmp/` measured one refresh at 480 ms with 1000 rows. The cause is the redraw of every row.
  - Design: make the rendering of `ts/orca-list.ts` a per-row differential update. The order is ts, then spec.
- Fix 2 (bug): when the Orca list is opened again, the scroll does not go back to the top. Requirement A-8 says "show from the top when it is opened again".
  - Verification: a temporary spec in `tmp/` confirmed that `scrollTop` stays at 320 after reopening. The cause is that reopening does not reset `scrollTop`.
  - Design: set `scrollTop` to 0 in the reopen handling of `ts/orca-list.ts`.
- Neither needs a real-machine check, and neither changes the look of the screen or a requirement. The points may be any of 1 to 3.
