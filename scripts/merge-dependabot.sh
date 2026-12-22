#!/usr/bin/env bash
set -euo pipefail

repo="${GITHUB_REPOSITORY:?}"
base_ref="ref/heads/main"

is_eligible() {
  jq -e --arg repo "$repo" '
    .state == "open" and .draft == false and .merged == false and
    .user.login == "dependabot[bot]" and .user.type == "Bot" and
    .base.ref == "main" and .base.repo.full_name == $repo and
    .head.repo.full_name == $repo and (.head.ref | startswith("dependabot/")) and
    .mergeable == true
  ' >/dev/null
}

has_safe_repair() {
  local number="$1" head="$2" commits original changes
  commits=$(gh api --paginate --slurp "repos/$repo/pulls/$number/commits?per_page=100") || return 1

  # Only accept the bot's original commits followed by at most two focused
  # compatibility repairs. Other edits require manual review.
  original=$(jq -er --arg head "$head" '
    [.[][]] as $commits
    | ($commits | map(.author.login != "dependabot[bot]") | index(true) // length) as $first_repair
    | $commits[:$first_repair] as $original
    | $commits[$first_repair:] as $repairs
    | select(($original | length) > 0 and $commits[-1].sha == $head
      and ($repairs | length) <= 2
      and all($repairs[]; .commit.message | startswith("fix: Repair Dependabot CI compatibility")))
    | $original[-1].sha
  ' <<< "$commits") || return 1
  [[ "$original" == "$head" ]] && return 0

  changes=$(gh api "repos/$repo/compare/$original...$head") || return 1
  # Repair code may fix source, tests and compiler configuration. It may
  # never rewrite workflows, dependency manifests, build/test entry points,
  # or the code and fixtures that enforce the merge safety checks.
  jq -e '
    def allowed:
      test("^(apps/(cli/(main\\.ts|tsconfig\\.json)$|web/(src/|test/|tsconfig\\.json$)|browser-extension/(src/|extension/|test/|e2e/))|packages/scanner/(src/|test/|tsconfig\\.json$)|test/tsconfig\\.json$)");
    .files | length > 0 and length < 300 and all(.[];
      (.filename | allowed) and ((.previous_filename // .filename) | allowed))
  ' <<< "$changes" >/dev/null
}

pulls=$(gh api --paginate --slurp "repos/$repo/pulls?state=open&base=main&per_page=100")
numbers=$(jq -r '.[][] | select(.user.login == "dependabot[bot]") | .number' <<< "$pulls")

for number in $numbers; do
  pr=$(gh api "repos/$repo/pulls/$number")
  if ! is_eligible <<< "$pr"; then
    echo "PR #$number is not eligible or has merge conflicts."
    continue
  fi
  head=$(jq -r '.head.sha' <<< "$pr")
  branch=$(jq -r '.head.ref' <<< "$pr")
  base=$(gh api "repos/$repo/git/$base_ref" --jq '.object.sha')

  # Wait for Dependabot to rebase rather than merge a stale test result.
  behind=$(gh api "repos/$repo/compare/$base...$head" --jq '.behind_by')
  if [[ "$behind" != 0 ]]; then
    echo "PR #$number must be rebased against the current main."
    continue
  fi

  if ! has_safe_repair "$number" "$head"; then
    echo "PR #$number has unrecognized commits or repairs outside the compatibility scope; manual review required."
    continue
  fi

  # Read the latest actual PR CI run for this exact head and branch.
  runs=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$head&per_page=100")
  run=$(jq -c --arg branch "$branch" --argjson number "$number" '
    [.workflow_runs[] | select(.head_branch == $branch and
      any(.pull_requests[]; .number == $number and .base.ref == "main"))]
    | sort_by(.created_at) | last // empty
  ' <<< "$runs")
  if [[ -z "$run" ]] || ! jq -e '.status == "completed" and .conclusion == "success"' <<< "$run" >/dev/null; then
    echo "PR #$number is waiting for successful CI."
    continue
  fi
  run_id=$(jq -r '.id' <<< "$run")
  attempt=$(jq -r '.run_attempt' <<< "$run")
  jobs=$(gh api --paginate --slurp "repos/$repo/actions/runs/$run_id/attempts/$attempt/jobs?per_page=100")
  if ! jq -e '
    [.[].jobs[] | select(.conclusion == "success") | .name] as $passed
    | ["audit", "test (24)", "test (26)", "verify"] | all(. as $name | $passed | index($name) != null)
  ' <<< "$jobs" >/dev/null; then
    echo "PR #$number is missing required successful CI jobs."
    continue
  fi

  # Require every reported check to pass or be intentionally skipped, and
  # require the Cloudflare preview check itself to pass.
  if ! checks=$(gh pr checks "$number" --repo "$repo" --json name,bucket); then
    echo "PR #$number has failed or pending checks."
    continue
  fi
  if ! jq -e '
    length > 0 and all(.[]; .bucket == "pass" or .bucket == "skipping") and
    any(.[]; .name == "Workers Builds: repopeek" and .bucket == "pass")
  ' <<< "$checks" >/dev/null; then
    echo "PR #$number is waiting for all checks and a successful Cloudflare preview."
    continue
  fi
  previews=$(gh api "repos/$repo/commits/$head/check-runs?check_name=Workers%20Builds%3A%20repopeek")
  if ! jq -e '
    [.check_runs[] | select(.app.slug == "cloudflare-workers-and-pages")]
    | sort_by(.id) | last | .status == "completed" and .conclusion == "success"
  ' <<< "$previews" >/dev/null; then
    echo "PR #$number is missing a successful Cloudflare check on its current head."
    continue
  fi

  # Verify the PR and main again just before merging. GitHub also rejects
  # the merge if the head changes between this check and the merge request.
  current=$(gh api "repos/$repo/pulls/$number")
  if ! is_eligible <<< "$current" || [[ $(jq -r '.head.sha' <<< "$current") != "$head" ]] ||
    [[ $(gh api "repos/$repo/git/$base_ref" --jq '.object.sha') != "$base" ]]; then
    echo "PR #$number or main changed during verification; retry later."
    continue
  fi

  gh pr merge "$number" --repo "$repo" --merge --match-head-commit "$head" \
    --subject "chore(deps): Merge verified Dependabot update (#$number)" \
    --body "Verified npm audit, Node 24/26 CI, and Cloudflare preview before merging."
  # A GITHUB_TOKEN merge does not trigger the usual push CI. Dispatch it
  # explicitly on main so the merged result has its own verification run.
  gh workflow run ci.yml --repo "$repo" --ref main
  break
done
