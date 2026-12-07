# Sessions

A session is a comparison that CompareCraft remembers: which kind of view it is, the files or folders being compared, and the settings of the view, such as the comparison rules and filters. Sessions let you reopen a comparison later with one click.

There are two kinds of sessions:

- **Recent** sessions are recorded automatically every time you open a comparison.
- **Saved** sessions are comparisons you have saved under a name of your choice.

## Recent sessions

Every comparison you open is added to the **Recent** list on the Home view, with the most recent first. If you open the same files or folders in the same kind of view again, the existing entry is updated instead of a new one being added.

CompareCraft keeps the 50 most recent sessions. Older ones are removed automatically. Saved sessions are never removed automatically.

## Start a session

- **Session > New Session** opens an empty comparison of the kind you choose: **Folder Compare**, **Folder Sync**, **Folder Merge**, **Text Compare**, **Text Merge**, **Table Compare**, **Hex Compare** or **Picture Compare**.
- **Session > New Tab** (`Ctrl+T`) and **Session > Home** (`Alt+Home`) show the Home view, where you can start a comparison or open a saved one.
- **Session > New Window** opens a second CompareCraft window.

## Save a session

1. Open the comparison and set it up the way you want it.
2. Choose **Session > Save Session** or press `Shift+Ctrl+S`. In Folder Compare and Text Compare, click **★ Save Session** to save, or use its adjacent arrow for **Save Session As…**.
3. If the session has no name yet, enter a name in the **Save Session** dialog and click **OK**.

The session appears under **Saved sessions** on the Home view, and its name is shown in the tab title. Once a session has a name, **Save Session** updates it without asking again.
Automatic recent-session updates never overwrite the named session.

To save a copy under a different name, choose **Session > Save Session As…** or the toolbar arrow. If a saved session with that name already exists, CompareCraft asks before replacing it. The comparison tab switches to the saved copy after a successful save.

![Save Session split-button menu offering Save Session and Save Session As](images/save-session-dropdown.png)

*Shown in VS Code; Folder Compare and Text Compare also provide this split-button in the desktop app.*

Every comparison view can be saved: Folder Compare, Folder Merge, Folder Sync, Text Compare, Text Merge, Table Compare, Hex Compare and Picture Compare.

### In the VS Code extension

Folder and file sessions use separate VS Code global-state libraries, independent
of desktop sessions. Save a folder comparison with **Session > Save Session**
or **★ Save Session**, and reopen it with **CompareCraft: Open Saved Folder
Session...**. Text comparisons also provide a **Sessions** toolbar menu.
Reloading a folder panel restores its paths and options and recomputes the tree
from disk; it does not save child editor buffers or preserve stale gutter results.
Saved names are case-insensitive. Locked sessions and replacement confirmations
follow the same save rules described here.

![VS Code Open Saved Folder Session Quick Pick showing Release review and its compared folder paths](images/vscode-saved-folder-session.png)

*Find named folder sessions in the Command Palette's **CompareCraft: Open Saved Folder Session...** command.*

## Lock a session

Choose **Session > Locked** to protect a saved session from changes. A check mark shows that it is locked. If the session has not been saved yet, CompareCraft asks for a name and saves it first.

You can still change the comparison in the open tab, but **Save Session** no longer overwrites the locked session. It asks for a new name instead, as **Save Session As…** does. Choose **Locked** again to unlock the session.

## Clear a session

**Session > Clear Session** (`Shift+Ctrl+C`) empties the current tab and starts a new, unsaved session of the same kind. Saved sessions are not affected. If the tab has unsaved changes, CompareCraft asks before clearing it.

## Open a session

- Choose **Session > Open Session…** (`Shift+Ctrl+O`) to show the Home view, then click the name of a session in the **Saved sessions** or **Recent** list. Hover over an entry to see its paths.
- In most views, click **☰ Sessions ▾** on the toolbar to choose from the saved sessions of the same kind. The list says "(No saved sessions)" if there are none.
- From a terminal, give the session name as the only argument: `comparecraft "My project"`. Upper and lower case do not matter. See [Command Line](command-line.md).

Each list entry shows the kind of comparison, the name and the time it was last saved.

## Delete a session

Click the **✕** button at the end of the entry on the Home view, then confirm when CompareCraft asks "Delete session "name"?".

## Change the settings of a saved session

Open the session, change the settings and save it again with **Session > Save Session**.

In Folder Compare and Folder Sync, the **Session Settings** dialog can also update the saved session directly: choose **Also update saved session** at the bottom of the dialog before clicking **OK**. You can also choose **Also update session defaults** to make the settings the starting point for every new folder comparison. See [Session settings in Folder Compare](folder-compare.md#session-settings).

## Session information and reports

![The Session menu of a Text Compare, with the Info and Report commands, workspaces and Compare Parent Folders](images/session-menu.jpg)

- The **Info** command on the **Session** menu (`Ctrl+I`), for example **Folder Compare Info** or **Text Compare Info**, shows a summary of the comparison: how many files or lines are the same, different or orphans. In folder views, expand a category to see its files.
- The **Report…** command on the **Session** menu, for example **Folder Compare Report…** or **Text Compare Report…** (not in Folder Sync, Folder Merge or Text Merge), creates a report of the comparison as it is shown. See [Reports](reports.md#create-reports-in-the-application).

![Folder Merge Info with the Conflicts and Left changes categories expanded to show their files](images/info-dialog.jpg)

## Compare parent and base folders

- **Session > Compare Parent Folders** compares the folders that contain the two files or folders of the current comparison. In Text Merge this command is **Merge Parent Folders** and opens a [Folder Merge](folder-merge.md).
- In Folder Compare, **Session > Merge Base Folders** opens the two base folders in a [Folder Merge](folder-merge.md), and **Sync Base Folders** opens them in a [Folder Sync](folder-sync.md). In Folder Sync the second command is **Compare Base Folders**.

## Workspaces

A workspace is a set of open tabs saved under a name. Use workspaces to switch between groups of comparisons, for example one per project.

- **Session > Save Workspace As…** saves all open tabs under a name. If a workspace with that name exists, CompareCraft asks before replacing it.
- **Session > Load Workspace** lists the saved workspaces. Choosing one closes the open tabs and opens the tabs of the workspace. If some tabs have unsaved changes, CompareCraft asks first.
- **Session > Load Workspace > Manage Workspaces…** opens a list of the saved workspaces. Select one and click **Rename** (`F2`), **Delete** (`Del`) or **Load** (or double-click it).

![The Manage Workspaces dialog listing two saved workspaces](images/workspaces-dialog.jpg)

## Restore your tabs at startup

CompareCraft can reopen the tabs you had open when you last closed it, or a saved workspace. On the [Startup page of the Options](options.md#startup), set:

- **On exit, save workspace as:** to **Last used tabs** (or a workspace name), and
- **When starting, load workspace:** to **Last used tabs** (or a workspace name).

The **Manage Workspaces** dialog has the same two settings, labelled **On startup, load:** and **On exit, save as:**.

## Share a session

To give a session to someone else, click the **⤴** button (**Export session**) at the end of its entry on the Home view. CompareCraft saves it to a `.json` file, including its paths and settings.

To add a session someone shared with you, click **Import session…** below **Saved sessions** on the Home view and choose the file. The imported session is added as a saved session. If you already have that session (for example, you imported the same file before), CompareCraft asks before replacing it. A file exported with **Tools > Export Settings…** works too; only its sessions are imported.

Paths are stored as they were on the computer that exported the session, so if the folders are somewhere else on yours, open the session, change the paths and save it again.

## Move sessions to another computer

Saved sessions can be included when you export your settings with **Tools > Export Settings…**, and brought back with **Tools > Import Settings…**. See [Export and Import Settings](options.md#export-and-import-settings).

The sessions are stored in the file `sessions.json` in the CompareCraft settings folder. See [Settings and Data Locations](settings-and-data.md).
