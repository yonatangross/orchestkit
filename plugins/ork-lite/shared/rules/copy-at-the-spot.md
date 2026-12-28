---
title: Text to paste or send
impact: HIGH
impactDescription: Readers can copy individual requests without assembling text from a summary
tags: [output, clipboard, accessibility]
---

## Text to paste or send

For each request to paste or send text, show the complete, addressed text at the request.
On HTML pages, mark that row `data-actionable` and put a `button[data-copy]` inside it.
Use plain JS to call `navigator.clipboard.writeText`. If unavailable or denied, select
the text for manual copying. Keep any copy-as-prompt footer as an extra.
Announce the result in a polite live region beside the button.

In chat, give each item its own plain fenced block. Name the recipient on the
first line and keep explanations outside the block.

```text
# to: release reviewer
Please check the rollback steps in PR #42 before release.
```

On a page, use `<div data-actionable><code>To: release reviewer, please check PR #42.</code> <button type="button" data-copy>Copy</button> <span role="status"></span></div>`.
