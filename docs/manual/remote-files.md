# Remote Files (SFTP)

CompareCraft can open files and folders on an SFTP server. Anywhere a path goes — the path boxes of the home view and of every view, or the command line — you can write an `sftp://` URL instead.

```text
sftp://user:password@host:port/path
```

| Part | Notes |
|---|---|
| `user` | The account on the server. Leave it out (`sftp://host/path`) to use your local user name. |
| `password` | Optional. Without it, CompareCraft signs in with your SSH agent, then with the default keys in `~/.ssh` (`id_ed25519`, `id_ecdsa`, `id_rsa`). With it, the password is tried first (also as the passphrase of those keys). |
| `host` | A host name or address. Write IPv6 addresses in brackets: `sftp://user@[::1]/path`. |
| `port` | Optional; 22 when left out. |
| `path` | An absolute path on the server (`/var/www/index.html`). Start it with `~` for a path in your home folder: `sftp://user@host/~/notes.txt`. |

The user name and password are URL-escaped: write `@` as `%40`, `:` as `%3A`, `/` as `%2F`, `%` as `%25` and a space as `%20`. For example, the password `p@ss:1` is written `p%40ss%3A1`:

```text
sftp://deploy:p%40ss%3A1@example.com:2222/srv/app/config.yml
```

## Examples

```sh
# A local file against a file on a server
comparecraft local.txt sftp://me@example.com/home/me/remote.txt

# A local folder against a folder on a server
comparecraft ./site sftp://me@example.com:2222/var/www/site

# Quick compare in a script (exit code only)
ccomp -qc local.txt "sftp://me:secret@example.com/~/remote.txt"
```

Quote URLs on the command line when they contain characters your shell treats specially, such as `&`, `!`, `$`, `;` or spaces.

## Files

A remote file is downloaded to a temporary copy, which every viewer reads: Text Compare, Text Merge, Table Compare, Hex Compare and Picture Compare all work with remote files. The copy is reused while the file's size and modification time on the server stay the same.

Saving a remote file writes it back to the server. When backups are on, the old version is first copied to a backup next to it on the server, named as set in **Options › Backups**.

## Folders

Folder Compare and Folder Sync can compare a remote folder with a local one, or two remote folders. Comparing by size and time only lists the folders; comparing by content (binary, CRC or rules) downloads each file pair it has to look at.

On a server, CompareCraft can:

- copy files and folders to or from it (Copy, and Folder Sync copies),
- create new folders.

Deleting, moving, renaming, touching and changing permissions are not supported on servers yet; those actions report an error and leave the remote item unchanged.

## Passwords and host keys

- **Passwords stay in memory.** When you open an `sftp://` URL with a password, CompareCraft keeps the password for that connection while it runs and shows (and saves in sessions) the URL without it. After a restart, reopening a remote session asks the server again: give the password in the URL, or use an SSH key or agent so no password is needed.
- **A password on the command line can be seen** by other users of the same computer while the command runs (for example in the process list) and may be kept in your shell history. Prefer an SSH key or agent for anything sensitive.
- **Host keys are checked.** CompareCraft reads `~/.ssh/known_hosts` and its own `known_hosts` file in the [settings folder](settings-and-data.md). A server seen for the first time is trusted and its key added to CompareCraft's file. If a server's key no longer matches the recorded one, CompareCraft refuses to connect; if the server's key really changed, remove its old line from the file that holds it.

Connections are kept open while CompareCraft runs, so later reads from the same server are quicker.
