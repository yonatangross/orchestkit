# STATE

<!-- <WORK>/STATE.md. The Log is append only: one line per beat, time from `date`.
     This file is the conductor's half of the handoff; /ork:memory handoff points at it. -->

## Rules learned (the operator's corrections; every conductor obeys these)
- <date>: <rule>

## In flight
| Job id | Lane | Branch | Sha (40) | State | Source command | Completion signal | Last read on the host | Next step |
|---|---|---|---|---|---|---|---|---|
| <job-id> | <where it runs> | <branch> | <sha> | <running, blocked, folded, in review> | `git ls-remote --heads origin <branch>` | <notify on launch, notify_when_idle, task notification, or watcher> | <newest run id, status and time of the read; a note for people, never proof that the lane is still in that state> | <what happens next> |

## Waiting on the operator
- <question, options, recommendation first>

## Do not redo
- <things already answered or tried, so the next conductor does not ask again>

## Timers owned by this conductor
- <scheduled or repeating work the next conductor must restart, or none. The completion watcher goes here with when it was last re-armed (a Monitor watch expires); a heartbeat prompt never lists lanes>

## Log
- <date time>: <what changed>. Next: <what happens next>. Waiting on you: <n>.
