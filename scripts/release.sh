#!/bin/sh
# Release `develop` to `main`: one new commit on main whose files are
# develop's files minus the paths in .release-exclude (docs, plans, logs,
# agent notes). main is never merged into, and develop never gets main's
# commits, so the removed files can't cause merge conflicts.
#
#   sh scripts/release.sh          build the release commit on main
#   sh scripts/release.sh --push   ...and push main and develop to origin
#
# Run it from a clean checkout of develop. Works with macOS sh and Git Bash.
set -eu

push=no
[ "${1:-}" = "--push" ] && push=yes

cd "$(git rev-parse --show-toplevel)"

branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$branch" != "develop" ]; then
    echo "Run this on develop (you are on $branch)." >&2
    exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
    echo "Commit or stash your changes first." >&2
    exit 1
fi

# Build main's tree in a throwaway index, so the working tree is untouched.
index=$(mktemp)
trap 'rm -f "$index"' EXIT
GIT_INDEX_FILE=$index git read-tree develop
grep -v -e '^#' -e '^[[:space:]]*$' .release-exclude | while IFS= read -r path; do
    GIT_INDEX_FILE=$index git rm -r -q --cached --ignore-unmatch -- "$path"
done
tree=$(GIT_INDEX_FILE=$index git write-tree)

# Safety checks: the user-facing files must still be there.
for need in README.md laser_overlay.py phone.html docs/images/remote-modes.png; do
    if ! git cat-file -e "$tree:$need" 2>/dev/null; then
        echo "Release tree is missing $need; check .release-exclude." >&2
        exit 1
    fi
done

if [ "$(git rev-parse 'main^{tree}')" = "$tree" ]; then
    echo "main already matches develop $(git rev-parse --short develop); nothing to release."
    exit 0
fi

message="Release develop $(git rev-parse --short develop)

$(git log -1 --format=%s develop)"
commit=$(git commit-tree "$tree" -p main -m "$message")
git update-ref refs/heads/main "$commit" "$(git rev-parse main)"
echo "main is now $(git rev-parse --short main): develop $(git rev-parse --short develop) without:"
grep -v -e '^#' -e '^[[:space:]]*$' .release-exclude | sed 's/^/  /'

if [ "$push" = yes ]; then
    git push origin main develop
else
    echo "Not pushed. To publish: git push origin main develop"
fi
