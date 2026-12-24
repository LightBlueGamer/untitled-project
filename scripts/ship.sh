#!/usr/bin/env sh
set -eu

base=master
branch="$(git branch --show-current)"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Commit or stash your changes first." >&2
    exit 1
fi

git fetch -q origin "$base"

if [ "$branch" = "$base" ]; then
    if [ "$(git rev-list --count "origin/$base..HEAD")" -eq 0 ]; then
        echo "No new commits on $base to ship." >&2
        exit 1
    fi
    name="${1:-}"
    if [ -z "$name" ]; then
        slug="$(git log -1 --format=%s | tr 'A-Z' 'a-z' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-40 | sed -E 's/-+$//')"
        name="ship/${slug:-change}-$(date +%Y%m%d%H%M%S)"
    fi
    git switch -q -c "$name"
    git branch -q -f "$base" "origin/$base"
    branch="$name"
fi

git push -q -u origin "$branch"
if [ "$(gh pr view "$branch" --json state --jq .state 2>/dev/null)" != "OPEN" ]; then
    gh pr create --fill --base "$base" --head "$branch"
fi
gh pr merge "$branch" --auto --squash
echo "Auto-merge is on: $branch merges into $base as soon as the checks pass."
