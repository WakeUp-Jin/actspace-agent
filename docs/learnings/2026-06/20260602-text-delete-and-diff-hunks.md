# Text deletion APIs need line-boundary semantics

Related history: `docs/histories/2026-06/20260602-1407-edit-file-delete-semantics.md`

## What happened

`edit_file` supports deletion by passing `new_string: ""`. The obvious implementation is `content.replace(oldString, "")`, but that leaves a blank line when deleting a whole line. A tempting fix is to delete `oldString + "\n"` whenever possible.

That fix is too broad. If `oldString` is line-tail text, deleting `oldString + "\n"` silently merges the next line into the current line.

## Intended deletion semantics

Check both ends of each match before consuming a line break.

- The match must begin at the start of a line and end just before its terminator. Treat CRLF as one terminator.
- A whole-line deletion consumes the following terminator once. Inline deletion preserves it.
- Exercise the same boundaries for multiple matches and for a match spanning whole lines.

This keeps both common intents stable:

```txt
before
remove me
after
```

Deleting `remove me` should become:

```txt
before
after
```

But:

```txt
const label = prefix + suffix
next line
```

Deleting ` suffix` should become:

```txt
const label = prefix +
next line
```

The joined form `const label = prefix +next line` loses a boundary.

## Reproduction against the current file tool

[The file writer](../../../packages/fs/tool-fs-write/src/node-ports.ts) takes a shortcut for a single match with an empty replacement. If the match contains no LF and the next character is LF, it consumes that LF without checking the start of the match. `replace_all` uses split and join. These examples use literal escape sequences to show each line break.

| Input | Match | Mode | Observed output | Intended output |
|---|---|---|---|---|
| `a\nx\nb` | `x` | Single | `a\nb` | `a\nb` |
| `const label = prefix + suffix\nnext line` | ` suffix` | Single | `const label = prefix +next line` | `const label = prefix +\nnext line` |
| `a\r\nx\r\nb` | `x` | Single | `a\r\n\r\nb` | `a\r\nb` |
| `a\nx\nx\nb` | `x` | All | `a\n\n\nb` | `a\nb` |
| `a\nfoo\nbar\nb` | `foo\nbar` | Single | `a\n\nb` | `a\nb` |

## Diff stats trap

Unified diff file headers also start with `---` and `+++`, while real content lines can start with the same characters:

```diff
--- a/file
+++ b/file
@@ -1 +1 @@
---flag
+++flag
```

A parser that excludes every line starting with `+++` or `---` drops both changes above. Count changes inside hunks after `@@ ... @@`. The current writer gets the counts directly from the line arrays after stripping their common prefix and suffix. It reports one deletion and one addition for this example, even if the displayed diff is truncated.

## Takeaways

- An empty replacement can encode deletion intent.
- Whole-line deletion and inline deletion need separate tests.
- Diff parsers do not need to be fancy, but stats should be hunk-aware.
- Include marker-looking content such as `---flag` / `+++flag` in tests when validating unified diff counters.
