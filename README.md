# TerminalVibe Blood

Blood-language rewrite of the TerminalVibe desktop app. The original Rust
application is at `/workspaces/terminalvibe-rs`; its published visual references
are catalogued in [screenshots](./screenshots/README.md).

The rewrite is in progress. The app and UI are written in Blood, and the native
window uses Blood's first-party `ui` package. The current UI scaffold includes
interactive navigation, the nine built-in Rust theme palettes, persisted
appearance selection, the Rust app's bundled Geist Sans/Mono fonts, and
read-only loading of the active Rust profile's workspace order, folder grouping,
working directories, saved terminal tab metadata, and saved thread
metadata/recent messages. Thread files are read from `~/.terminalvibe/threads`;
workspace state is read from the active profile or `state.json` and is never
written by Blood. Folder collapse currently lasts only for the running app.
The Terminals page runs user-entered commands in a fresh PTY rooted at the
selected workspace, captures at most 64 KiB of output, and stops commands that
exceed its 2.5-second read window. Saved tabs remain read-only metadata;
persistent interactive sessions, stdin forwarding to long-running processes,
terminal resize, and full VT emulation are not implemented yet. Unimplemented
agent review, usage, privacy,
and snippet integrations are identified as unavailable instead of showing
fabricated sample data. The Review page read-only loads
Git's uncommitted file status and tracked/untracked diff previews from the
selected workspace. The GitHub page read-only loads open pull requests and
issues from the selected repository through the installed `gh` CLI; GitHub
authentication must be configured with `gh auth login`, and selecting an item
opens its HTTPS link in the system browser. Mutations, branch-level review
actions, and review comments are not managed by Blood. Font assets and their
SIL Open Font License are in `blood-app/assets/fonts`. The Processes page
reads up to 100 live Linux process records from `/proc`; it does not yet map
processes to TerminalVibe tabs or provide CPU, port, or process-control
features. Saved Browser tab URLs open in the system browser, but the embedded
browser and tab management are not connected. This is not yet feature- or
behavior-parity with the Rust app:
workspace creation/organization, live agent execution, TerminalVibe-owned
process monitoring, full GitHub workflows, browser, and other backend
services remain to be ported.

## Check and test

```sh
cd blood-app
blood run
```

Check and test the whole Blood workspace with:

```sh
blood check
blood test
```