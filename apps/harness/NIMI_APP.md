# Nimi Harness

Ask a Nimi partner to work on code, documents or files. Review proposed changes before approving them, compare versions, and restore files when a change goes wrong.

## Try a first task

1. Keep Nimi Home and Runtime running on an Apple Silicon Mac or Windows x64 PC. Sign in, add a partner and open Harness from Home. Harness is a separate desktop App.
2. In **Nimi Center → Local agents**, choose the text model shared by your local partners. It handles tasks and summarizes long sessions.
3. Choose a workspace, select **Plan Only** and ask your partner to review a document and suggest changes. You can also send a task from Home to your chosen PC work App.
4. Check the conversation for progress, decisions and results. Open **Project workspace** to inspect files, differences and execution details. The sidebar groups sessions by partner. Opening another partner's settings leaves the current task with its assigned partner.

## Decide what your partner can change

- **Plan Only** allows analysis and blocks file changes, shell commands and writes through integrations.
- **Strict** asks for approval before writes, edits, commands and changes to connected services.
- **Auto-Edit** lets ordinary workspace edits proceed. Configuration files and scripts still need initial approval, which you can remember for this session. Approve each shell command separately.

Shell commands are available only in a development workspace you explicitly bind. **Approved commands run with your computer account's privileges.** Check the target and arguments carefully.

Before its file tools write, edit or delete, Harness saves a snapshot. You can restore the earlier file if there are no conflicting changes. Restoring a file cannot undo a shell command or a change in another service.

## Choose what to share

- In the inspector, open **Session** and save **Workspace instructions** for future tasks in that session. Clear and save to stop sharing them. A cloud text provider receives these instructions with the request.
- Open **Transcription** and choose a speech model in **Nimi Center → AI Models**. Ask your partner to transcribe a WAV, MP3 or FLAC file up to 32 MiB. Check the path and model before approving each recording. A cloud speech provider receives the recording. Your partner and its text model receive the transcript.
- You can authorize another App to use selected Harness operations in Home. Review access to session history, decisions and files before granting it. Remove access in Home when it is no longer needed.

## Storage and help

Sessions, snapshots and temporary files stay on this PC under your account. Deleting a session clears its records and snapshots. Files in a project folder you bound remain in that folder. Cloud services may charge for requests.

Check **Nimi account** for connectivity, **Local agents** for task model errors and **AI Models** for transcription issues. If no partner appears, add or authorize one in Home and select **Check again** in Harness. For further connection or model issues, open **Settings → Troubleshooting** in Nimi Home.
