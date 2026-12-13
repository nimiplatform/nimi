# Connect a React Native WebRTC peer

Use this adapter if your React Native application already handles sign-in and needs a WebRTC connection to a user's PC. It supplies a peer for `@nimiplatform/sdk/runtime/remote`. Your App supplies the UI, account flow and native callbacks.

**Building an Android App with Capacitor?** Start with [Connect an Android App](../../docs/start/connect-android-app.md). [Zhiyu's Android build](../../apps/zhiyu/README.md#android-development--release) uses `@nimiplatform/app-shell/mobile` and the `NimiAppAccess` plugin.

## Connect the adapter

1. Register your mobile source. Use a verified `android-app-link` for distribution or `android-dev-scheme` for local development only. A Web registration cannot authorize a native App.
2. Link `react-native-get-random-values` and [react-native-webrtc](https://github.com/react-native-webrtc/react-native-webrtc) in a native build. An ordinary browser preview or Expo Go cannot load those native dependencies.
3. Complete the official browser sign-in and callback. Use the current sign-in attempt as `currentUserContext` in a Nimi-only App. Accept the user's Nimi identity only from the verified Realm result.
4. Pass [createReactNativeRuntimePeer](src/index.ts) as `peerFactory` to `connectRemoteRuntime`. Check that the connection reaches the bound primary PC and that the session has the expected App role before making a call.

The adapter supplies secure random values, ICE candidate events, the main `createDataChannel` and optional `createTunnelChannel` for `pc-app-tunnel`. It uses the same SDK discovery, message framing and per-App model settings as Web. It cannot grant access, relay AI traffic or run a second Runtime.

## Check compatibility

Install this reference in a separate workspace so its React Native peers stay independent of Desktop and Web. To test with the SDK from the Nimi repository, run this at the repository root.

```bash
node scripts/prepare-docs-mobile-reference.mjs
```

In the temporary directory printed by the script, run the following. Generate a fresh copy after changing the SDK archive.

```bash
pnpm install --no-frozen-lockfile
pnpm check
```

This checks TypeScript against the SDK and WebRTC declarations. To verify the mobile experience, build the native App, confirm the registered callback on the device, and exercise a direct connection and a real request.
