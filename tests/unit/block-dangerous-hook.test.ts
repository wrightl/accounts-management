import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HOOK = join(__dirname, "../../.claude/hooks/block-dangerous.mjs");

/** Run the hook on a Bash command as Claude Code does; true when it lets the command through. */
function allowed(command: string): boolean {
  const run = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_input: { command } }),
    encoding: "utf8",
  });
  return run.status === 0;
}

const R = "repos/acme/app";

describe("the block-dangerous hook and the GitHub API", () => {
  it("lets pull request work and search through", () => {
    for (const command of [
      `gh api ${R}/pulls -f title="Add X" -f head=feature -f base=main -F body=@pr.md`,
      `gh api -X PATCH ${R}/pulls/12 -f body="Updated"`,
      `gh api ${R}/pulls/12/comments`,
      `gh api ${R}/pulls/12/reviews`,
      `gh api -X POST ${R}/pulls/12/comments/99/replies -f body="Done"`,
      `gh api ${R}/pulls/12/ccr/review_threads`,
      `gh api -X POST ${R}/pulls/12/ccr/comments/99/resolve`,
      `gh api ${R}/issues/12/comments -f body="Thanks"`,
      `gh api ${R}/commits/abc123/check-runs`,
      `gh api ${R}/actions/runs/5/jobs`,
      `gh api ${R}/actions/jobs/7/logs`,
      `gh api -X GET search/code -f q='repo:acme/app parseCsv' --paginate`,
    ]) {
      expect(allowed(command), command).toBe(true);
    }
  });

  it("still blocks merging, approving, deleting and settings", () => {
    for (const command of [
      `gh api -X PUT ${R}/pulls/12/merge`,
      `gh api -X PUT ${R}/pulls/12/ccr/auto_merge`,
      `gh api ${R}/pulls/12/reviews -f event=APPROVE`,
      `gh api -X DELETE ${R}/issues/comments/5`,
      `gh api ${R}/actions/secrets`,
      `gh api -X PUT ${R}/branches/main/protection`,
      `gh api -X PATCH ${R} -f default_branch=dev`,
      `gh api ${R}/hooks`,
      `gh api graphql -f query='{ viewer { login } }'`,
      `gh api user`,
      "gh secret set TOKEN",
      "gh repo edit --visibility public",
    ]) {
      expect(allowed(command), command).toBe(false);
    }
  });

  it("checks every call in a chained command", () => {
    expect(allowed(`gh api ${R}/pulls/12 && gh api -X PUT ${R}/pulls/12/merge`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12 && gh api ${R}/pulls/12/files`)).toBe(true);
  });

  it("keeps its other rules", () => {
    expect(allowed("git push origin main")).toBe(false);
    expect(allowed("gh pr merge 12")).toBe(false);
    expect(allowed("git push -u origin feature")).toBe(true);
  });
});
