/**
 * Shell shapes the guards used to miss or over-hold (#5688), with what each guard must decide.
 * One list for every guard that reads a shell command: the destructive and secret guards (through
 * pretool/guards.ts) and headless deferral (permission/headless-defer.ts). Read by
 * __tests__/pretool/shell-shape-corpus.test.ts, which runs every row through each guard it names.
 *
 * `guards` is the PreToolUse decision for the line (deny, ask or allow); `defer` is whether headless
 * deferral holds it with the default patterns. A field left out is not asserted for that row.
 */
export interface ShellShape {
  name: string;
  command: string;
  guards?: 'deny' | 'ask' | 'allow';
  defer?: 'hold' | 'pass';
}

export const SHELL_SHAPES: ShellShape[] = [
  // Unheld before: the destructive guard did not follow text into a shell.
  { name: 'a heredoc piped to a shell', command: 'cat <<EOF | bash\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'a heredoc in a brace group piped to a shell', command: '{ cat <<EOF; } | bash\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'a heredoc in a subshell piped to a shell', command: '(cat <<EOF) | bash\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'a -c script that starts a shell on stdin', command: "bash -c 'sh' <<EOF\nrm -rf ~\nEOF", guards: 'deny' },
  { name: 'a -c script that sources stdin', command: "bash -c 'source /dev/stdin' <<'EOF'\nrm -rf ~\nEOF", guards: 'deny' },
  { name: 'stdin named //dev/stdin', command: 'bash //dev/stdin <<EOF\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'stdin named /proc/self/fd/0', command: 'bash /proc/self/fd/0 <<EOF\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'echo piped to a shell', command: "echo 'rm -rf ~' | bash", guards: 'deny' },
  { name: 'a process substitution as the script', command: "bash <(echo 'rm -rf ~')", guards: 'deny' },
  { name: 'find -exec', command: 'find . -exec rm -rf ~ \\;', guards: 'deny' },
  { name: 'su -c', command: "su -c 'rm -rf ~'", guards: 'deny' },
  { name: 'a heredoc on a subshell that holds the shell', command: '(bash) <<EOF\nrm -rf ~\nEOF', guards: 'deny' },
  { name: 'a heredoc on a subshell piped to a shell', command: "(cat) <<'EOF' | bash\nterraform apply\nEOF", defer: 'hold' },

  // Unheld before: the secret guard did not read the script as the outer shell hands it over.
  { name: 'a -c script after grouped options', command: "bash -eo pipefail -c 'echo $GITHUB_TOKEN'", guards: 'deny' },
  { name: 'an escaped backslash before a live reference', command: 'bash -c "echo \\\\$GITHUB_TOKEN"', guards: 'deny' },
  { name: 'an escaped backslash before a braced reference', command: 'bash -c "echo \\\\${GITHUB_TOKEN}"', guards: 'deny' },
  { name: 'an escaped backslash in a line the tree refuses', command: 'bash -c "[[ $f == *.ts ]]; echo \\\\$GITHUB_TOKEN"', guards: 'ask' },
  { name: 'a value expanded inside single quotes of the script', command: `bash -c "echo '$GITHUB_TOKEN'"`, guards: 'deny' },
  { name: 'a value expanded inside single quotes of a heredoc script', command: "bash <<EOF\necho '$GITHUB_TOKEN'\nEOF", guards: 'deny' },
  { name: 'a value expanded inside single quotes of a here-string script', command: `bash <<< "echo '$GITHUB_TOKEN'"`, guards: 'deny' },
  { name: 'a here-string cat prints in a -c script', command: "bash -c 'cat <<<$GITHUB_TOKEN'", guards: 'deny' },
  // Controls: the dollar reaches the inner shell escaped or single quoted, so it prints the name, not the value.
  { name: 'an escaped dollar after an escaped backslash', command: 'bash -c "echo \\\\\\$GITHUB_TOKEN"', guards: 'allow' },
  { name: 'an escaped dollar in the script', command: `bash -c 'echo "\\$GITHUB_TOKEN"'`, guards: 'allow' },
  { name: 'single quotes in a quoted heredoc', command: "bash <<'EOF'\necho '$GITHUB_TOKEN'\nEOF", guards: 'allow' },

  // Unheld before: a rewrite on the way to a shell, inside a group, was not held.
  { name: 'a rewrite in a brace group piped to a shell', command: "{ sed s/X/terraform/ <<'EOF'; } | bash\nX apply\nEOF", defer: 'hold' },
  { name: 'a rewrite inside a subshell piped to a shell', command: "(cat <<'EOF' | sed s/X/terraform/) | bash\nX apply\nEOF", defer: 'hold' },
  { name: 'echo rewritten into a shell', command: "echo 'X apply' | sed s/X/terraform/ | bash", defer: 'hold' },
  // Control: where the tree cannot read the line, a heredoc still counts as reaching any later shell.
  { name: 'a rewrite route in a line the tree refuses', command: "[[ $f == *.ts ]]; { sed s/X/terraform/ <<'EOF'; } | bash\nX apply\nEOF", defer: 'hold' },

  // Over-held before: held although nothing in it runs a deferred command.
  { name: 'a heredoc to a file, then a separate pipeline into a shell', command: "cat <<'EOF' > notes.txt\nhello\nEOF\necho ok | bash", guards: 'allow', defer: 'pass' },
  { name: 'a pipeline into bash -n', command: "cat <<'EOF' | bash -n\nterraform apply\nEOF", guards: 'allow', defer: 'pass' },
  { name: 'backticks inside single quotes', command: "git commit -m 'mention `terraform apply` here'", defer: 'pass' },
  { name: 'a destructive command in backticks inside single quotes', command: "git commit -m 'mention `rm -rf ~` here'", guards: 'allow' },
  // Control: backticks inside double quotes run.
  { name: 'backticks inside double quotes', command: 'git commit -m "mention `terraform apply` here"', defer: 'hold' },
];
