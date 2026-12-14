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
      `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
      `gh api user`,
      "gh secret set TOKEN",
      "gh repo edit --visibility public",
    ]) {
      expect(allowed(command), command).toBe(false);
    }
  });

  it("can't be fooled by a path inside a quoted body", () => {
    expect(allowed(`gh api -f body="x ${R}/pulls/1 y" -X PUT ${R}/pulls/12/merge`)).toBe(false);
    expect(allowed(`gh api -f "body=see ${R}/pulls/1" ${R}/pulls/12/comments`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12 ${R}/pulls/12/merge`)).toBe(false);
    expect(allowed(`gh api -f body="unfinished ${R}/pulls/12`)).toBe(false);
  });

  it("only lets a review comment or ask for changes, said in the command", () => {
    expect(allowed(`gh api ${R}/pulls/12/reviews`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12/reviews -f event=COMMENT -f body="Looks fine"`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12/reviews -f event=REQUEST_CHANGES -f body="Fix X"`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12/reviews --input review.json`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12/reviews -F event=@event.txt`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12/reviews -f body="no event"`)).toBe(false);
    expect(allowed(`gh api -X POST ${R}/pulls/12/reviews/55/events -f event=APPROVE`)).toBe(false);
    expect(allowed(`gh api -X POST ${R}/pulls/12/reviews/55/events`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12/reviews -f 'event=approve'`)).toBe(false);
  });

  it("fails closed on flag forms it doesn't parse", () => {
    expect(allowed(`gh api ${R}/pulls/12/reviews -fevent=APPROVE`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12/reviews -Fevent=APPROVE`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12/reviews -fevent=COMMENT -fbody=ok`)).toBe(true);
    expect(allowed(`gh api -XPUT ${R}/pulls/12/merge`)).toBe(false);
    expect(allowed(`gh api -XPATCH ${R}/pulls/12 -f state=closed`)).toBe(true);
    expect(allowed(`gh api --unknown-flag ${R}/pulls/12`)).toBe(false);
    expect(allowed(`gh api -z ${R}/pulls/12`)).toBe(false);
    expect(allowed(`gh api --paginate ${R}/pulls/12/comments`)).toBe(true);
  });

  it("anchors the search endpoints at both ends", () => {
    expect(allowed("gh api search/code -f q=parseCsv")).toBe(true);
    expect(allowed("gh api search/code/../../repos/acme/app/actions/secrets")).toBe(false);
    expect(allowed("gh api search/codes")).toBe(false);
    expect(allowed(`gh api ${R}/pulls/1/comments/../../../actions/secrets`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/1/ccr/%2e%2e/merge`)).toBe(false);
  });

  it("reads a jq filter with a pipe in it as one argument", () => {
    expect(allowed(`gh api ${R}/commits/abc/check-runs --jq '.check_runs[] | .name'`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12 --jq '.title' | gh api -X PUT ${R}/pulls/12/merge`)).toBe(false);
  });

  it("ignores output redirections", () => {
    expect(allowed(`gh api ${R}/pulls/12/ccr/review_threads 2>&1 | head`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12 > pr.json`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12/merge 2>/dev/null`)).toBe(false);
  });

  it("checks every call in a chained command", () => {
    expect(allowed(`gh api ${R}/pulls/12 && gh api -X PUT ${R}/pulls/12/merge`)).toBe(false);
    expect(allowed(`gh api ${R}/pulls/12 && gh api ${R}/pulls/12/files`)).toBe(true);
  });

  it("refuses endpoints and flags the shell would expand", () => {
    for (const command of [
      `X=../../../actions/secrets; gh api ${R}/pulls/1/comments/$X`,
      `X=..; gh api ${R}/pulls/1/comments/\${X}/secrets`,
      `gh api "${R}/pulls/1/comments/$X"`,
      `gh api ${R}/pulls/1/comments/$(echo ..)`,
      "gh api " + R + "/pulls/1/comments/`echo ..`",
      `gh api ${R}/pulls/1/ccr/*`,
      `gh api ${R}/pulls/1/comments/~`,
      `gh api ${R}/pulls/1 $FLAGS`,
      `gh api -X "$M" ${R}/pulls/1`,
      `gh api ${R}/pulls/1/reviews -f event="$E"`,
      `gh api ${R}/pulls/1/reviews -f "$N=APPROVE"`,
    ]) {
      expect(allowed(command), command).toBe(false);
    }
  });

  it("lets a quoted body use the shell, and single quotes stay literal", () => {
    expect(allowed(`gh api ${R}/issues/12/comments -f body="$(cat notes.md)"`)).toBe(true);
    expect(allowed(`gh api ${R}/pulls/12/comments --jq '.[] | {id, body}'`)).toBe(true);
    expect(allowed(`gh api '${R}/pulls/12/comments/$X'`)).toBe(true);
  });

  describe("GraphQL", () => {
    const q = (query: string) => `gh api graphql -f query='${query}'`;
    const resolve = `resolveReviewThread(input: {threadId: "PRRT_1"}) { thread { isResolved } }`;
    const merge = `mergePullRequest(input: {pullRequestId: "PR_1"}) { clientMutationId }`;

    it("lets reads and resolving or reopening review threads through", () => {
      for (const command of [
        q(`{ viewer { login } }`),
        q(`query { repository(owner: "acme", name: "app") { pullRequest(number: 12) { reviewThreads(first: 50) { nodes { id isResolved } } } } }`),
        q(`mutation { ${resolve} }`),
        q(`mutation($id: ID!) { a: resolveReviewThread(input: {threadId: $id}) { thread { id } } b: unresolveReviewThread(input: {threadId: "PRRT_2"}) { thread { id } } }`) + " -f id=PRRT_1",
      ]) {
        expect(allowed(command), command).toBe(true);
      }
    });

    it("refuses every other mutation, however it is dressed up", () => {
      for (const command of [
        q(`mutation { ${merge} }`),
        q(`mutation { ${resolve} ${merge} }`),
        q(`mutation { a: ${merge} }`),
        q(`mutation { ...F } fragment F on Mutation { ${merge} }`),
        // A brace inside a string can't close the mutation early.
        q(`mutation { resolveReviewThread(input: {threadId: "}"}) { thread { id } } ${merge} }`),
        q(`# resolveReviewThread\nmutation { ${merge} }`),
        // A block-string quote inside a comment is part of the comment, so it can't hide the
        // lines between two of them (#171).
        q(`# """\nmutation { ${merge} }\n# """`),
        q(`# "\nmutation { ${merge} }\n# "`),
        // A comment mark inside a string is part of the string.
        q(`mutation { resolveReviewThread(input: {threadId: "#"}) { thread { id } } ${merge} }`),
        q(`mutation { resolveReviewThread(input: {threadId: """ # """}) { thread { id } } ${merge} }`),
        q(`mutation { resolveReviewThread(input: {threadId: """ \\""" } """}) { thread { id } } ${merge} }`),
        q(`mutation { addPullRequestReview(input: {pullRequestId: "PR_1", event: APPROVE}) { clientMutationId } }`),
        q(`subscription { x }`),
      ]) {
        expect(allowed(command), command).toBe(false);
      }
    });

    it("refuses a query the hook can't see in full", () => {
      for (const command of [
        "gh api graphql -F query=@mutation.graphql",
        `gh api graphql -f query="$Q"`,
        `${q("{ viewer { login } }")} -f query='mutation { ${merge} }'`,
        "gh api graphql",
        q(`mutation { ${resolve} `),
        // A string left open can't be read, so nothing after it is trusted.
        q(`mutation { resolveReviewThread(input: {threadId: """x}) { thread { id } } }`),
        q(`mutation { resolveReviewThread(input: {threadId: "x\n"}) { thread { id } } }`),
      ]) {
        expect(allowed(command), command).toBe(false);
      }
    });
  });

  it("keeps its other rules", () => {
    expect(allowed("git push origin main")).toBe(false);
    expect(allowed("gh pr merge 12")).toBe(false);
    expect(allowed("git push -u origin feature")).toBe(true);
  });
});
