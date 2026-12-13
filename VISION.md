# What happens after someone builds a useful little tool?

English · [简体中文](VISION.zh-CN.md) · [Nimi](README.md)

A teacher makes a tool that turns a passage into a pronunciation exercise. It solves a problem for six students. A colleague sees it and asks two questions.

*Can I use it with my class?*

*Could it work inside the reader we already use?*

The first question turns a personal project into software someone else has to trust. The second gives that project a life its author never planned.

We’re building **Nimi** so that more people can say yes to both.

## A small audience can be enough

AI can help a teacher build a working prototype. The next student still has a different computer, a different voice model and a recording they may want to keep private. Someone has to handle installation, credentials, permissions and updates. Much of that work costs the same whether the tool serves six people or six thousand.

We want the author to be able to spend the next afternoon improving the exercise. A useful tool should be free to stay small.

That’s why we work on the whole journey from a GitHub repository to another person’s computer. An author can bring an existing project, keep its interface and release history, declare the AI capabilities it needs, and use shared tools to package and distribute it. Users can choose a compatible model they already have. The author still decides what a good exercise looks like and whether the result is good enough to share.

## What should survive a change of tools?

People change editors, screens and models for different reasons. They rarely intend to give up everything they learned along the way.

Your AI setup and companions should outlive any single app. In Nimi, the models you choose and the companions you work with travel across apps while every app keeps its own choices and private storage.

Continuity requires discretion. A companion might remember how you prefer to practice a language. The app preparing an exercise should be able to work with that approved preference without receiving the transcript of a private conversation. You should also be able to correct or forget a detail at any time—even while an app is waiting on a tool to finish—and have that choice take effect cleanly.

## An app can be a destination and a capability

A reader can have a carefully designed library and years of work behind its typography. A translation app can specialize in preserving the layout of a scientific paper. Each has a reason to exist on its own. With permission, each can also offer selected operations to other apps.

This is where the teacher’s second question gets interesting. Could a reader make a pronunciation exercise available next to a passage, using a tool built by someone who never worked on that reader? Could a student take the result elsewhere? Who should be able to hear the recording?

These patterns are already working in code. [Readest](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) exposes library operations to its web client. [Harness](apps/harness/) discovers authorized tools and offers workspace sessions of its own. From Zhiyu, you can hand an edited brief to a selected workspace app while the receiving app stays responsible for its work.

The larger goal is making independent apps compose naturally without authors having to anticipate each other. Whether an app uses AI to coordinate a task or calls another app directly, the user should always know who did the work, inspect the result in the original app, and revoke access whenever they choose.

## Beyond the desk

The PC is our anchor, and authorized browser or Android clients already connect to it directly without a cloud relay. From that foundation, the same permissioned model extends beyond the desk—to a sensor in a room, a display in a vehicle, or an interface assembled on demand from several long-lived apps for a single task. Each surface brings its own permissions and clean handling for lost connections, keeping control with the person who owns the machine.

## How we’ll know we’re making progress

- Can an independent author ship a useful tool and keep control of its design, repository and relationship with users?
- When someone adds a second app, does something they already use become more useful?
- Can they see what will leave their computer, deny an operation, change a model or remove an app without losing unrelated work?
- Can the next author build on what we learned without repeating the same integration work?

We welcome people who want to investigate these questions over time. Bring a project that’s hard to share, a collaboration you wish two apps could support, or an example where our assumptions break down.

[Explore working examples](examples/) · [Connect your project](https://docs.nimi.ai/build/#adopt) · [Discuss Nimi](https://discord.gg/BQwHJvPn) · [Current availability and open-source scope](README.md)
