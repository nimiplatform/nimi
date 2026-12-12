# Nimi Harness

Nimi Harness is a separate desktop App for work with your Nimi local partners. It executes multi-step code, document, and local file tasks on your machine with step-by-step approval, file diff review, and pre-write snapshot recovery while Nimi Runtime coordinates your partner's memory, session routing, and model access.

## Getting Started

1. Sign in to **Nimi Home** and add a local partner. In Harness, open **Nimi Center → Local agents** to choose the text model shared by all local partners. It handles tasks and summarizes long sessions.
2. Start a task either directly from the **Nimi Home** Omni-Composer (assigning a workspace or escalating a multi-turn question) or by launching **Nimi Harness** from Nimi Home.
3. Follow task progress, approvals and deliverables in the conversation. Open the project workspace to inspect folders, file changes and execution details. Use the sidebar to switch sessions or filter them by partner. Opening another partner’s settings leaves the current task with its assigned partner.

## Key Tasks & Controls

- **Permission Modes & Approval Cards**: Choose **Strict** (asks before writes, edits, shell commands, and write integrations), **Auto-Edit** (auto-approves normal workspace file edits while still requiring initial approval — optionally remembered for the current session — for control-plane files such as `.git/**`, `package.json`, build/test configs, scripts, and one-time approval for any shell command), or **Plan Only** (blocks mutations and commands).
- **Pre-Write File Recovery**: Before typed `write`, `edit`, or `delete` actions modify a workspace file, Harness saves a snapshot under Nimi's managed snapshot directory so you can restore the exact pre-edit file with one click if no external edits conflict.
- In the inspector, open **Session** and save **Workspace instructions** for the current project. Your partner receives them with subsequent tasks in this session. If the partner uses a cloud model, its provider receives these instructions with the request. Clear the field and save to stop sharing them.
- Choose **Transcription** in the sidebar to select a speech model in **Nimi Center → AI Models**. Ask your partner to transcribe a WAV, MP3 or FLAC file up to 32 MiB. Check the path and model before approving each recording. A cloud transcription service receives the audio. Your partner receives the transcript, including when its text model runs in the cloud.

## Data Handling & Security Boundaries

- **Local Workspace Execution**: File reads, writes, edits, and approved commands execute locally on your PC under your current OS user account. Harness protects workspace boundaries by blocking path escapes, symbolic-link escapes, and default access to sensitive files such as `.env*`, `*.pem`, `*.key`, and `.ssh/**`, while reading workspace hardlinks safely and using atomic break-on-write replacement so external hardlink targets are never modified.
- **Shell Commands**: Free shell commands are only available inside explicitly bound development workspaces, always require one-time approval (`allow_once`), inherit your local shell toolchain environment while stripping denylisted internal and credential variables inside a managed process group (terminating child and grandchild processes together on stop), and redact detected `.env*` secret values from output logs. Note: approved commands still execute under your desktop user account privileges.
- **Storage & Deletion**: Session transcripts, file snapshots, and temporary spill files are stored locally under your account-partitioned Nimi data directory. Deleting a session in Nimi Home or Harness removes the session's Harness transcript and Runtime index without deleting files inside a bound local project folder.

## Limitations & Help

- **Desktop Requirement**: Nimi Harness requires Nimi Home and Nimi Runtime to be running on your PC (Windows x64 or macOS arm64).
- **Shell Rollback**: File-level one-click restore applies to typed file tool mutations (`write`/`edit`/`delete`) only; arbitrary shell commands and external integrations cannot be automatically rolled back.
- Open **Nimi account** to check the connection. For a model error, check **Local agents** for tasks or **AI Models** for recordings. If no partner appears, add or authorize one in Nimi Home, then return to Harness and choose **Check again**.
