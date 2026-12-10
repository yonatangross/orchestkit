/**
 * Every raw GitHub write the review-post-gate must deny even when the user typed the full opt-in
 * (`/ork:review-pr 4668 --post --post-verdict`). One list, two readers:
 * - skill/review-post-gate.test.ts runs each through the gate in process;
 * - integration/runner-review-post-gate.test.ts runs each through the real hook runner.
 * Moved here verbatim from the unit file on 2026-12-09; the comments are the review findings that added each shape.
 */
export const RAW_WRITE_COMMANDS: readonly string[] = [
  'gh pr review 4668 --approve -b ok',
  'gh pr comment 4668 --body-file r.md',
  'cd x && gh pr review 4668 --comment -b "x"',
  'bash -c "gh pr comment 4668 -b hi"',
  'gh issue comment 4668 -b hi',
  'gh api repos/o/r/pulls/4668/reviews -f event=COMMENT -f body=x',
  'gh api -X POST repos/o/r/issues/4668/comments -f body=x',
  'gh api --method PATCH repos/o/r/pulls/comments/9 -f body=x',
  'gh api repos/o/r/pulls/4668/comments --input c.json',
  "gh api graphql -f query='mutation { addPullRequestReview(input:{}) { clientMutationId } }'",
  'curl -X POST -H "Authorization: token $T" https://api.github.com/repos/o/r/issues/4668/comments -d @c.json',
  'gh -R o/r pr review 4668 --approve -b ok',
  'gh --repo o/r issue comment 4668 -b hi',
  'echo "$(gh pr comment 4668 -b hi)"',
  'echo "`gh pr review 4668 --approve`"',
  // (bce3afb6) a graphql body in a file, a read verb list, PATCH, close
  'gh api graphql --method POST --input /tmp/request.json',
  'gh api graphql -F query=@/tmp/q.graphql',
  'curl -X POST https://api.github.com/graphql -d @/tmp/request.json',
  'curl https://api.github.com/graphql --data-binary @/tmp/q.json',
  'gh pr close 4668 --comment "closing"',
  'gh api -X PATCH repos/o/r/pulls/4668 -f state=closed',
  'gh api repos/o/r/pulls/4668 --method=PUT',
  'gh pr merge 4668 --squash',
  'gh pr edit 4668 --add-label x',
  'gh release create v1',
  '/usr/local/bin/gh pr comment 4668 -b hi',
  // (HOLD 6060244278) combined short flags and httpie/xh
  'curl -sSd @/tmp/b.json https://api.github.com/repos/o/r/issues/4668/comments',
  'curl -sX POST https://api.github.com/repos/o/r/issues/4668/comments',
  'curl -sXPOST https://api.github.com/repos/o/r/issues/4668/comments',
  'http POST https://api.github.com/repos/o/r/issues/4668/comments body=x',
  'https api.github.com/repos/o/r/issues/4668/comments body=x',
  'xh post api.github.com/repos/o/r/issues/4668/comments body=x',
  'curl -s https://api.github.com/repos/o/r/pulls/4668',
  'gh api -iX POST repos/o/r/issues/4668/comments',
  'gh api -iXPATCH repos/o/r/pulls/4668',
  // (4f6ccf46) a command name the shell builds never spells gh
  '$G pr review 4668 --approve -b ok',
  '\\gh pr review 4668 --approve -b ok',
  '"g"h pr review 4668 --approve -b ok',
  "g''h pr comment 4668 -b hi",
  '${GH:-gh} issue comment 4668 -b hi',
  '$G api -X POST repos/o/r/issues/4668/comments',
  '$G api graphql -f query=@/tmp/q',
  // (HOLD 6064566045) quoting inside the verb, named and reproduced by the reviewer
  "$G p''r rev''iew 4668 --approve -b ok",
  '$G "pr" "comment" 4668 -b hi',
  '$G p\\r c\\omment 4668 -b hi',
  // (6c100648) a field flag glued to its value
  'gh api repos/o/r/issues/4668/comments -fbody=x',
  'gh api repos/o/r/issues/4668/comments -Fbody=@/tmp/b.md',
  'gh api repos/o/r/issues/4668/comments --input=/tmp/b.json',
];
