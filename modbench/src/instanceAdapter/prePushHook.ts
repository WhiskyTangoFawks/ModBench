export const PRE_PUSH_HOOK_NAME = 'pre-push';

// instance-repository.md, The repository, story 5: a clone fetches each source mod from the URL its .gitmodules names.
export const PRE_PUSH_HOOK = String.raw`#!/bin/sh
tab=$(printf '\t')
unpinned=0
refuse() {
  echo "Push refused: $1" >&2
  unpinned=1
}
url_of() {
  git config --blob "$1:.gitmodules" --null --get-regexp '^submodule\..*\.(path|url)$' 2>/dev/null | tr '\0' '\n' | PIN_PATH="$2" awk '
    NR % 2 { key = $0; next }
    key ~ /\.path$/ && $0 == ENVIRON["PIN_PATH"] { wanted = substr(key, 1, length(key) - 5) ".url" }
    key ~ /\.url$/ { urls[key] = $0 }
    END { if (wanted in urls) print urls[wanted] }'
}
scratch=
trap '[ -z "$scratch" ] || rm -rf "$scratch"' EXIT
checks=
while read -r local_ref local_sha remote_ref remote_sha; do
  case "$local_sha" in *[!0]*) ;; *) continue ;; esac
  known=
  case "$remote_sha" in *[!0]*) git cat-file -e "$remote_sha" 2>/dev/null && known=$remote_sha ;; esac
  pins=$(git -c core.quotePath=false log --format='commit %H' --raw -m -r --no-renames "$local_sha" --not $known --remotes="$1" | while IFS="$tab" read -r meta path; do
    case "$meta" in commit\ *) set -- $meta; pinning=$2 ;; :*" 160000 "*) set -- $meta; printf '%s\t%s\t%s\n' "$4" "$path" "$pinning" ;; esac
  done)
  [ -z "$pins" ] && continue
  while IFS="$tab" read -r sha path pinning; do
    if url=$(url_of "$pinning" "$path"); [ -z "$url" ]; then
      refuse "$path pins $sha, and .gitmodules names no remote for it."
    else
      checks="$checks$path$tab$url$tab$sha
"
    fi
  done <<PINS
$pins
PINS
done
checks=$(printf '%s\n' "$checks" | awk '!seen[$0]++')
groups=$(printf '%s\n' "$checks" | cut -f1,2 | awk '!seen[$0]++')
while IFS="$tab" read -r path url; do
    [ -z "$path" ] && continue
    repo=$path
    prefix=$(git -C "$path" rev-parse --show-prefix 2>/dev/null) || prefix=missing
    if [ -n "$prefix" ]; then
      if [ -z "$scratch" ]; then
        scratch=$(mktemp -d) && git init -q --bare "$scratch" || { scratch=; refuse "$path pins a commit, and no temporary repository could be made to verify it."; continue; }
      fi
      repo=$scratch
    fi
    verdict=holds
    heads=$(git -C "$repo" ls-remote --heads "$url") || verdict=unreachable
    if [ $verdict = holds ] && [ -z "$heads" ]; then verdict=lacks; fi
    if [ $verdict = holds ] && ! git -C "$repo" fetch --quiet --no-tags --no-write-fetch-head "$url" $(echo "$heads" | cut -f2); then
      verdict=unreachable
    fi
    for sha in $(printf '%s\n' "$checks" | G_PATH="$path" G_URL="$url" awk -F "$tab" '$1 == ENVIRON["G_PATH"] && $2 == ENVIRON["G_URL"] { print $3 }'); do
      case $verdict in
        unreachable) refuse "$path pins $sha, and $url could not be reached to verify it." ;;
        lacks) refuse "$path pins $sha, which $url lacks." ;;
        *)
          held=1
          for tip in $(echo "$heads" | cut -f1); do
            git -C "$repo" merge-base --is-ancestor "$sha" "$tip" 2>/dev/null && held=0 && break
          done
          [ $held = 0 ] || refuse "$path pins $sha, which $url lacks." ;;
      esac
    done
  done <<GROUPS
$groups
GROUPS
exit $unpinned
`;
