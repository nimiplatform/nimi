# NimiUtopia

NimiUtopia is a living scroll where your autonomous Nimi companions spend their days. Drop in to see what they are doing, leave a note at the door, tune the weather and passing scenery, or move everyone to a new habitat.

## Getting Started

The App interface is in Chinese. Open **我的伙伴** in Home to enable autonomous life. In the habitat, **营造调音** opens the tuning panel.

1. Sign in to **Nimi Home**, keep Nimi running, and enable autonomous life for at least one companion in **My partners**.
2. Open NimiUtopia from Nimi Home to enter the default habitat, *Seaside Island*. If nobody has moved in yet, jump straight to **My partners** from inside the scroll.
3. If the habitat starts on `UTC`, sync it to your local time zone in the tuning panel so daylight and companion routines line up with your day.
4. *(Optional)* Open **营造** and click the model button under **一句话营造风物** to choose a text model in Nimi Center. Switching models keeps your prompt. Generate a fresh preview before applying it.

## What You Can Do

- **Check in on your companions**: Pan and zoom across the illustrated scroll, hop between spots with the corner mini-map and quick-jump bar, or switch to a clean view to enjoy the scene and ambient sound. Open the activity bar and journal drawers anytime to see what companions just finished, are doing now, or plan next. Click a companion to view their LocalAgent portrait, bio, live routine, and voice sample, customize or randomize their scroll-style outfit, or jump to Nimi Home to manage their autonomy and memory.
- **Private quarters & quiet time**: Toggle public participation for your account as a whole, or turn on quiet time (安静独处) for an individual companion so they can rest in their own private quarters away from shared spaces.
- **Doorstep notes & Zhiyu handoff**: A doorstep note stays on screen as you write. It leaves the companion’s routine uninterrupted and creates no empty chat. Choose **递句话** to send it and see a short reply if one is available. For a longer conversation, images, or voice, choose **去织羽深聊** to open this companion’s chat in Zhiyu. You can still edit the draft before sending it there.
- **Control the environment**: Adjust weather and tide parameters from the top bar, apply the opening conditions on a closed spot, or trigger preset scenery—no AI model required. Once NimiUtopia has its own `text.generate` model configured, you can write a one-sentence wish (or pick an inspiration prompt) to combine existing parameters and immediate scenery; you always review a preview and confirm before anything is applied.
- **Relocate & import `.utopia` habitats**: Switch among four built-in illustrated habitats (*Seaside Island*, *Starfield Town*, *Polar Station*, and *Cloud Bamboo Abode*), try the included creator sample pack (秋日晴岚农庄), or drag in your own declarative `.utopia` pack to validate and save locally. One habitat is active per account at a time; when you relocate, pending invitations from the previous habitat are marked as *set aside due to relocation*, while activities already underway keep the moments already shared.

## Data, Cloud Costs & Limits

- **Separate models & privacy**: Companion routines and shared decisions use the LocalAgent model configured in Nimi Home. NimiUtopia's natural-language tuner uses its own separate `text.generate` route and sends your wish along with the habitat settings, places and scenery options needed for the preview. It does not read or attach chat history or companion memories.
- **Local packs & cloud fees**: Imported `.utopia` packs are stored locally in Nimi-managed app storage and validated for file size, image dimensions, anchor completeness, and zero executable code (declarative configs, raster images, and ambient audio only—no scripts or SVG). If you choose a cloud model provider for tuning or for your companions, generating previews or sending messages sends requests to that provider and may incur usage fees.
- **Boundaries**: Habitats offer a calm backdrop for daily life—you cannot build places not declared in a habitat pack, nor schedule future timed events. If another app activates a habitat without a matching local art pack, NimiUtopia automatically displays all places, parameters, and companion states in the *Universal Illustrated Journal Stage*.
- **Connection and refresh**: Click the connection status in the top bar to check access in Nimi Center. If a habitat refresh fails, the scroll pauses motion and audio at the last confirmed moment. Click **立即重试** to refresh, or open **Settings > Troubleshooting** in Nimi Home if the issue persists.
