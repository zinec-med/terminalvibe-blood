# TerminalVibe Blood

The TerminalVibe desktop app, rewritten from Rust in the [Blood](https://github.com/anomalyco/blood)
language. The Rust app, `terminalvibe-rs`, is the reference for how it looks and behaves; its
published pictures are catalogued in [screenshots](./screenshots/README.md).

The rewrite is not finished: see [what is missing](#what-is-missing).

## What works

- The window with its own title bar, the workspaces and folders sidebar, tabs, split panes, menus, tips and toasts
- Terminals: shells that keep running, colours, scrollback, selection, links, search, resize
- Chats with the agents that are installed: Claude Code, Codex and OpenCode, and Antigravity and agents of the ACP
  Registry, which are written but not tried with the real programs yet
- In a chat: streaming answers, tools, questions, steering and queueing, stopping, models, effort and access,
  handing over to another agent, `@` files, `$` skills, `/` commands, `#` pull requests, stashed prompts, branch switching
- The Threads sidebar: search, filters, pin, rename, snooze, settle, delete, reopen
- The open pull requests and issues of every project, and signing in to GitHub (needs `gh`)
- Settings, themes, fonts, profiles, usage, processes, scheduled tasks, MCP servers, snippets, SSH, the command palette

## What is missing

- Chats with Cursor, Copilot, Amp, Qwen Code, Aider and ZCode: these run in a terminal tab
- The view of uncommitted changes, the browser tab
- Panels beside or under a chat, worktrees, Move to project, dictation, the phone page
- Attachments as chips, content search in threads, mermaid and maths in answers
- The control server with its command line, and updates from inside the app

## Needs

Linux with glibc 2.38 or newer, and X11 (or XWayland in a Wayland session). Chats need an
agent, such as `claude`, `codex` or `opencode`; `#` in a chat needs `gh`. State is kept in `~/.terminalvibe`, the folder the Rust app uses:
set `TERMINALVIBE_DIR` to keep it somewhere else.

## Build, run and test

The window is drawn through a small C layer in `blood-app/native`.

```sh
blood build -o terminalvibe blood-app
./terminalvibe
```

```sh
cd blood-app
blood check
blood test
```
