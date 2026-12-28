# Nimi Harness

Ask a Nimi partner to work on code, documents or files. Review proposed changes before approving them, compare versions, and restore files when a change goes wrong.

## Try a first task

1. Harness comes with Nimi Home on Windows x64 and Apple Silicon Macs. Sign in to Home, choose a partner and select **Open workbench** on the home page.
2. In **Nimi Center → Local agents**, choose the text model shared by your local partners. It handles tasks and summarizes long sessions.
3. Choose a workspace, select **Plan Only** and ask your partner to review a document and suggest changes. You can also assign work from Home. Harness receives new tasks by default. Existing tasks stay with their original receiver.
4. Check the conversation for progress, decisions and results. Open **Project workspace** to inspect files, differences and execution details. The sidebar groups sessions by partner. Opening another partner's settings leaves the current task with its assigned partner.

## Decide what your partner can change

- **Plan Only** allows analysis and blocks file changes, shell commands and writes through integrations.
- **Strict** asks for approval before writes, edits, commands and changes to connected services.
- **Auto-Edit** lets ordinary workspace edits proceed. Configuration files and scripts still need initial approval, which you can remember for this session. Approve each shell command separately.

When you send an instruction from Home Web, **Plan Only** stays read-only. **Auto-Edit** requires approval on this computer for that instruction. Your saved session setting stays the same.

Choose a local project folder, including one inside your home folder. Your home folder itself, drive roots, system data roots and credential directories are unavailable as projects.

Shell commands are available only in a development workspace you explicitly bind. **Approved commands run with your computer account's privileges.** Check the target and arguments carefully.

Before its file tools write, edit or delete, Harness saves a snapshot. You can restore the earlier file if there are no conflicting changes. Restoring a file cannot undo a shell command or a change in another service.

## Choose what to share

Files attached in Home stay with the task. Choose **Preview image** next to the original message to view a PNG, JPEG, WebP or GIF on your computer. Use **Save a copy** to keep the original file or open a PDF or Office document. These actions leave your workspace unchanged.

Your partner can read UTF-8 text. For task images the partner receives only the format and dimensions. If you use a cloud model, the provider can receive this information and the text your partner reads.

Choose **App handoff only** to keep file contents outside the partner's workspace. The partner can see filenames and returned results. Match the numbered file, recipient and order when approving. Temporary copies stay in this session's memory (32 MiB per file, 64 MiB total). Reattach after restarting. **Let the partner read** copies files into the workspace where the configured model can receive their contents.

Open **Use apps** in your session. Verify the recipient and grant only the actions you need in Home. Choose an allowed action directly or ask your partner. Check the file order, recipient and parameters before sending. Files may reach the recipient even if processing fails.

Use **New session options** to choose a particular partner when several are available. Attach your files in the composer and describe the comparison. For a compatible integration, review the destination and filenames before approving the requested action. A changed file or a restarted session may require you to attach it again. Open returned pictures in the conversation. Your task, file references and tool results go to the partner's configured model, which may be a paid cloud model. Use the direct panel below to avoid partner inference.

Reopen saved results under **Session deliveries**. If delivery is uncertain, check the original receipt before sending again. Continue editing, confirm costs or stop processing in the source app. Revoking access cannot recall a copy already sent.

- In the inspector, open **Session** and save **Workspace instructions** for future tasks in that session. Clear and save to stop sharing them. A cloud text provider receives these instructions with the request.
- Open **Transcription** and choose a speech model in **Nimi Center → AI Models**. Ask your partner to transcribe a WAV, MP3 or FLAC file up to 32 MiB. Check the path and model before approving each recording. A cloud speech provider receives the recording. Your partner and its text model receive the transcript.
- You can authorize another App to use selected Harness operations in Home. Review access to session history, decisions and files before granting it. Remove access in Home when it is no longer needed.

## Storage and help

Sessions, snapshots and temporary files stay on this PC under your account. Deleting a session clears its drafts, reports, managed copies and snapshots. Copies already delivered to other apps, exports and files in a project folder you bound remain. Cloud services may charge for requests.

Check **Nimi account** for connectivity, **Local agents** for task model errors and **AI Models** for transcription issues. If no partner appears, add or authorize one in Home and select **Check again** in Harness. For further connection or model issues, open **Settings → Troubleshooting** in Nimi Home.
