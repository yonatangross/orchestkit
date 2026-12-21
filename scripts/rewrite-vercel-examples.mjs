// Input is the upstream Markdown body before hashing. Match the reviewed
// snippets exactly so a changed example requires review at the next sync.
import { readFileSync } from "node:fs";

const file = process.argv[2];
let body = readFileSync(0, "utf8");
function replace(before, after, count = 1) {
  const found = body.split(before).length - 1;
  if (![count].flat().includes(found)) {
    throw new Error(`${file}: expected ${count} occurrences of ${before}, found ${found}. Review upstream credentials.`);
  }
  body = body.replaceAll(before, after);
}

if (file === "upstream-sandbox.md") {
  replace(`function getSandboxCredentials() {
  if (
    process.env.VERCEL_TOKEN &&
    process.env.VERCEL_TEAM_ID &&
    process.env.VERCEL_PROJECT_ID
  ) {
    return {
      token: process.env.VERCEL_TOKEN,
      teamId: process.env.VERCEL_TEAM_ID,
      projectId: process.env.VERCEL_PROJECT_ID,
    };
  }
  return {};
}

`, "");
  replace("  const credentials = getSandboxCredentials();\n", "");
  replace("        ...credentials,\n", "");
  replace("{ ...credentials, runtime:", "{ runtime:");
  replace("For local development or explicit control, set:", "For [local development](https://vercel.com/docs/sandbox/concepts/authentication), run these commands from your project directory:");
  replace("```bash\nVERCEL_TOKEN=<personal-access-token>\nVERCEL_TEAM_ID=<team-id>\nVERCEL_PROJECT_ID=<project-id>\n```",
    '```bash\nvercel link\nvercel env pull\n```\n\nKeep the generated .env.local out of version control. Run vercel env pull again when the development credentials expire.');
  replace("These are spread into `Sandbox.create()` calls. When absent, the SDK falls back to `VERCEL_OIDC_TOKEN` (automatic on Vercel).\n\n", "");
  for (const row of [
    "VERCEL_TOKEN` | No | Vercel personal access token (for local dev; OIDC is automatic on Vercel)",
    "VERCEL_TEAM_ID` | No | Vercel team ID (for local dev)",
    "VERCEL_PROJECT_ID` | No | Vercel project ID (for local dev)",
  ]) replace("| `" + row + " |\n", "");
} else {
  const provider = file.match(/^upstream-(github|google|vercel)\.md$/)?.[1];
  if (!provider) throw new Error("Unknown reference: " + file);
  // Counts for the pinned examples and the reviewed upstream revision (2026-12-21).
  const google = provider === "google";
  replace("Bearer $TOKEN\"", google ? 'Bearer <emulator access token>"' : 'Bearer test_token_admin"',
    { github: [34, 40], google: [49, 57], vercel: [45, 46] }[provider]);
  replace('TOKEN="test_token_admin"\n', google ? "# Substitute the access token from the emulator OAuth exchange.\n" : "");
  const secret = "process.env." + provider.toUpperCase() + "_CLIENT_SECRET,";
  replace(secret, (google ? "'GOCSPX-secret'" : "'secret_abc123'") + ", // Emulator only", google ? 4 : 1);
  if (provider === "github" && body.includes("'$TOKEN'")) {
    replace("'$TOKEN'", "test_token_admin", 2);
  }
  if (google) {
    replace("process.env.GOOGLE_EMULATOR_URL ?? 'https://accounts.google.com'",
      "process.env.GOOGLE_EMULATOR_URL ?? 'http://localhost:4002'", 3);
    if (body.includes("syncToken=")) replace("syncToken=$SYNC_TOKEN", "syncToken=<sync cursor>");
    replace('CLIENT_SECRET="GOCSPX-secret"\n', "");
    replace("client_secret=$CLIENT_SECRET&", "client_secret=GOCSPX-secret&");
  }
  if (provider === "vercel") {
    replace('BLOB_TOKEN="vercel_blob_rw_mystore_secret"\n', "");
    replace("Bearer $BLOB_TOKEN", "Bearer vercel_blob_rw_mystore_secret", [4, 6]);
    replace("`Bearer ${token}`", "'Bearer test_token_admin'");
  }
}
if (/\$(?:TOKEN|BLOB_TOKEN|CLIENT_SECRET)\b|process\.env\.\w*(?:SECRET|TOKEN)\b/.test(body)) {
  throw new Error(file + ": unreviewed credential reference remains after rewrite");
}
process.stdout.write(body);
