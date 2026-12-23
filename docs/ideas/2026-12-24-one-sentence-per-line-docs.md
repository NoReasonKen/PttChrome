# One Sentence per Line in the Long Documents

- Date: 2026-12-24 (Asia/Taipei)
- Status: Agreed with the owner, waiting for branches that edit the same files

## Problem

Some documents keep whole sections on one line: the longest line of `docs/article-swipe-drawer-spec.md` has about 9100 characters, that of `docs/next-article.md` about 5500. Changing a few words shows the whole paragraph as changed, which is hard to review and makes branches conflict.

## Desired behavior

Those two documents hold one sentence per line, with no change of wording. The rendered page stays the same.

## When

Once no open branch edits either file: the rewrap conflicts with every pending edit. On 2026-12-24, `claude/loading-swipe-back` edits both.
