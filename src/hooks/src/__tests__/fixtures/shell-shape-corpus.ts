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

  // Text that reaches a shell by a route the walk cannot read is held, as it was before #5688.
  { name: 'a rewrite piped into a brace group that holds the shell', command: "{ sed s/X/terraform/ <<'EOF'; } | { bash; }\nX apply\nEOF", defer: 'hold' },
  { name: 'a rewrite piped into a subshell that holds the shell', command: "(sed s/X/terraform/ <<'EOF') | (bash)\nX apply\nEOF", defer: 'hold' },
  { name: 'a heredoc written to a file a shell reads on stdin', command: "cat > f <<'EOF'\nterraform apply\nEOF\nbash < f", defer: 'hold' },
  { name: 'a heredoc written to a file piped to a shell', command: "cat > f <<'EOF'\nterraform apply\nEOF\ncat f | bash", defer: 'hold' },
  { name: 'a heredoc written to a file, rewritten into a shell', command: "cat > f <<'EOF'\nX apply\nEOF\nsed s/X/terraform/ f | bash", defer: 'hold' },
  { name: 'exec on a file a heredoc wrote', command: "cat > f <<'EOF'\nterraform apply\nEOF\nexec < f\nbash", defer: 'hold' },
  { name: 'a heredoc on another descriptor', command: "exec 3<<'EOF'\nterraform apply\nEOF\nbash <&3", defer: 'hold' },
  { name: 'exec in a group, then a shell', command: "{ exec <<'EOF'; } ; bash\nterraform apply\nEOF", defer: 'hold' },
  { name: 'exec in a condition, then a shell', command: "if exec <<'EOF'; then bash; fi\nterraform apply\nEOF", defer: 'hold' },
  { name: 'a loop that echoes a file into a shell', command: 'cat > f <<\'EOF\'\nterraform apply\nEOF\nwhile read l; do echo "$l"; done < f | bash', defer: 'hold' },
  { name: 'a group sent to stderr and back into a shell', command: "{ cat <<'EOF' >&2; } 2>&1 | bash\nterraform apply\nEOF", defer: 'hold' },
  { name: 'a rewrite as the script of a process substitution', command: "bash <(sed s/X/terraform/ <<'EOF'\nX apply\nEOF\n)", defer: 'hold' },
  { name: 'a heredoc tee copies into a shell', command: "tee >(bash) <<'EOF'\nterraform apply\nEOF", defer: 'hold' },
  { name: 'a heredoc redirected into a process substitution', command: "cat <<'EOF' > >(bash)\nterraform apply\nEOF", defer: 'hold' },
  { name: 'backticks in a nested script the tree refuses', command: "su -c '[[ $f == *.ts ]]; `terraform apply`'", defer: 'hold' },
  { name: 'echo redirected into a process substitution', command: "echo 'rm -rf ~' > >(bash)", guards: 'deny' },
  // An apostrophe in a comment or a nested heredoc does not hide the print after it.
  { name: 'a comment with an apostrophe before a print in a script', command: 'bash -c "# it\'s\necho $GITHUB_TOKEN"', guards: 'deny' },
  { name: 'a nested heredoc with an apostrophe before a print', command: "bash <<EOF\ncat > f <<X\nit's\nX\necho $GITHUB_TOKEN\nEOF", guards: 'deny' },
  // Controls: the shell in these runs none of the text.
  { name: 'a filter into a shell that runs a script file', command: "cat <<'EOF' | grep x | bash run.sh\nterraform apply\nEOF", defer: 'pass' },
  { name: 'a filter into bash -n', command: 'echo a | grep a | bash -n', defer: 'pass' },
  { name: 'a group with an assignment in a separate pipeline', command: "cat > n.txt <<'EOF'\nhello\nEOF\n{ X=1; echo ok; } | bash", defer: 'pass' },
];
