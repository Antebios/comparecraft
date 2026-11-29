#!/bin/sh
# Creates sample files, folders and Git repositories for trying the CompareCraft VS Code extension
# wherever VS Code runs it: on this computer, over Remote-SSH, in WSL, in a dev container, or in
# Restricted Mode. Plain POSIX sh (dash, busybox ash, bash, zsh, macOS sh) with standard tools;
# Git is optional.
#
#   sh create-test-folders.sh [--force] [--no-git] [DIRECTORY]
#
# DIRECTORY defaults to ~/comparecraft-test; open it in VS Code and follow its README.md. --force
# replaces a folder this script created earlier and never deletes anything else.
set -eu

MARKER=.comparecraft-test-folders
# Fixed modification times ([[CC]YY]MMDDhhmm) give folder comparisons the same results everywhere.
T0=202401151200
T1=202402151200
T2=202403151200
T3=202404151200

usage() {
  cat <<'EOF'
Usage: sh create-test-folders.sh [--force] [--no-git] [DIRECTORY]

Creates sample files, folders and Git repositories for trying the CompareCraft
VS Code extension. Open DIRECTORY in VS Code and follow its README.md.

  DIRECTORY   where to create them (default: ~/comparecraft-test)
  --force     replace DIRECTORY if this script created it earlier
  --no-git    leave out the Git repositories
  -h, --help  show this help
EOF
}

die() {
  printf 'create-test-folders: %s\n' "$*" >&2
  exit 1
}

# put FILE TIME LINE...: writes the lines to FILE, creating its folder, and sets its modification time.
put() {
  case $1 in */*) mkdir -p "${1%/*}" ;; esac
  put_file=$1 put_time=$2
  shift 2
  printf '%s\n' "$@" > "$put_file"
  touch -t "$put_time" "$put_file"
}

# bytes FIRST LAST: writes the bytes FIRST..LAST (0-255).
bytes() {
  byte=$1
  while [ "$byte" -le "$2" ]; do
    # shellcheck disable=SC2059 # the format is an octal escape
    printf "\\$((byte / 64))$((byte / 8 % 8))$((byte % 8))"
    byte=$((byte + 1))
  done
}

# 64x48 PNG pictures: the right one has the green rectangle moved and a red square added.
png_left() {
  printf '\211\120\116\107\015\012\032\012\000\000\000\015\111\110\104\122\000\000\000\100\000\000\000\060\010\002\000\000'
  printf '\000\056\051\353\110\000\000\000\140\111\104\101\124\170\332\355\331\073\015\300\040\000\105\121\104\041\240\122'
  printf '\272\340\013\061\325\323\245\143\027\014\260\220\100\302\347\044\327\300\031\137\136\170\277\177\351\002\000\000'
  printf '\000\000\300\020\100\114\117\227\000\000\000\000\000\000\152\135\371\156\012\000\000\000\000\000\000\000\000\000'
  printf '\000\140\037\200\105\006\000\000\000\060\067\300\103\003\000\000\000\160\004\240\000\246\206\070\245\163\135\044'
  printf '\224\000\000\000\000\111\105\116\104\256\102\140\202'
}

png_right() {
  printf '\211\120\116\107\015\012\032\012\000\000\000\015\111\110\104\122\000\000\000\100\000\000\000\060\010\002\000\000'
  printf '\000\056\051\353\110\000\000\000\150\111\104\101\124\170\332\355\331\253\015\200\060\000\105\321\316\104\220\010'
  printf '\106\301\260\027\303\060\101\007\301\040\061\125\165\230\046\174\322\366\044\167\201\043\137\136\070\316\253\352'
  printf '\002\000\000\000\000\300\053\200\161\335\037\011\000\000\000\000\000\040\067\157\113\121\000\000\000\000\000\000'
  printf '\000\000\000\000\000\355\000\054\262\172\000\161\032\156\003\000\000\350\007\360\157\000\076\062\000\000\200\217'
  printf '\112\134\267\321\226\132\051\141\353\000\000\000\000\111\105\116\104\256\102\140\202'
}

# UTF-16 LE text with byte order marks and CRLF line endings.
utf16_left() {
  printf '\377\376\125\000\124\000\106\000\055\000\061\000\066\000\040\000\114\000\105\000\040\000\164\000\145\000\170\000'
  printf '\164\000\040\000\167\000\151\000\164\000\150\000\040\000\141\000\040\000\142\000\171\000\164\000\145\000\040\000'
  printf '\157\000\162\000\144\000\145\000\162\000\040\000\155\000\141\000\162\000\153\000\040\000\141\000\156\000\144\000'
  printf '\040\000\103\000\122\000\114\000\106\000\040\000\154\000\151\000\156\000\145\000\040\000\145\000\156\000\144\000'
  printf '\151\000\156\000\147\000\163\000\015\000\012\000\107\000\162\000\374\000\337\000\145\000\040\000\141\000\165\000'
  printf '\163\000\040\000\113\000\366\000\154\000\156\000\040\000\024\040\040\000\026\116\114\165\015\000\012\000\124\000'
  printf '\150\000\151\000\163\000\040\000\154\000\151\000\156\000\145\000\040\000\151\000\163\000\040\000\164\000\150\000'
  printf '\145\000\040\000\163\000\141\000\155\000\145\000\040\000\157\000\156\000\040\000\142\000\157\000\164\000\150\000'
  printf '\040\000\163\000\151\000\144\000\145\000\163\000\015\000\012\000'
}

utf16_right() {
  printf '\377\376\125\000\124\000\106\000\055\000\061\000\066\000\040\000\114\000\105\000\040\000\164\000\145\000\170\000'
  printf '\164\000\040\000\167\000\151\000\164\000\150\000\040\000\141\000\040\000\142\000\171\000\164\000\145\000\040\000'
  printf '\157\000\162\000\144\000\145\000\162\000\040\000\155\000\141\000\162\000\153\000\040\000\141\000\156\000\144\000'
  printf '\040\000\103\000\122\000\114\000\106\000\040\000\154\000\151\000\156\000\145\000\040\000\145\000\156\000\144\000'
  printf '\151\000\156\000\147\000\163\000\015\000\012\000\107\000\162\000\374\000\337\000\145\000\040\000\141\000\165\000'
  printf '\163\000\040\000\102\000\145\000\162\000\154\000\151\000\156\000\040\000\024\040\040\000\026\116\114\165\015\000'
  printf '\012\000\124\000\150\000\151\000\163\000\040\000\154\000\151\000\156\000\145\000\040\000\151\000\163\000\040\000'
  printf '\164\000\150\000\145\000\040\000\163\000\141\000\155\000\145\000\040\000\157\000\156\000\040\000\142\000\157\000'
  printf '\164\000\150\000\040\000\163\000\151\000\144\000\145\000\163\000\015\000\012\000\101\000\144\000\144\000\145\000'
  printf '\144\000\040\000\157\000\156\000\040\000\164\000\150\000\145\000\040\000\162\000\151\000\147\000\150\000\164\000'
  printf '\015\000\012\000'
}

table_left() {
  cat <<'EOF'
id,name,city,score
1,Ann,Oslo,10
2,Bob,Lima,20
3,"Smith, Jr.",Paris,30
4,Dee,Rome,40
5,Eve,Kyiv,50
EOF
}

table_right() {
  cat <<'EOF'
id,name,city,score
5,Eve,Kyiv,55
4,Dee,Rome,40
3,"Smith, Jr.",Lyon,30
1,Ann,Oslo,10
6,Fay,Oslo,60
EOF
}

# File pairs for the text, table, hex, picture and patch views.
make_files() (
  mkdir -p "$1"
  cd "$1"

  cat > text-left.txt <<'EOF'
CompareCraft text comparison
============================

Unchanged line 1.
This line is changed on the right.
Unchanged line 2.
This line exists only on the left.
Unchanged line 3.

Edit either side and save with Ctrl+S: VS Code saves the file.
EOF
  cat > text-right.txt <<'EOF'
CompareCraft text comparison
============================

Unchanged line 1.
This line was CHANGED on the right side.
Unchanged line 2.
Unchanged line 3.
This line exists only on the right.

Edit either side and save with Ctrl+S: VS Code saves the file.
EOF

  tab=$(printf '\t')
  printf '%s\n' "Above the last line, only whitespace, letter case and blank lines differ:" \
    "the default comparison rules treat those differences as unimportant." "" \
    "    indented line" "trailing blanks   " "two  spaces  between  words" "Mixed Case Words" "" \
    "Important change: apples" > whitespace-left.txt
  printf '%s\n' "Above the last line, only whitespace, letter case and blank lines differ:" \
    "the default comparison rules treat those differences as unimportant." \
    "${tab}indented line" "trailing blanks" "two spaces between words" "mixed case words" "" "" \
    "Important change: oranges" > whitespace-right.txt

  printf '%s\r\n' "Line endings: the left file uses CRLF (Windows), the right file LF." \
    "Saving keeps each file's line endings." "This line is changed on the right." > crlf-left.txt
  printf '%s\n' "Line endings: the left file uses CRLF (Windows), the right file LF." \
    "Saving keeps each file's line endings." "This line was changed on the right." > crlf-right.txt

  left='' right='' n=1
  while [ "$n" -le 60 ]; do
    left="$left word$n"
    if [ "$n" -eq 30 ]; then right="$right CHANGED"; else right="$right word$n"; fi
    n=$((n + 1))
  done
  printf '%s\n' "Long lines: switch word wrap with the Wrap button or Alt+Z." "First:$left" "Second:$left" \
    "Short line." > long-lines-left.txt
  printf '%s\n' "Long lines: switch word wrap with the Wrap button or Alt+Z." "First:$right" "Second:$left" \
    "Short line." > long-lines-right.txt

  cat > unicode-left.txt <<'EOF'
Unicode text (UTF-8)
Accents: café, naïve, Ærøskøbing, Straße
Greek: Καλημέρα κόσμε
Cyrillic: Привет, мир
CJK: 你好，世界 / こんにちは世界 / 안녕하세요 세계
Emoji: 👍 🎉 🚀 👩‍💻
Right to left: שלום עולם / مرحبا بالعالم
EOF
  cat > unicode-right.txt <<'EOF'
Unicode text (UTF-8)
Accents: café, naïve, Ærøskøbing, Strasse
Greek: Καλημέρα κόσμε
Cyrillic: Привет, весь мир
CJK: 你好，世界 / こんばんは世界 / 안녕하세요 세계
Emoji: 👍 🎉 🚢 👩‍💻
Right to left: שלום עולם / مرحبا بالعالم
EOF
  # e followed by U+0301 COMBINING ACUTE ACCENT
  printf 'Combining marks: e\314\201 is e followed by U+0301\n' | tee -a unicode-left.txt >> unicode-right.txt

  { printf '\357\273\277'; printf '%s\n' "Only the left file starts with a UTF-8 byte order mark (BOM)." "Grüße, 世界"; } \
    > utf8-bom-left.txt
  printf '%s\n' "Only the left file starts with a UTF-8 byte order mark (BOM)." "Grüße, 世界" > utf8-bom-right.txt
  utf16_left > utf16-left.txt
  utf16_right > utf16-right.txt

  n=1
  while [ "$n" -le 5000 ]; do
    line="Line $n: the quick brown fox jumps over the lazy dog."
    printf '%s\n' "$line" >&3
    case $n in
      1000) printf '%s\n' "Line $n: the quick brown fox JUMPED over the lazy dog." >&4 ;;
      2500) ;;
      4000) printf '%s\n' "$line" "Inserted after line 4000." >&4 ;;
      *) printf '%s\n' "$line" >&4 ;;
    esac
    n=$((n + 1))
  done 3> large-left.txt 4> large-right.txt

  printf '%s\n' "These two files are identical." > identical-left.txt
  cp identical-left.txt identical-right.txt

  table_left > table-left.csv
  table_right > table-right.csv
  printf 'sku\tproduct\tprice\nA-1\tPencil\t0.50\nA-2\tEraser\t0.75\nA-3\tRuler\t1.20\n' > table-left.tsv
  printf 'sku\tproduct\tprice\nA-1\tPencil\t0.55\nA-3\tRuler\t1.20\nA-4\tSharpener\t2.00\n' > table-right.tsv

  bytes 0 255 > binary-left.bin
  { bytes 0 127; printf '\336\255\276\357'; bytes 128 199; printf '\000'; bytes 201 255; } > binary-right.bin

  png_left > picture-left.png
  png_right > picture-right.png

  cat > fix-left.patch <<'EOF'
--- a/greeting.txt
+++ b/greeting.txt
@@ -1,3 +1,3 @@
 Hello,
-world
+World
 Goodbye.
EOF
  cat > fix-right.patch <<'EOF'
--- a/greeting.txt
+++ b/greeting.txt
@@ -1,3 +1,4 @@
 Hello,
-world
+wonderful World
 Goodbye.
+See you soon.
EOF
)

# folders/left and folders/right: an item for each kind of folder comparison result.
make_folders() (
  mkdir -p "$1"
  cd "$1"
  for side in left right; do
    put "$side/.gitignore" "$T0" "# Left out while Respect .gitignore files is on (Session Settings)" "*.log" "build/"
    put "$side/.hidden-settings" "$T0" "A dot-prefixed file"
    put "$side/same.txt" "$T0" "Identical on both sides, with the same modification time."
    put "$side/src/lib/util.txt" "$T0" "Identical nested file."
    put "$side/src/lib/deep/nested/file.txt" "$T0" "Identical deeply nested file."
    mkdir -p "$side/bulk"
    n=1
    while [ "$n" -le 200 ]; do
      case $n in ?) id=00$n ;; ??) id=0$n ;; *) id=$n ;; esac
      printf 'Item %s\n' "$id" > "$side/bulk/item-$id.txt"
      n=$((n + 1))
    done
  done
  printf 'Item 050, changed on the right\n' > right/bulk/item-050.txt
  rm right/bulk/item-150.txt
  printf 'Item 201\n' > right/bulk/item-201.txt
  touch -t "$T0" left/bulk/* right/bulk/*

  put left/different.txt "$T1" "Version 1"
  put right/different.txt "$T2" "Version 2, changed on the right"
  put left/newer-left.txt "$T3" "Changed on the left, which is newer"
  put right/newer-left.txt "$T1" "Older version"
  put left/same-size.txt "$T0" "abc"
  put right/same-size.txt "$T0" "abd"
  put left/touched.txt "$T0" "Same content, different modification times"
  put right/touched.txt "$T3" "Same content, different modification times"
  put left/only-left.txt "$T0" "Only on the left"
  put right/only-right.txt "$T0" "Only on the right"
  mkdir -p left/empty-folder
  put left/ReadMe.txt "$T0" "Names differ only in letter case (left)"
  put right/readme.txt "$T0" "Names differ only in letter case (right)"
  put left/old-folder/moved.txt "$T0" "Moved: new-folder/moved.txt on the right has the same content."
  put right/new-folder/moved.txt "$T0" "Moved: new-folder/moved.txt on the right has the same content."
  put left/docs/guide.md "$T0" "# Guide" "Moved and renamed: archive/guide-renamed.md on the right has the same content."
  put right/archive/guide-renamed.md "$T0" "# Guide" \
    "Moved and renamed: archive/guide-renamed.md on the right has the same content."
  put left/src/app/main.txt "$T1" "print('hello')"
  put right/src/app/main.txt "$T2" "print('hello, world')"
  put left/debug.log "$T0" "Ignored by .gitignore (left)"
  put right/debug.log "$T2" "Ignored by .gitignore (right, different)"
  put left/build/output.txt "$T0" "In a folder ignored by .gitignore, left only"
  table_left > left/data.csv
  table_right > right/data.csv
  png_left > left/logo.png
  png_right > right/logo.png
  touch -t "$T1" left/data.csv left/logo.png
  touch -t "$T2" right/data.csv right/logo.png
)

# git_in REPOSITORY ARGUMENT...: runs Git there with a fixed identity and without the user's commit
# signing, hooks or line-ending conversion.
git_in() (
  repository=$1
  shift
  exec git -C "$repository" -c user.name="CompareCraft Test" -c user.email=test@example.invalid \
    -c commit.gpgsign=false -c tag.gpgsign=false -c core.hooksPath=/dev/null -c core.autocrlf=false \
    -c merge.ff=true "$@"
)

# commit REPOSITORY DATE MESSAGE: commits all changes at DATE.
commit() (
  GIT_AUTHOR_DATE=$2 GIT_COMMITTER_DATE=$2
  export GIT_AUTHOR_DATE GIT_COMMITTER_DATE
  git_in "$1" add -A
  git_in "$1" commit -q -m "$3"
)

new_repository() {
  mkdir -p "$1"
  git_in "$1" init -q
  git_in "$1" symbolic-ref HEAD refs/heads/main
}

# History, a staged change and working-tree changes.
make_git_changes() (
  new_repository "$1"
  cd "$1"
  printf '%s\n' "History, version 1" > history.txt
  printf '%s\n' "Committed line." "This line is changed in the working tree." > tracked.txt
  printf '%s\n' "staged.txt, version 1 (HEAD)" > staged.txt
  printf '%s\n' "This file is deleted in the working tree." > removed.txt
  commit . "2024-01-15 12:00:00 +0000" "Add the sample files"
  for version in 2 3 4; do
    printf '%s\n' "History, version $version" > history.txt
    commit . "2024-0$version-15 12:00:00 +0000" "History, version $version"
  done
  printf '%s\n' "Committed line." "This line was CHANGED in the working tree." "Added in the working tree." > tracked.txt
  printf '%s\n' "staged.txt, version 2 (index)" > staged.txt
  git_in . add staged.txt
  printf '%s\n' "staged.txt, version 3 (working tree)" > staged.txt
  printf '%s\n' "A new file, staged but not committed." > added.txt
  git_in . add added.txt
  rm removed.txt
)

# Stopped in a merge with a content conflict and a modify/delete conflict.
make_git_merge() (
  new_repository "$1"
  cd "$1"
  printf '%s\n' "Line 1" "Line 2, the common version" "Line 3" > conflict.txt
  printf '%s\n' "Changed on main, deleted on the feature branch." > deleted-on-feature.txt
  printf '%s\n' "This file merges without conflicts." > clean.txt
  commit . "2024-01-15 12:00:00 +0000" "Base"
  git_in . checkout -q -b feature
  printf '%s\n' "Line 1" "Line 2, changed on the feature branch" "Line 3" > conflict.txt
  printf '%s\n' "This file merges without conflicts." "Added on the feature branch." > clean.txt
  rm deleted-on-feature.txt
  commit . "2024-02-15 12:00:00 +0000" "Feature changes"
  git_in . checkout -q main
  printf '%s\n' "Line 1" "Line 2, changed on main" "Line 3" > conflict.txt
  printf '%s\n' "Changed on main, deleted on the feature branch." "Changed on main." > deleted-on-feature.txt
  commit . "2024-03-15 12:00:00 +0000" "Main changes"
  # Stops with conflicts, as intended.
  git_in . merge --no-edit feature > /dev/null 2>&1 || true
  [ -n "$(git_in . ls-files -u)" ] || die "the merge in $1 didn't stop with conflicts"
)

# Stopped in a rebase with a conflict.
make_git_rebase() (
  new_repository "$1"
  cd "$1"
  printf '%s\n' "Chapter 1" "The hero leaves home." "Chapter 2" > story.txt
  commit . "2024-01-15 12:00:00 +0000" "Start the story"
  git_in . checkout -q -b topic
  printf '%s\n' "Chapter 1" "The hero leaves home at dawn." "Chapter 2" > story.txt
  commit . "2024-02-15 12:00:00 +0000" "Leave at dawn"
  git_in . checkout -q main
  printf '%s\n' "Chapter 1" "The hero leaves home in the rain." "Chapter 2" > story.txt
  commit . "2024-03-15 12:00:00 +0000" "Leave in the rain"
  git_in . checkout -q topic
  # Stops with a conflict, as intended.
  git_in . rebase main > /dev/null 2>&1 || true
  [ -n "$(git_in . ls-files -u)" ] || die "the rebase in $1 didn't stop with a conflict"
)

# This computer's VS Code target platform, as in the names of the extension's platform packages.
target_platform() {
  case $(uname -m) in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    armv7l | armv8l | armhf) arch=armhf ;;
    *) arch=$(uname -m) ;;
  esac
  case $(uname -s) in
    Linux)
      if [ -f /etc/alpine-release ] || { ldd --version 2>&1 | grep -qi musl; }; then
        echo "alpine-$arch"
      else
        echo "linux-$arch"
      fi
      ;;
    Darwin) echo "darwin-$arch" ;;
    *) echo "$(uname -s)-$arch" ;;
  esac
}

package_for() {
  case $1 in
    linux-x64 | linux-arm64 | alpine-x64 | alpine-arm64 | darwin-x64 | darwin-arm64)
      echo "comparecraft-<version>-$1.vsix"
      ;;
    *)
      echo "comparecraft-<version>.vsix (there's no helper for $1, so files compare with the WebAssembly" \
        "engine and folder comparisons aren't available)"
      ;;
  esac
}

environment() {
  if [ -n "${REMOTE_CONTAINERS:-}" ] || [ -n "${CODESPACES:-}" ] || [ -f /.dockerenv ] || [ -f /run/.containerenv ]; then
    echo "a container"
  elif [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2> /dev/null; then
    echo "WSL"
  elif [ -n "${SSH_CONNECTION:-}" ]; then
    echo "an SSH session"
  else
    echo "a local session"
  fi
}

# write_readme DIRECTORY PLATFORM GIT_STATUS
# shellcheck disable=SC2016 # Markdown code spans
write_readme() {
  printf '# CompareCraft test folders\n\n'
  printf 'Created by `create-test-folders.sh` on %s in `%s`, on %s %s (%s).\n' \
    "$(date '+%Y-%m-%d %H:%M')" "$1" "$(uname -s)" "$(uname -m)" "$(environment)"
  printf 'The extension package for this computer is `%s`.\n' "$(package_for "$2")"
  printf 'To start over, run `sh create-test-folders.sh --force "%s"`.\n\n' "$1"
  cat <<'EOF'
Open this folder in VS Code (**File > Open Folder...**) in the window you want to test: local,
Remote-SSH, WSL, Dev Containers or Restricted Mode.

## Check the environment

- Run **CompareCraft: Check Embedded Backend** from the Command Palette. It names the engine that
  compares (the helper bundled with the extension, the desktop app's or a configured one, or the
  WebAssembly engine) and the environment, for example "a window connected to an SSH host".
- In a remote window (SSH, WSL, Dev Containers), comparisons run on the remote computer, the
  desktop-app commands are hidden, and **Show in File Manager** in a CompareCraft tab becomes
  **Reveal in Explorer View**.
- For Restricted Mode, run **Workspaces: Manage Workspace Trust** and choose **Don't Trust**.
  Comparisons open read-only with a note, Git and desktop-app commands are hidden, and folder
  comparisons still work but can't copy. Trust the folder again and open tabs can save and copy.

## File pairs: `files/`

Select both files of a pair, right-click, and choose **CompareCraft > Compare Selected...**.

| Files | What to look at |
| --- | --- |
| `text-*.txt` | Changed, added and removed lines; edit a side and save with Ctrl+S |
| `whitespace-*.txt` | Whitespace, letter case and blank lines differ (unimportant), plus one real change |
| `crlf-*.txt` | CRLF on the left, LF on the right; saving keeps each file's line endings |
| `long-lines-*.txt` | Word wrap: the **Wrap** button or Alt+Z |
| `unicode-*.txt` | Accents, Greek, Cyrillic, CJK, emoji, right-to-left text, combining marks |
| `utf8-bom-*.txt` | The same text; only the left file has a UTF-8 byte order mark |
| `utf16-*.txt` | UTF-16 LE with byte order marks and CRLF line endings |
| `large-*.txt` | 5,000 lines with a changed, a deleted and an inserted line |
| `identical-*.txt` | No differences |
| `table-*.csv`, `table-*.tsv` | Table view: rows matched by the first column, reordered rows, a quoted comma |
| `binary-*.bin` | Hex view: four inserted bytes and one changed byte |
| `picture-*.png` | Picture view: a moved rectangle and an added square |
| `fix-*.patch` | Text comparison; right-click a side and choose **Text Patch** for the patch view |

## Folder comparison: `folders/left` and `folders/right`

Select both folders and choose **CompareCraft > Compare Selected...**. With the default options
(Timestamp & size, **Respect .gitignore files**, moved and renamed files detected):

| Item | Expected |
| --- | --- |
| `same.txt`, `.gitignore`, `.hidden-settings`, `src/lib/` | Same |
| `different.txt`, `src/app/main.txt`, `data.csv`, `logo.png` | Different, newer on the right |
| `newer-left.txt` | Different, newer on the left |
| `same-size.txt` | Same: equal size and time. Choose the **Binary** preset to see that the content differs |
| `touched.txt` | Different: the times differ. The **Binary** preset shows the same content |
| `only-left.txt`, `empty-folder/`, `only-right.txt` | Only on one side |
| `old-folder/moved.txt`, `new-folder/moved.txt` | Moved (⇌) |
| `docs/guide.md`, `archive/guide-renamed.md` | Moved and renamed (⇌) |
| `ReadMe.txt`, `readme.txt` | Only on one side each; one changed item when **Compare filename case** (Session Settings) is off, the default on Windows and macOS |
| `debug.log`, `build/` | Left out by `.gitignore`; turn off **Respect .gitignore files** (Session Settings) to see them |
| `bulk/` | 200 files: one changed, one only on each side |

Open a file row (double-click) for its comparison: text, table (`data.csv`) or picture
(`logo.png`). After you save a text comparison, its folder row updates from the saved file.

To copy, right-click `only-left.txt` on the left and choose **Copy to Right** (or select it and
press Ctrl+R): after **Start** it appears on the right and its row shows as the same. Copying
`different.txt` to the right asks first, because the right file is newer. Run this script again
with `--force` to start over.

EOF
  if [ -n "$3" ]; then
    printf '## Git repositories\n\nThe Git repositories were %s.\n' "$3"
    return
  fi
  cat <<'EOF'
## Git repositories: `git-*`

Right-click a file and open **CompareCraft > Git**, or use the **CompareCraft** menu on a changed
file in the Source Control view.

| File | Try |
| --- | --- |
| `git-changes/tracked.txt` | **Compare with HEAD**: changed in the working tree |
| `git-changes/staged.txt` | **Compare HEAD with Index**, **Compare Index with Working Tree** and **Compare with HEAD**: three versions |
| `git-changes/history.txt` | **Compare with Revision...**: four commits |
| `git-changes/added.txt` | New and staged: **Compare HEAD with Index** shows it isn't in HEAD |
| `git-changes/removed.txt` | Deleted in the working tree: **Compare with HEAD** from the Source Control view |
| `git-merge-conflict/conflict.txt` | **Resolve Conflict in VS Code**: pick changes, save the result, then **Stage Resolved Conflict...** |
| `git-merge-conflict/deleted-on-feature.txt` | Changed on `main`, deleted on `feature`: CompareCraft explains that Git has to resolve it |
| `git-rebase-conflict/story.txt` | **Resolve Conflict in VS Code** during a rebase: Current is `main` plus replayed commits, Incoming the commit being replayed |

CompareCraft never commits, continues or aborts a merge or rebase. To start over in a repository,
run `git merge --abort` or `git rebase --abort` there, or recreate these folders.
EOF
}

main() {
  force=0 with_git=1 dir=''
  while [ $# -gt 0 ]; do
    case $1 in
      -f | --force) force=1 ;;
      --no-git) with_git=0 ;;
      -h | --help)
        usage
        return 0
        ;;
      --)
        shift
        [ $# -le 1 ] || die "too many arguments (see --help)"
        dir=${1:-$dir}
        break
        ;;
      -*) die "unknown option: $1 (see --help)" ;;
      *)
        [ -z "$dir" ] || die "too many arguments (see --help)"
        dir=$1
        ;;
    esac
    shift
  done
  dir=${dir:-${HOME:-.}/comparecraft-test}

  if [ -e "$dir" ] || [ -L "$dir" ]; then
    if [ -f "$dir/$MARKER" ]; then
      [ "$force" = 1 ] || die "$dir already exists. Run again with --force to recreate it."
      rm -rf -- "$dir"
    elif [ ! -d "$dir" ] || [ -n "$(ls -A -- "$dir")" ]; then
      die "$dir already exists and wasn't created by this script. Choose another directory."
    fi
  fi
  mkdir -p -- "$dir"
  dir=$(cd -- "$dir" && pwd -P)
  : > "$dir/$MARKER"

  make_files "$dir/files"
  make_folders "$dir/folders"
  git_status=''
  if [ "$with_git" = 0 ]; then
    git_status="left out (--no-git)"
  elif command -v git > /dev/null 2>&1; then
    make_git_changes "$dir/git-changes"
    make_git_merge "$dir/git-merge-conflict"
    make_git_rebase "$dir/git-rebase-conflict"
  else
    git_status="skipped because Git isn't installed here"
  fi
  platform=$(target_platform)
  write_readme "$dir" "$platform" "$git_status" > "$dir/README.md"

  printf 'Created CompareCraft test folders in %s\n' "$dir"
  printf '  files/    file pairs: text, encodings, tables, binary files, pictures, patches\n'
  printf '  folders/  folders/left and folders/right: every kind of folder comparison result\n'
  if [ -z "$git_status" ]; then
    printf '  git-*/    Git repositories: changes, a merge conflict, a rebase conflict\n'
  else
    printf '  The Git repositories were %s.\n' "$git_status"
  fi
  printf '\nThis is %s %s (%s); its extension package is %s.\n' "$(uname -s)" "$(uname -m)" "$(environment)" \
    "$(package_for "$platform")"
  printf 'Open %s in VS Code (File > Open Folder...) and follow README.md.\n' "$dir"
}

main "$@"
