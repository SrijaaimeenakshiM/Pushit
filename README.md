# PushIt 🚀

**One-command Git push to GitHub** — works on macOS, Linux, and Windows.

Handles everything automatically: `git init`, remote setup, branch creation, pull, commit, push, and Git LFS for large files.

---

## Features

- **One click to push** — status bar button always visible
- **Branch picker** — QuickPick dropdown of existing branches or create new
- **Git LFS** — auto-detects large files and sets up LFS with your approval
- **Smart pull** — handles unrelated histories (new GitHub repos with README)
- **Auth error guidance** — tells you exactly how to fix credential issues
- **Remembers settings** — last branch, files, and commit message pre-filled
- **Cross-platform** — macOS (bash/zsh), Linux (bash), Windows (PowerShell/Git Bash)
- **Atomic execution** — entire push is one shell script, no race conditions

---

## Usage

1. Open a project folder in VS Code
2. Click **$(cloud-upload) Push** in the status bar  
   _or_ run `PushIt: Push to GitHub` from the Command Palette (`Cmd/Ctrl+Shift+P`)
3. Follow the prompts (URL, files, branch, message)
4. Confirm and watch the terminal

---

## Settings

| Setting | Default | Description |
|---|---|---|
| `pushit.defaultBranch` | `"main"` | Default branch name |
| `pushit.lfsThreshold` | `94371840` | LFS threshold in bytes (default 90MB) |
| `pushit.showStatusBar` | `true` | Show status bar button |
| `pushit.autoDetectShell` | `true` | Auto-detect shell for your OS |

---

## Requirements

- Git installed and in PATH
- For LFS: [Git LFS](https://git-lfs.com) installed separately

---

## How It Works

PushIt builds a single atomic shell script (bash or PowerShell) that:

1. `git init` (if needed)
2. `git remote add origin` (if needed)
3. `git lfs install` + `git lfs track` (if large files detected)
4. `git checkout -B <branch>`
5. `git pull` with unrelated-history handling
6. `git add -- <files>`
7. `git commit -F <tempfile>` (temp file auto-cleaned via `trap`)
8. `git push [-u] origin <branch>`

All git state checks (remote, branches, LFS) run concurrently before the terminal opens.