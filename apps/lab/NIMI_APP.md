# Nimi Lab

Try a model with your own input before using it in an App. See what comes back, how far a job progressed and why a request failed. Lab is a development workbench with no public installer.

## Run a first experiment

1. In Nimi Home, prepare a model under **AI Capabilities**. Open the registered Lab project and leave Home running.
2. Choose an experiment, such as text generation, and select a compatible model. Try a short prompt. A cloud provider receives the inputs you send and may charge for each request.
3. Inspect the output and the final status. If you leave a submitted job, reopen its saved record to look up the result. To stop the job, use its cancel action.

## Work with images and video

For local editing, ControlNet and upscaling, use a native development build with compatible models. Start with a small sample.

- **Upscale an image or video.** Choose the corresponding model and select 2× or 4×. Match RelayVSR to its scale. SeedVR2 is experimental. Use PNG or JPEG, or H.264 MP4 at 24, 25 or 30 FPS, up to 10 seconds and 300 frames with at most one AAC track. Input limit is 32 MiB. Output is capped at 4096 pixels per side, with an additional decoded-size limit for video.
- **Edit with H3.** Add a reference image and describe the change. Leave the control image, mask and negative prompt empty. Omit the reference for text-to-image.
- **Guide an image with ControlNet.** Supply a preprocessed map, its control type and a matching canvas size. The default strength is 1. Reset parameters before returning to ordinary reference edits.
- **Generate video with HyperFlow.** Use text or a supported reference mode. Choose the Sol-H3-VAE component in Home.

## Rank documents or try a live conversation

In the embedding experiment, enter several documents and one query. Lab makes two model calls and computes cosine similarity only for vectors in the same space. Scores are only comparable across documents in the same run. It saves the query, snippets and ranking together.

In native Lab, choose turn-by-turn control or continuous conversation. In continuous mode the model switches between listening and speaking, and individual turns cannot be canceled separately. Mute pauses input. Sending a recording mutes input until the next recording or until you turn the microphone on. Review any request for additional context and supply it yourself.

Closing a session releases local media and requests provider shutdown. Check the separate confirmation from the provider. Audio seconds may be provisional and do not indicate the bill. Continuous transcription shows the latest 200 segments with timestamps when available.

## Connect from a browser

For an approved Lab website, enable remote access on your primary PC and sign in through the official Nimi page. Confirm the source in Home if prompted. Approval follows the account, primary PC and source revision, so switching devices does not require re-approval while those stay unchanged. The browser needs a direct connection to your PC, where Nimi manages cloud credentials.

Web Lab supports experiments, model settings, history, Agent Center, partner chat, bounded file transfers and annotation documents. Use native Lab for access diagnostics, integrations, App activity, realtime media, World Tour or opening folders. Closing the page ends live calls. Reconnect to check a saved job.

## What Lab saves

Results and drafts use this account's private App storage. Each complete history record is capped at 16 MiB; exceeding the limit fails to save. Signing out closes the workspace. Ordinary UI preferences may stay in browser storage. Live media lasts only for the session. Multi-turn models may return continuation data containing plaintext reasoning. Lab stores and resends it even when reasoning summaries are hidden.

For problems, open **Settings → Troubleshooting** in Home. Report the tested capability, model, steps and error without sensitive input. The [Lab guide](https://docs.nimi.ai/start/use-nimi-lab) covers model setup and parameter limits.
