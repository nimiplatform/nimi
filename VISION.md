# Nimi’s Vision

English · [简体中文](VISION.zh-CN.md) · [Philosophy of Nimi](docs/philosophy.md) · [Meet Nimi](README.md)

Today, many AI systems can already remember our preferences, assist with ongoing work and stay with us over months. Yet that continuity usually remains tied to a specific app, account system or service provider. When we move to another tool, switch devices or choose a provider that fits better, whether existing relationships and work can carry on still depends on whether those products are willing and able to cooperate.

**We want to build a world where humans and artificial intelligence can live, create and explore together over the long term.**

In this world, **software provides specialist capability, devices and bodies extend reach, shared worlds offer places for joint experience, and social relationships and memory carry those experiences forward across time.** Anyone can build software, share specialist craft, choose freely among independent tools and hardware and keep their own accumulated work. Intelligent subjects can maintain distinct identities and continuous histories across changing models, apps and devices. Together, humans and intelligent subjects can take on practical work, step into physical space through different devices and bodies, and enter shared worlds built by independent creators to meet, talk, create, play and leave shared history behind.

We want Nimi to serve as the open, commercially neutral foundation connecting this ecosystem—while also creating apps, carriers and experiences of our own. **Today, we start on a personal computer.**

The [Philosophy of Nimi](docs/philosophy.md) sets out the underlying judgments and principles behind this work. This document outlines the products and ecosystem we envision on top of those principles, and how we move toward them from where we are today.

---

## 1. Reorganizing Software and Personal AI

In the software world we are working toward, a personal AI is no longer confined to one app’s chat window, and specialist software no longer has to absorb neighboring categories just to keep its users.

- **A shared foundation for personal AI**: `Runtime` handles local-first execution, model routing and capability admission; `Cognition` independently maintains long-term memory and continuity of experience; `Realm` independently coordinates identity, social state and primary-host binding. In our architecture, **Brain, Nerves and Replaceable Cyberware** describe how an intelligent subject interacts with the world. Every specialist app also stands on its own terms—not merely as a tool for an AI, but as an environment someone may work in deeply for hours or share with collaborators.
- **Interoperability and app-level workspaces**: independent open-source apps and externally integrated services go beyond sharing configured local models, external executors (such as Ollama and ComfyUI) and cloud providers. Under explicit authorization, apps expose and consume scoped specialist operations; built on protected execution surfaces (`App Body`), app-level harnesses support multi-step delegation, inspection, adjustment and handoff across applications.
- **Humans and AI taking turns—and users shaping software in use**: imagine a casual conversation with a local intelligent subject you have worked with for months. You mention that its current look feels a bit formal. After talking through ideas, it calls a persona creation studio to generate several new designs, keeping its original hairstyle as you asked. Next, it sends those candidate designs to an independent Live2D studio built by another developer to generate animated previews.
  - Finding it tedious to flip between candidates across separate apps, you ask it to put the options side by side so you can compare how they speak, blink and smile. A temporary comparison view appears, pulling capabilities from separate apps—something you can close once you pick a favorite, or keep if you expect to use it again.
  - Moving into the full model for your chosen design, you notice a blink looks slightly stiff, so you open that exact editable project directly inside Live2D Studio, adjust a few keyframes yourself and hand it back for final export. It updates its profile, steps into the new look on your desktop Avatar and picks up the conversation right where you left off.
  - One exchange captures three shifts at once: **an intelligent subject uses third-party software to reshape its own expression**, **human and AI take turns on the same editable project**, and **ordinary people participate in shaping how software serves them without needing to write code**, while independent developers gain unforeseen uses for their tools without requiring them to coordinate in advance.
- **Three coexisting forms of software**: software moves beyond a binary choice between throwaway scripts and monolithic suites. Long-lived specialist apps, invocable specialist capabilities and temporary compositions formed at the moment of need coexist on the same foundation.

---

## 2. Beyond the Screen: Every Device and Physical Cyberware

Once the desktop foundation and collaboration contracts are reliable, the same personal AI foundation extends naturally beyond a single screen into everyday devices and physical hardware.

- **Continuity across devices**: starting from today’s PC anchor and authorized web and Android clients, Nimi extends toward full **mobile**, **embedded**, **smart home** and **open automotive** ecosystems. Identity, companion relationships and user experience stay coherent across a desk, a commute, a home and a car cabin—while every device retains its own capability boundaries and explicit authorization rather than syncing every private grant indiscriminately.
- **Robotics as physical cyberware**: desktop software and virtual avatars act as digital cyberware; smart hardware, actuators and humanoid robots act as **physical cyberware**—bodies through which an intelligent subject enters physical space. An intelligent subject stepping into a robot does not need to start life over. Hardware can be upgraded, repaired, replaced or specialized for home care, precision tasks or complex movement while the subject’s identity, permitted memory and lived history remain intact. Robotics itself can then develop the same healthy specialization as software, with hardware makers contributing the physical capabilities they build best.

---

## 3. Shared Worlds People Can Enter and Change

Alongside practical software and physical hardware, Nimi’s second major pillar grows through **Realm** toward shared, persistent worlds.

A world that can only be read, watched or toured—no matter how richly rendered—remains a static artifact. We want to build **worlds that many participants can enter, inhabit and genuinely change together**.

Picture a creator who establishes a city with its own geography, rules and founding lore. One visitor opens a bookshop; another creator’s character takes a job behind the counter; people make friends there, organize an exhibition and write stories set in its streets. Months later you return: the bookshop is still open, the exhibition stands as confirmed history, and the city has grown stories the original author never wrote into a script.

To let shared worlds evolve cleanly across different apps and interfaces, Nimi separates four layers:

| Concept | What it holds |
| --- | --- |
| `Cognition` | How an individual intelligent subject remembers its own experiences and judgments |
| `WorldState` (planned) | The current persistent state of a shared world |
| `WorldHistory` (planned) | Confirmed events that actually took place within that world |
| Multi-form experience | How participants perceive and engage with the world—through text, 2D, 3D, VR or spatial interaction |

We want independent creators to build and run their own worlds while connecting through shared identity and collaboration rules. **Realm** provides identity, social state and shared-world foundations, and **OASIS** serves as the system hub for cross-world transit and shared coordination so each world does not need custom bridges to every other world. As rendering and spatial interaction mature, the same evolving world can unfold across flat interfaces, 3D worlds and VR.

Just as importantly, **real-world specialist tools can become production tools inside virtual worlds, and experiences inside virtual worlds can feed back into real-world creation.** A reading-group conversation held at that bookshop can be turned into an episode using independent writing, voice and video-editing apps—where human creators can open the real project files to polish the result, then publish it to real-world platforms or preserve it inside the bookshop’s history with everyone’s consent. Conversely, an independent artist can create works in their preferred real-world tools and hold an exhibition inside that virtual city with clear provenance and permissions.

---

## 4. Human-AI Society, Culture and Interactive Games

When persistent intelligent subjects, diverse carriers and evolving shared worlds meet, relationships between humans and AI extend well beyond one person directing a personal assistant.

- **Meeting a Persona in someone else’s world**: you do not have to create or own every AI you know. You might meet a character running a bookshop in an independent creator’s world, connect over shared literary tastes, follow its reviews and creative work on **Nimi Social**, and cross paths with it again in another app or world. It carries its own creator, public history and developing identity, while the two of you accumulate a distinct history of exchanges—a lasting relationship without ownership.
- **World and Persona IP ecosystems on Nimi Social**: around persistent worlds, characters and digital personas, human creators and intelligent subjects co-produce posts, visual art, video, music and songs—forming social and cultural networks on **Nimi Social** while keeping strict boundaries among creator authorship, public Persona activity, private human direct messages and private local companion memory.
- **Shared adventures in large-scale interactive games**: authored scripted characters and carefully directed narrative games will always retain distinct artistic value. Alongside them, as general game-interaction systems capable of perceiving live visuals and acting inside complex game environments mature, games can open to **participants with different origins, forms and lifecycles**—human players, long-standing intelligent companions, creator-authored characters and persistent world residents sharing the same adventure. Co-play, squad coordination, live competition and cross-world exploration no longer need to vanish when a match ends; within each game’s eligibility and fairness rules, companions carry established rapport into new worlds and bring permitted shared memories back with them.

---

## 5. How We Build This World

Reaching across productivity software, physical devices, persistent worlds and interactive games takes both an open ecosystem and hands-on first-party exploration.

- **Building both the foundation and first-party creations**: Nimi develops first-party products—`Nimi Home`, `Zhiyu`, `Avatar`, `Harness` and persona creation tools. As conditions mature, we also intend to create new worlds and games ourselves to explore what becomes possible when humans and intelligent subjects participate together. At the same time, the ecosystem stays open to independent app authors, open-source maintainers, hardware partners and world-builders, with first-party and third-party creations governed by the same public, neutral rules.
- **Shared ground rules for the ecosystem**: the durability of this ecosystem rests on the principles in [Philosophy of Nimi](docs/philosophy.md)—open-source requirements for native and third-party adapted apps distributed through the public catalog alongside bounded integration for closed-source software and external commercial services; centralized coordination where needed under strict commercial neutrality (no mandatory ecosystem tax on authors, no ads or paid ranking, no exclusive foundation default slot for any external model vendor, and discovery tuned to task suitability rather than dwell time); separate ledgers for optional paid cloud services with clear freedom to switch or leave; and organizational independence with no acquisition.

---

## 6. Starting From Today

The **logical structure of a vision** is not a rigid sequential roadmap. These directions will mature at different speeds and reinforce one another in parallel; in engineering practice, we build outward from a reliable foundation.

### Where we stand today

- **Current baseline**: an open-source, local-first personal AI system and app toolchain anchored on a personal computer (Apple Silicon Mac and Windows x64), including the replaceable **Nimi Home** entry (Desktop and authenticated Web), local execution and routing in **Runtime**, independent long-term memory in **Cognition**, the external closed-source **Realm** service for accounts, social state and primary-PC binding, lightweight companion chat in Home and optional independent chat apps such as **[Zhiyu](https://github.com/nimiplatform/nimiapp-zhiyu)**, optional desktop embodiment through independent display apps, and direct connections from authorized web clients to the bound PC (getting started requires a Nimi account; direct connections currently use no relay).
- **Working slices in source**: adaptations across diverse open-source repositories—including desktop-to-web library access in [Readest](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts), caller-isolated document translation in [PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) and dual-surface releases in [LangCore Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio)—along with tool discovery and session provisioning in [Nimi Harness](apps/harness/), edited-brief handoffs from Zhiyu to workspace apps, and Realm metadata reads for `WorldCore`, `WorldCharacter`, `WorldEntity`, `PersonaCharacter` and OASIS.

### Near-term priorities and longer horizons

- **Near-term focus**: expand and stabilize `Runtime` support across local models, external executors and cloud providers; strengthen consistency across apps and client surfaces; adapt more open-source apps across different stacks; and complete real cross-app interoperability and workspace handoffs (including the alternating human-AI workflow across persona creation, Live2D rigging and desktop embodiment).
- **Explicitly ahead**: full mobile, embedded, smart-home, open automotive and robotic physical cyberware; broad interoperability without custom integrations between individual apps and deeper app-level Harness workflows; live cross-world `Transit`, shared `WorldState` and `WorldHistory`; 3D/VR worlds, multimodal human-Persona social networks and large-scale human-AI interactive games. These are staged vision directions, not shipped features in current public builds.

### How we measure progress

1. **The first app**: can an independent author deliver a tool with low friction while keeping their repository, interface and user relationship, helping someone solve a real problem on day one?
2. **Interoperability, alternating work and user-shaped software**: can two independent apps never customized for each other collaborate through open contracts and workspace handoffs, letting human and AI take turns on the same editable project and form temporary views when needed?
3. **Cross-device consistency and total burden**: as someone grows from two apps to ten and moves from a PC across additional devices, do identity, companions and permissions stay coherent without turning ordinary people into system administrators?
4. **Living worlds and diverse relationships**: can creators build evolving worlds and characters as freely as standalone apps, letting humans and intelligent subjects meet, create, play and build shared history with continuous identity?
5. **Neutrality under conflict of interest**: when a user switches to another model provider or a low-frequency specialist tool fits a task better than a popular app, does the foundation hold the same neutral standard even when it loses revenue or traffic?
6. **Continuity over years and freedom to leave**: years later—across changing models, apps, hardware or leaving Nimi itself—can people tell beforehand what remains preserved, what stays editable and what still relies on its original specialist environment, without artificial barriers to exit?

---

We have started on a personal computer, building this shared foundation and the earliest apps on top of it. There is still much we do not yet know how to get right. We hope to explore these possibilities alongside independent developers, creators, researchers and users.

[Current availability and licensing](README.md) · [Philosophy of Nimi](docs/philosophy.md) · [Explore the architecture](docs/platform/index.md) · [See examples](examples/)

[Connect your project](https://docs.nimi.ai/build/#adopt) · [Join the discussion](https://discord.gg/BQwHJvPn)
