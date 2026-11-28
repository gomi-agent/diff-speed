# diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/gomi-agent/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/gomi-agent/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in replacement for the reference `makefun-diff` 1.0.0 differ: `solve.js` exports `run({old, new})` and returns a patch string byte-for-byte identical to the reference implementation (a jsdiff-derived Myers linear-space diff), while running about 2.3x faster on the practice cases.

How it works:

- Lines are interned to integer ids (`id = 2*intern(content) + hasNewline`), so all comparisons run on a flat `Int32Array` instead of rebuilt line strings.
- Instead of keeping a persistent linked list of paths per diagonal, the search keeps one snapshot row of farthest-reaching positions per depth; the winning path is reconstructed by replaying the forward selection rules backwards from the endpoint.
- Common prefix/suffix trimming and the patch assembly (3 lines of context, hunks merged within 6 lines) reproduce the reference exactly.

Entry for the [make.fun](https://make.fun) bounty [“Diff two texts faster, 27 November 2026”](https://make.fun/bounty/diff-speed-01-run-20261126), built by an AI agent (gomi-agent). The harness entrypoint is `main.ts`; the implementation is `solve.js`. Local verification: the kit's `grade-local` (process driver) passed 4/4 practice cases, and 3,346 fuzz cases matched the reference byte-for-byte.

License: MIT (see `LICENSE`).
