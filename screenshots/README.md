# TerminalVibe visual references

These are the original app's published screenshots, copied from
`/workspaces/terminalvibe-rs/assets/readme/`. They are visual references, not
screenshots captured from the current run.

![Original TerminalVibe product screens](./original-product/contact-sheet.png)

## Product screens

| Screen | Dark | Light |
|---|---|---|
| Main workspace | [hero-dark.webp](./original-product/hero-dark.webp) | [hero-light.webp](./original-product/hero-light.webp) |
| Agent chat | [chat-dark.webp](./original-product/chat-dark.webp) | [chat-light.webp](./original-product/chat-light.webp) |
| Threads and scheduling | [threads-dark.webp](./original-product/threads-dark.webp) | [threads-light.webp](./original-product/threads-light.webp) |
| Changes and review | [review-dark.webp](./original-product/review-dark.webp) | [review-light.webp](./original-product/review-light.webp) |
| GitHub issues and pull requests | [github-dark.webp](./original-product/github-dark.webp) | [github-light.webp](./original-product/github-light.webp) |
| Terminals and command palette | [terminals-dark.webp](./original-product/terminals-dark.webp) | [terminals-light.webp](./original-product/terminals-light.webp) |
| Processes and snippets | [processes-dark.webp](./original-product/processes-dark.webp) | [processes-light.webp](./original-product/processes-light.webp) |
| Browser | [browser-dark.webp](./original-product/browser-dark.webp) | [browser-light.webp](./original-product/browser-light.webp) |
| Usage and limits | [usage-dark.webp](./original-product/usage-dark.webp) | [usage-light.webp](./original-product/usage-light.webp) |
| Privacy and secrets | [privacy-dark.webp](./original-product/privacy-dark.webp) | [privacy-light.webp](./original-product/privacy-light.webp) |
| Settings and profiles | [settings-dark.webp](./original-product/settings-dark.webp) | [settings-light.webp](./original-product/settings-light.webp) |

## Theme references

- [Light and dark modes](./original-product/modes.webp)
- [Built-in themes](./original-product/themes.webp)

## Blood rewrite progress

These are runtime captures of the Blood app, not the Rust reference images.
They were captured with Xvfb and temporary home directories. The Review
captures use a temporary profile and isolated Git fixture to exercise real
tracked and untracked changes. The GitHub capture uses a clean profile and
shows the actionable authentication error from the GitHub CLI; no user profile
or data is included.

| Screen | Capture |
|---|---|
| Chat / workspace shell | [blood-progress.png](./blood-progress.png) |
| Git working-tree diff | [blood-progress-review.png](./blood-progress-review.png) |
| Untracked file diff | [blood-progress-untracked.png](./blood-progress-untracked.png) |
| GitHub CLI sign-in required | [blood-progress-github.png](./blood-progress-github.png) |
| Saved terminal tabs | [blood-progress-terminals.png](./blood-progress-terminals.png) |
| PTY command output | [blood-progress-terminal-pty.png](./blood-progress-terminal-pty.png) |
| Live Linux process snapshot | [blood-progress-processes.png](./blood-progress-processes.png) |
| Saved browser URLs | [blood-progress-browser.png](./blood-progress-browser.png) |
