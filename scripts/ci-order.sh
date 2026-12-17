#!/usr/bin/env bash
# Runs the checks of .github/workflows/checks.yml, in the same order, in a
# clean copy of the working tree: no node_modules, no dist, no .git of the
# repository. It catches what passes locally only because of local state: a
# dist/ a test imports before the build, a variable a snapshot reads.
#
#   scripts/ci-order.sh [copy folder]
#
# The copy holds every tracked and untracked (not ignored) file, uncommitted
# changes included, so a part can be checked before it is committed. The
# folder must be outside any git repository, and absent, empty or an earlier
# copy (which is replaced: the marker `.ci-order` and its own throwaway
# repository); by default it is a new temporary folder. It gets a
# throwaway git repository with one commit, as a CI checkout has one
# (test/history.integration.test.ts reads HEAD). Then: npm ci, typecheck,
# build, npm test, the fixture suite, and the history and leak canary tests
# again under simulated GitHub Actions variables. With CI_ORDER_COPY_ONLY=1
# it stops once the copy is made.
#
# Never runs anything in the repository itself. Needs GNU coreutils (Linux)
# and Chromium installed (npx playwright install chromium), as in CI.
set -euo pipefail

REPO="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
DEST="$(realpath -m "${1:-$(mktemp -d "${TMPDIR:-/tmp}/loupe-ci-order.XXXXXX")}")"

case "$DEST/" in
  "$REPO/"*) echo "ci-order: refusing: $DEST is inside the repository" >&2; exit 1 ;;
esac
case "$REPO/" in
  "$DEST/"*) echo "ci-order: refusing: $DEST contains the repository" >&2; exit 1 ;;
esac

# An earlier copy: the marker, and at its root the throwaway repository made below, with its one commit.
earlier_copy() {
  [ -e "$1/.ci-order" ] &&
    [ "$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" = "$1" ] &&
    [ "$(git -C "$1" -c log.showSignature=false log --format=%s 2>/dev/null)" = "ci-order copy" ]
}

# Before anything is removed: the copy must be outside every git repository. An earlier copy is a repository
# itself: its parent is checked instead.
ancestor="$DEST"
if earlier_copy "$DEST"; then ancestor="$(dirname "$DEST")"; fi
while [ ! -d "$ancestor" ]; do ancestor="$(dirname "$ancestor")"; done
if git -C "$ancestor" rev-parse --show-toplevel >/dev/null 2>&1; then
  echo "ci-order: refusing: $DEST is inside a git repository ($(git -C "$ancestor" rev-parse --show-toplevel))" >&2
  exit 1
fi
# ...and a folder this script made, or an empty one.
if [ -d "$DEST" ] && [ -n "$(ls -A "$DEST")" ] && [ ! -e "$DEST/.ci-order" ]; then
  echo "ci-order: refusing: $DEST is not empty and was not made by ci-order" >&2
  exit 1
fi

echo "== copy of $REPO into $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
touch "$DEST/.ci-order"
# The working tree as it is: a tracked file deleted or renamed, not staged yet, is still listed by
# `git ls-files -c`, and is left out.
(cd "$REPO" && git ls-files -co --exclude-standard -z | grep -zv -E '^(node_modules|dist)/' \
  | while IFS= read -r -d '' file; do if [ -e "$file" ]; then printf '%s\0' "$file"; fi; done \
  | xargs -0 cp --parents -t "$DEST")

cd "$DEST"
test ! -e node_modules && test ! -e dist
git init -q
git add -A
# Nothing from the user's git config: identity on the command, no signing, no hooks.
git -c user.name=ci-order -c user.email=ci-order@localhost -c commit.gpgsign=false -c core.hooksPath=/dev/null \
  commit -q -m "ci-order copy"
test "$(git rev-parse --show-toplevel)" = "$DEST"
# CI_ORDER_COPY_ONLY=1: stop here, the copy made (test/ci-order.test.ts checks the folder guards this way).
if [ "${CI_ORDER_COPY_ONLY:-}" = 1 ]; then echo "== ci-order: copy only"; exit 0; fi

start=$(date +%s)
echo "== npm ci"
npm ci --no-audit --no-fund
rm -rf dist
echo "== typecheck"
npm run typecheck
echo "== build"
npm run build
echo "== test"
npm test
echo "== fixtures"
npm run fixtures

echo "== history and leak canary under simulated GitHub Actions"
env CI=true GITHUB_ACTIONS=true \
  GITHUB_RUN_ID=12345678 GITHUB_RUN_ATTEMPT=1 \
  GITHUB_SHA="$(git rev-parse HEAD)" GITHUB_REF_NAME=feat/ci-order GITHUB_HEAD_REF= \
  GITHUB_REPOSITORY=qartisan/playwright-loupe GITHUB_SERVER_URL=https://github.com \
  npx vitest run test/history test/leak.integration.test.ts

echo "== ci-order: all checks passed in $(( $(date +%s) - start )) s, Node $(node -v), $(npx playwright --version)"
