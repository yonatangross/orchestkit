/**
 * Bounded reads of outside evidence for the contract probe scripts.
 *
 * Everything here fails by throwing, and no message quotes what was read: the
 * probe's output goes to a public CI log.
 */
import { lstatSync, readFileSync } from 'node:fs';

/**
 * GET `url` and return the body as a Buffer. Redirects are not followed, any
 * non-2xx answer (a redirect too) throws, and the size cap is enforced while
 * the body streams: the connection is dropped at the first chunk past
 * `maxBytes`.
 */
export async function fetchCapped(url, { maxBytes, timeoutMs }) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  if (!res.ok) {
    // A redirect lands here too: 'manual' never follows it and hands back the
    // response. An unread body holds its connection, and so the process, open
    // (with redirect: 'error', Node 24 leaves no response to cancel).
    await res.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${res.status}`);
  }
  const chunks = [];
  let size = 0;
  // Leaving the loop by throwing cancels the body stream.
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`body is larger than the ${maxBytes} byte cap`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Text of a regular file of at most `maxBytes`. A symbolic link is refused,
 * not followed: it would put another file's content in the evidence.
 * `unshared` also refuses a file with more than one hard link, for files this
 * process has just unpacked from an archive.
 */
export function readRegularFile(path, { maxBytes, label, unshared = false }) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    throw new Error(`cannot read ${label} (${err.code ?? 'unknown error'})`);
  }
  if (!stat.isFile() || (unshared && stat.nlink !== 1)) throw new Error(`${label} is not a regular file`);
  if (stat.size > maxBytes) throw new Error(`${label} is ${stat.size} bytes, cap ${maxBytes}`);
  return readFileSync(path, 'utf8');
}
