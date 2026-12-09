# Nimi Lab

Nimi Lab is a developer workbench for trying Nimi models and partner capabilities with your own inputs. Inspect the output, execution status and failure details for each run.

## Run an experiment

1. Open the registered development App from Nimi Home and keep Home running.
2. Choose a capability and configure a local or cloud resource that supports it.
3. Provide the input, run it and inspect the returned result. Available inputs and parameters depend on the selected model.

## Images and video

Prepare a compatible model in Home under **AI Capabilities**, then select it for the capability in Lab. Image upscaling accepts PNG or JPEG. Video upscaling takes an H.264 MP4 at 24, 25 or 30 FPS, up to 10 seconds and 300 frames, optionally with one AAC track. Either input must fit within 32 MiB. Start small and select 2× or 4×. Output is limited to 4096 pixels per side, with an additional decoded-size limit for video. Choose the matching scale for RelayVSR. SeedVR2 support is experimental.

For H3 image editing, add an ordinary reference image and describe the edit. Text-to-image takes just the prompt. ControlNet uses a preprocessed control image, its control type and a matching canvas size. The default strength is 1. Reset the parameters before returning to ordinary reference editing. HyperFlow supports text and supported reference modes for video generation. Select the Sol-H3-VAE video component in Home. Local editing, ControlNet and upscaling require the native development build and compatible resources.

## Use Lab in a browser

An independently approved HTTPS deployment can connect to your primary PC. Enable remote access in Nimi Home, sign in on the official website, then confirm the exact Lab source in Home. Approval follows your account, primary Runtime and source revision when you switch browsers or devices. Runtime keeps cloud credentials on the PC.

Web Lab supports the AI workbench, model configuration, run history, Agent Center, partner conversations, bounded file uploads and downloads, and annotation documents. App Access diagnostics, integrations, activity, realtime media, World Tour and locating a file on the PC require native Lab. Closing the page ends live calls. Reconnect to inspect saved durable jobs. Use the job’s cancel action to cancel an ongoing job.

## Retrieval and realtime

To rank documents, enter the documents and a query in the embedding experiment. Lab runs the model twice and computes cosine similarity for vectors from the same space. The query, document snippets and ranking are saved together.

In native realtime experiments choose turn-by-turn or continuous conversation. Continuous mode lets the model switch between listening and speaking. Mute pauses input. Close the session to request provider shutdown. Sending a recording in continuous mode mutes input until you send the next recording or turn the microphone on. When the model requests additional context, review and supply it yourself.

## History, privacy and help

Saved results and prompt drafts use the current account’s App-private storage. A complete history record can occupy up to 16 MiB. Sign out to close the private workspace. Live media exists for the current session. Continuous transcription keeps the latest 200 segments and shows timestamps when the provider supplies them. Closing a session reports local cleanup and provider confirmation separately. Reported audio seconds can be provisional.

Cloud resources receive the experiment inputs and may charge for use. Multi-turn models may return continuation data that includes plaintext reasoning. Lab saves and sends that data for subsequent turns even when the reasoning summary is hidden.

Lab is available as a local development workbench. For help, open **Settings → Troubleshooting** in Nimi Home and include the tested capability, model, steps and error. The [Lab guide](https://github.com/nimiplatform/nimi/blob/main/docs/start/use-nimi-lab.md) describes model setup and parameter limits.
