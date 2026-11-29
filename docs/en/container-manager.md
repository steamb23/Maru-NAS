# Container Manager

"Container Manager" in "All apps" creates and edits the compose files of the OMV compose plugin (openmediavault-compose from omv-extras), and brings projects up, takes them down, and restarts them. It does the same job as "Services › Compose › Files" in the OMV Workbench, and can also restart projects (`docker compose restart`), which the Workbench can't. Only administrators can use it, and it only appears when the compose plugin is installed.

- The "Containers" app, which shows containers one by one and starts or stops them, is still there.
- "Containers", "Images", "Networks" and "Volumes" in the sidebar are coming soon. For now, view them in the OMV Workbench.
- "Open in OMV Workbench" at the bottom of the sidebar opens the same page in the Workbench. It's only shown when the [OMV Workbench address](configuration.md#opening-the-omv-workbench) is set.

## Project list

- Each compose file is one project. The table shows the name and description, the state (number of running and stopped containers), services and images, ports, and when the file was modified.
- Clicking a port opens it in a new tab. The host is the same one the OMV Workbench uses for port links (the host name of the URL in the compose settings, or the NAS's fully qualified host name). Ports published only on loopback and UDP ports have no link.
- Click a column header (Name, State, Services · Images, Ports, Modified) to sort by that column, and click it again to reverse the order. When the window opens, the table is sorted by state so running projects come first (all running, partly running, stopped, down, then optional services only). Projects with the same value are in name order, and projects without containers, ports or a modified time stay at the bottom in either direction. The sort is kept until you close the window.
- The list refreshes every 10 seconds while the window is visible. It also refreshes right after a command finishes, and when you click the refresh button in the toolbar.
- Click a row to select it, and double-click it to open the editor. When a single project is selected, "Edit" in the toolbar also opens it. The row's "More actions" button or the right-click menu offers commands, Check file, Containers, Logs, Reload from file, and Delete.
- If no shared folder is set in the compose settings, a notice appears instead of the list. Choose a shared folder in the compose settings of the OMV Workbench first.

## Commands

Select one or more projects, then choose a command in the toolbar. Hovering over a button shows the `docker compose` command it runs.

| Command | Runs | Confirmation |
|---|---|---|
| Up | `docker compose up -d` | |
| Restart | `docker compose restart` | Asks |
| Stop | `docker compose stop` | Asks |
| Down | `docker compose down` | Asks |
| Pull images | `docker compose pull` | |
| Up (remove leftover containers) | `docker compose up -d --remove-orphans` | |
| Down (remove leftover containers) | `docker compose down --remove-orphans` | Asks |
| Build, Pull and build, Build without cache | `docker compose build`, `build --pull`, `build --no-cache` | |

- The commands that remove leftover containers and the build commands are under "More commands". Build commands are only available when every selected project uses `build` in its compose file.
- Restart stops the containers and starts them again. If you changed the compose file, run Up instead of Restart to apply the change.
- Down removes the containers and the default network. Volumes and data folders stay, and Up creates the containers again.
- When you select several projects, they run one at a time in name order, regardless of the order you selected them in or how the table is sorted. If the command fails in one project, the remaining projects still run.

## Editor

- The editor shows the compose file (`compose.yml`), the environment file (`.env`) and the override in separate tabs. Tabs you changed get a dot, and the bottom line shows the cursor position and the file type.
- It highlights YAML and environment file syntax and supports find and replace (Ctrl+F). The Tab key inserts 2 spaces. Tab characters are marked, because YAML indentation can't use them.
- Ctrl+S saves. "Save and up" saves and then brings that project up right away.
- If you leave with unsaved changes, the editor asks whether to discard them.
- To create a project, choose "New project" in the toolbar, enter a name and description, and click "Create" in the editor. The project only exists after that. The name becomes the folder name under the compose shared folder and the docker compose project name, so it can use only lowercase letters, digits, `-` and `_` (up to 64 characters), and can't be changed later.
- Each file can be up to 256 KiB. The description is a single line of up to 512 bytes.

### Values replaced on save

The editor's help button opens the table below next to the editor. When saving, OMV replaces these values with actual values in the file.

| You write | Replaced with |
|---|---|
| `CHANGE_TO_COMPOSE_DATA_PATH` | Path of the data shared folder in the compose settings |
| `CHANGE_TO_COMPOSE_NAME` | Project name |
| `${{ sf:"name" }}` | Path of the named shared folder |
| `${{ uid:"name" }}`, `${{ gid:"name" }}` | ID of the named user (UID) or group (GID) |
| `${{ tz }}` | Time zone of the NAS |
| `${{ nfp: 8080 }}` | A port, counting up from the number given, that no other compose file uses. It is saved as a number |

- Values written like `${PUID}` are read by docker compose from this project's environment file and the global environment.
- Saving leaves running containers as they are. Run Up to apply your changes.

### When saving is rejected

- Every time you save, OMV checks the file with `docker compose config` and doesn't save it if there is an error. The editor then shows OMV's error message above the editor, and if the line number is known, marks that line and offers "Go to line N".
- OMV saves the file with a comment added at the top, so line numbers in errors may differ slightly from the editor.
- "Check file" in the row menu and "Check" in the editor check the saved file the same way. In the editor, you can check after saving.

## Reloading from file and deleting

- "Reload from file" replaces what OMV has stored with the contents of the compose file on disk. Use it after editing the file on disk directly, for example over SSH. Without reloading, OMV keeps what it has stored, and the next save from the dashboard or the OMV Workbench overwrites your changes on disk.
- "Delete" first brings the project down, then deletes the compose file, environment file and override, and removes the project from the OMV list. Data folders stay. This can't be undone.
- Delete doesn't start while another task is running. It waits until Down finishes, so it can take a while.
- When a project is deleted, OMV leaves a pending compose configuration change (the same happens when you delete it in the OMV Workbench). Container Manager applies this change right after deleting, so no pending changes notice is left in the Workbench. Saving the global environment works the same way.
- Applying rewrites every compose file from what OMV has stored. If OMV has other configuration changes that haven't been applied, Container Manager doesn't delete or save the global environment, so that it doesn't apply those changes too. Apply or revert them in the OMV Workbench first.
- If applying fails after deleting or saving, the deletion or saved content stays and the change remains pending. Apply it in the OMV Workbench.

## Containers and logs

- "Containers" in the row menu shows the result of `docker compose ps`, and "Logs" the result of `docker compose logs`, inside the window.
- Logs show the last 500 lines per container and aren't updated live. Use "Reload" to get them again.
- Values in the output that look like passwords, tokens or keys (`PASSWORD=…`, `API_KEY: …` and so on) are hidden, and "Show hidden values" reveals them. They are only hidden on screen, so copied output contains the original values.

## Global environment

- "Global environment" in the sidebar edits OMV's `global.env`. When it's on, every compose project reads this content.
- Changes apply the next time a project is brought up.
- Saving applies OMV's compose configuration change right away (the same applying as in [Reloading from file and deleting](#reloading-from-file-and-deleting)).

## Progress and results of commands

- Commands run on the server. When you start a command, the window switches to the task view, which shows each project's progress (waiting, running, done, failed), exit code, time taken, and the output as it comes in.
- Closing the window or signing out doesn't stop the command. The dashboard watches it to the end and notifies the administrator who started it. "View output" in the result notification opens the task view in this window.
- A command on several projects uses the session of a signed-in administrator to start each next project. While no administrator is signed in, it only finishes the current project, and the remaining projects start when an administrator signs in again ("Waiting").
- If the command fails, the names of the failed projects appear and error lines in the output are highlighted. The "Edit …" button with the failed project's name opens that project's editor right away.
- When the window is closed, the running command appears under "Background tasks" at the top of the notification center.
- While a command is running and the window is visible (not minimized, and the browser tab isn't hidden), your session doesn't expire.
- Only one server task runs at a time. Checking for and installing updates in [System updates](system-updates.md) and compose commands don't overlap, so if another task is running, you can start a command after it finishes.
- How long result notifications are kept, how many are kept, and how to dismiss them work the same as in System updates ([Progress and results](system-updates.md#progress-and-results)).

## Limitations

- Container Manager is built on the behavior of compose plugin 8.2. With older plugins, some features (such as Check file) may not work.
- It is built for Docker. Using the compose plugin with Podman hasn't been checked.
- While no administrator is signed in, the dashboard can't receive the output. If the NAS restarts in the meantime, the result is unknown and projects that hadn't started are skipped. Check the actual state in the project list.
- If the command for one project hasn't finished after 2 hours, the dashboard stops waiting and marks the result as unknown. It may still be running on the server, so check the project states.
- If you open the same task in the notification panel of the OMV Workbench and watch it to the end, the dashboard can't read the result, so the result may become unknown or part of the output may be missing.
- OMV builds the list by running `docker compose` for each project, so with many projects the first load can take a few seconds.
- Projects created in the Workbench have no naming rules, so the list can show names you can't create in the dashboard (with uppercase letters, for example). You can still edit these projects and run commands on them.
