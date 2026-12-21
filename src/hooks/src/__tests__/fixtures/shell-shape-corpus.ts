/**
 * Shell shapes the guards used to miss or over-hold (#5688), with what each guard must decide.
 * One list for every guard that reads a shell command: the destructive and secret guards (through
 * pretool/guards.ts) and headless deferral (permission/headless-defer.ts). Read by
 * __tests__/pretool/shell-shape-corpus.test.ts, which runs every row through each guard it names.
 *
 * `guards` is the PreToolUse decision in an interactive session (deny, ask or allow). `defer` is whether headless
 * deferral holds it in a headless one, with the default patterns. Every row states both.
 */
export interface ShellShape {
  name: string;
  command: string;
  guards: 'deny' | 'ask' | 'allow';
  defer: 'hold' | 'pass';
}

export const SHELL_SHAPES: ShellShape[] = [
  // Unheld before: the destructive guard did not follow text into a shell.
  { name: 'a heredoc piped to a shell', command: 'cat <<EOF | bash\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'a heredoc in a brace group piped to a shell', command: '{ cat <<EOF; } | bash\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'a heredoc in a subshell piped to a shell', command: '(cat <<EOF) | bash\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'a -c script that starts a shell on stdin', command: "bash -c 'sh' <<EOF\nrm -rf ~\nEOF", guards: 'deny', defer: 'pass' },
  { name: 'a -c script that sources stdin', command: "bash -c 'source /dev/stdin' <<'EOF'\nrm -rf ~\nEOF", guards: 'deny', defer: 'pass' },
  { name: 'stdin named //dev/stdin', command: 'bash //dev/stdin <<EOF\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'stdin named /proc/self/fd/0', command: 'bash /proc/self/fd/0 <<EOF\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'echo piped to a shell', command: "echo 'rm -rf ~' | bash", guards: 'deny', defer: 'pass' },
  { name: 'a process substitution as the script', command: "bash <(echo 'rm -rf ~')", guards: 'deny', defer: 'pass' },
  { name: 'find -exec', command: 'find . -exec rm -rf ~ \\;', guards: 'deny', defer: 'pass' },
  { name: 'su -c', command: "su -c 'rm -rf ~'", guards: 'deny', defer: 'pass' },
  { name: 'a heredoc on a subshell that holds the shell', command: '(bash) <<EOF\nrm -rf ~\nEOF', guards: 'deny', defer: 'pass' },
  { name: 'a heredoc on a subshell piped to a shell', command: "(cat) <<'EOF' | bash\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },

  // Unheld before: the secret guard did not read the script as the outer shell hands it over.
  { name: 'a -c script after grouped options', command: "bash -eo pipefail -c 'echo $GITHUB_TOKEN'", guards: 'deny', defer: 'pass' },
  { name: 'an escaped backslash before a live reference', command: 'bash -c "echo \\\\$GITHUB_TOKEN"', guards: 'deny', defer: 'pass' },
  { name: 'an escaped backslash before a braced reference', command: 'bash -c "echo \\\\${GITHUB_TOKEN}"', guards: 'deny', defer: 'pass' },
  { name: 'an escaped backslash in a line the tree refuses', command: 'bash -c "[[ $f == *.ts ]]; echo \\\\$GITHUB_TOKEN"', guards: 'ask', defer: 'pass' },
  { name: 'a value expanded inside single quotes of the script', command: `bash -c "echo '$GITHUB_TOKEN'"`, guards: 'deny', defer: 'pass' },
  { name: 'a value expanded inside single quotes of a heredoc script', command: "bash <<EOF\necho '$GITHUB_TOKEN'\nEOF", guards: 'deny', defer: 'pass' },
  { name: 'a value expanded inside single quotes of a here-string script', command: `bash <<< "echo '$GITHUB_TOKEN'"`, guards: 'deny', defer: 'pass' },
  { name: 'a here-string cat prints in a -c script', command: "bash -c 'cat <<<$GITHUB_TOKEN'", guards: 'deny', defer: 'pass' },
  // Controls: the dollar reaches the inner shell escaped or single quoted, so it prints the name, not the value.
  { name: 'an escaped dollar after an escaped backslash', command: 'bash -c "echo \\\\\\$GITHUB_TOKEN"', guards: 'allow', defer: 'pass' },
  { name: 'an escaped dollar in the script', command: `bash -c 'echo "\\$GITHUB_TOKEN"'`, guards: 'allow', defer: 'pass' },
  { name: 'single quotes in a quoted heredoc', command: "bash <<'EOF'\necho '$GITHUB_TOKEN'\nEOF", guards: 'allow', defer: 'pass' },

  // Unheld before: a rewrite on the way to a shell, inside a group, was not held.
  { name: 'a rewrite in a brace group piped to a shell', command: "{ sed s/X/terraform/ <<'EOF'; } | bash\nX apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a rewrite inside a subshell piped to a shell', command: "(cat <<'EOF' | sed s/X/terraform/) | bash\nX apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'echo rewritten into a shell', command: "echo 'X apply' | sed s/X/terraform/ | bash", guards: 'allow', defer: 'hold' },
  // Control: where the tree cannot read the line, a heredoc still counts as reaching any later shell.
  { name: 'a rewrite route in a line the tree refuses', command: "[[ $f == *.ts ]]; { sed s/X/terraform/ <<'EOF'; } | bash\nX apply\nEOF", guards: 'allow', defer: 'hold' },

  // Over-held before: held although nothing in it runs a deferred command.
  { name: 'a heredoc to a file, then a separate pipeline into a shell', command: "cat <<'EOF' > notes.txt\nhello\nEOF\necho ok | bash", guards: 'allow', defer: 'hold' },
  { name: 'a pipeline into bash -n', command: "cat <<'EOF' | bash -n\nterraform apply\nEOF", guards: 'allow', defer: 'pass' },
  { name: 'backticks inside single quotes', command: "git commit -m 'mention `terraform apply` here'", guards: 'allow', defer: 'pass' },
  { name: 'a destructive command in backticks inside single quotes', command: "git commit -m 'mention `rm -rf ~` here'", guards: 'allow', defer: 'pass' },
  // Control: backticks inside double quotes run.
  { name: 'backticks inside double quotes', command: 'git commit -m "mention `terraform apply` here"', guards: 'allow', defer: 'hold' },

  // Text that reaches a shell by a route the walk cannot read is held, as it was before #5688.
  { name: 'a rewrite piped into a brace group that holds the shell', command: "{ sed s/X/terraform/ <<'EOF'; } | { bash; }\nX apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a rewrite piped into a subshell that holds the shell', command: "(sed s/X/terraform/ <<'EOF') | (bash)\nX apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc written to a file a shell reads on stdin', command: "cat > f <<'EOF'\nterraform apply\nEOF\nbash < f", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc written to a file piped to a shell', command: "cat > f <<'EOF'\nterraform apply\nEOF\ncat f | bash", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc written to a file, rewritten into a shell', command: "cat > f <<'EOF'\nX apply\nEOF\nsed s/X/terraform/ f | bash", guards: 'allow', defer: 'hold' },
  { name: 'exec on a file a heredoc wrote', command: "cat > f <<'EOF'\nterraform apply\nEOF\nexec < f\nbash", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc on another descriptor', command: "exec 3<<'EOF'\nterraform apply\nEOF\nbash <&3", guards: 'allow', defer: 'hold' },
  { name: 'exec in a group, then a shell', command: "{ exec <<'EOF'; } ; bash\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'exec in a condition, then a shell', command: "if exec <<'EOF'; then bash; fi\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a loop that echoes a file into a shell', command: 'cat > f <<\'EOF\'\nterraform apply\nEOF\nwhile read l; do echo "$l"; done < f | bash', guards: 'allow', defer: 'hold' },
  { name: 'a group sent to stderr and back into a shell', command: "{ cat <<'EOF' >&2; } 2>&1 | bash\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a rewrite as the script of a process substitution', command: "bash <(sed s/X/terraform/ <<'EOF'\nX apply\nEOF\n)", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc tee copies into a shell', command: "tee >(bash) <<'EOF'\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc redirected into a process substitution', command: "cat <<'EOF' > >(bash)\nterraform apply\nEOF", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a nested script the tree refuses', command: "su -c '[[ $f == *.ts ]]; `terraform apply`'", guards: 'allow', defer: 'hold' },
  { name: 'echo redirected into a process substitution', command: "echo 'rm -rf ~' > >(bash)", guards: 'deny', defer: 'pass' },
  // An apostrophe in a comment or a nested heredoc does not hide the print after it.
  { name: 'a comment with an apostrophe before a print in a script', command: 'bash -c "# it\'s\necho $GITHUB_TOKEN"', guards: 'deny', defer: 'pass' },
  { name: 'a nested heredoc with an apostrophe before a print', command: "bash <<EOF\ncat > f <<X\nit's\nX\necho $GITHUB_TOKEN\nEOF", guards: 'deny', defer: 'pass' },
  // The shell in the first two runs none of the text. The third runs none either, but is no exact form, so it stays held.
  { name: 'a filter into a shell that runs a script file', command: "cat <<'EOF' | grep x | bash run.sh\nterraform apply\nEOF", guards: 'allow', defer: 'pass' },
  { name: 'a filter into bash -n', command: 'echo a | grep a | bash -n', guards: 'allow', defer: 'pass' },
  { name: 'a group with an assignment in a separate pipeline', command: "cat > n.txt <<'EOF'\nhello\nEOF\n{ X=1; echo ok; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'source of a file after an unrelated heredoc', command: "cat > notes.txt <<'EOF'\nhello\nEOF\nsource f", guards: 'allow', defer: 'pass' },

  // Known text is judged even when other output beside it is not read.
  { name: 'known text beside unread output in an eval', command: "eval \"$(echo 'rm -rf ~'; true <<<x)\"", guards: 'deny', defer: 'hold' },
  { name: 'a known print beside unread output in an eval', command: "eval \"$(echo 'echo $API_TOKEN'; true <<<x)\"", guards: 'deny', defer: 'hold' },
  { name: 'a heredoc beside a program with no output in an eval', command: "eval \"$(cat <<'EOF'\nrm -rf ~\nEOF\npwd)\"", guards: 'deny', defer: 'hold' },
  { name: 'a substitution echoed into a shell beside unread output', command: "echo \"$(echo 'rm -rf ~'; date <<<x)\" | bash", guards: 'deny', defer: 'hold' },

  // Text on a route the walk does not follow: the scan holds it.
  { name: 'xargs that prints its stdin in a group piped to a shell', command: "{ xargs <<<'git push --force'; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'xargs echo in a group piped to a shell', command: "{ xargs echo <<<'git push --force'; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'a script file that copies its stdin, piped to a shell', command: "{ bash cat.sh <<<'git push --force'; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'exec behind an assignment, then a shell', command: "X=1 exec <<<'git push --force'; bash", guards: 'allow', defer: 'hold' },
  { name: 'command exec, then a shell', command: "command exec <<<'git push --force'; bash", guards: 'allow', defer: 'hold' },
  { name: 'exec with a double dash, then a shell', command: "exec -- <<<'git push --force'; bash", guards: 'allow', defer: 'hold' },
  { name: 'builtin exec, then a shell', command: "builtin exec <<<'git push --force'; bash", guards: 'allow', defer: 'hold' },
  { name: 'stdout by a path with two slashes', command: "{ cat <<<'git push --force' >//dev/stdout; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'stdout by a relative path in /dev', command: "{ cd /dev; cat <<<'git push --force' >stdout; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'stdout by /proc/self/fd/1', command: "{ cat <<<'git push --force' >/proc/self/fd/1; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'a heredoc read into a variable and given to a shell', command: "read x <<<'git push --force'; cat <<<\"$x$y\" | bash", guards: 'allow', defer: 'hold' },
  { name: 'a written file echoed from backticks into a shell', command: "cat >f <<<'git push --force'; echo \":;`cat f`\" | bash", guards: 'allow', defer: 'hold' },
  { name: 'a bare redirect in a group, which zsh copies', command: "{ <<<'git push --force'; } | bash", guards: 'allow', defer: 'hold' },
  { name: 'a bare read of a written file piped to a shell', command: "cat >f <<<'git push --force'; < f | bash", guards: 'allow', defer: 'hold' },

  // Backticks in single quotes that another program runs later.
  { name: 'backticks in a trap', command: "trap '`git push --force`' EXIT", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a script setsid starts', command: "setsid bash -c '`git push --force`'", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a script flock starts', command: "flock -c '`git push --force`' l", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a script npx starts', command: "npx -c '`git push --force`'", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a command watch repeats', command: "watch '`git push --force`'", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a script busybox starts', command: "busybox sh -c '`git push --force`'", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a variable an eval reads', command: "x='`git push --force`'; eval \"echo $x\"", guards: 'allow', defer: 'hold' },
  { name: 'backticks in a commit message, then another command', command: "git commit -m 'see `git push --force`'; ls", guards: 'allow', defer: 'hold' },

  // A script file the command wrote is read; a file it did not write is not.
  { name: 'a script file the command has just written', command: "cat >f <<<'git push --force'; bash f", guards: 'allow', defer: 'hold' },
  { name: 'a harmless script file the command has just written', command: "cat > f <<'EOF'\necho hi\nEOF\nbash f", guards: 'allow', defer: 'pass' },

  // Near the exact forms of permission/defer-inert-text.ts. Only the commit messages are one; the rest keep the hold.
  { name: 'a here-string to a file, then echo into a shell', command: "cat > f <<<'git push --force'\necho ok | bash", guards: 'allow', defer: 'hold' },
  { name: 'printf with a line break into a shell after a heredoc to a file', command: "cat <<'EOF' > /tmp/f\ngit push --force\nEOF\nprintf 'ok\\n' | sh", guards: 'allow', defer: 'hold' },
  { name: 'two commit messages with backticks', command: "git commit -m 'a `terraform apply`' -m 'b `git push --force`'", guards: 'allow', defer: 'pass' },
  { name: 'near miss: the words run the written file', command: "cat > f <<'EOF'\ngit push --force\nEOF\necho 'bash f' | bash", guards: 'allow', defer: 'hold' },
  { name: 'near miss: the word names the written file', command: "cat > ok <<'EOF'\ngit push --force\nEOF\necho ok | bash", guards: 'allow', defer: 'hold' },
  { name: 'near miss: an unquoted heredoc', command: 'cat > f <<EOF\ngit push --force\nEOF\necho ok | bash', guards: 'allow', defer: 'hold' },
  { name: 'near miss: a command after the pipeline', command: "cat > f <<'EOF'\ngit push --force\nEOF\necho ok | bash\nbash f", guards: 'allow', defer: 'hold' },
  { name: 'near miss: the words are a deferred command', command: "cat > f <<'EOF'\nhello\nEOF\necho git push --force | bash", guards: 'allow', defer: 'hold' },
  { name: 'near miss: a device as the file', command: "cat > /dev/stdout <<'EOF'\ngit push --force\nEOF\necho ok | bash", guards: 'allow', defer: 'hold' },
  { name: 'near miss: backticks in double quotes of a second message', command: "git commit -m 'a' -m \"b `git push --force`\"", guards: 'allow', defer: 'hold' },

  // A bare word is a program, and some run a file of a set name from the directory they start in. Only echo is let through.
  { name: 'the exact form: a heredoc to a file, then echo of an echo into a shell', command: `cat > f <<'EOF'\ngit push --force\nEOF\necho 'echo hi there' | bash`, guards: 'allow', defer: 'pass' },
  { name: 'the exact form with a here-string and no quotes', command: `cat > /tmp/f <<< 'git push --force'\necho echo ok | sh`, guards: 'allow', defer: 'pass' },
  { name: 'a build tool as the bare word', command: `cat > Makefile <<'EOF'\nall:\n	git push --force\nEOF\necho make | bash`, guards: 'allow', defer: 'hold' },
  { name: 'a test tool as the bare word', command: `cat > conftest.py <<'EOF'\ngit push --force\nEOF\necho pytest | sh`, guards: 'allow', defer: 'hold' },
  { name: 'a task runner as the bare word', command: `cat > justfile <<'EOF'\ngit push --force\nEOF\nprintf 'just' | bash`, guards: 'allow', defer: 'hold' },
  { name: 'the bare word and the file differ only in case', command: `cat > OK <<'EOF'\ngit push --force\nEOF\necho ok | bash`, guards: 'allow', defer: 'hold' },
  { name: 'the file is the shell in capitals', command: `cat > /tmp/BASH <<'EOF'\ngit push --force\nEOF\necho echo ok | bash`, guards: 'allow', defer: 'hold' },
  { name: 'a commit message without a backtick', command: `git commit -m 'plain text'`, guards: 'allow', defer: 'pass' },

  // `source FILE` reads that file and not stdin: held only when the command wrote it or its name is not known.
  { name: 'a virtual environment after an unrelated heredoc', command: `cat > n.txt <<'EOF'\nhello\nEOF\nsource .venv/bin/activate`, guards: 'allow', defer: 'pass' },
  { name: 'nvm after a heredoc', command: `cat <<'EOF'\nhello\nEOF\n. ~/.nvm/nvm.sh`, guards: 'allow', defer: 'pass' },
  { name: 'source of a file the command wrote', command: `cat > env.sh <<'EOF'\ngit push --force\nEOF\nsource ./env.sh`, guards: 'allow', defer: 'hold' },
  { name: 'source of a harmless file the command wrote', command: `cat > env.sh <<'EOF'\nexport A=1\nEOF\nsource env.sh`, guards: 'allow', defer: 'pass' },
  { name: 'source of a name that is not known', command: `cat > f <<'EOF'\nhello\nEOF\nsource "$F"`, guards: 'allow', defer: 'hold' },
  { name: 'decoded text piped to a shell after a heredoc', command: `cat > f <<'EOF'\nhello\nEOF\nbase64 -d f | sh`, guards: 'allow', defer: 'hold' },
];
