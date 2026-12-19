<p align="center">
  <img src="docs/assets/readme/actspace-agent-wordmark.png" alt="ActSpace" width="640">
</p>

<p align="center">
  <b>A self-evolving space for agents to run in</b><br>
  Adapt to what changes. Every problem has its space.
</p>

<p align="center"><a href="README.md">简体中文</a> · <b>English</b></p>

<p align="center">
  <a href="https://www.actspace.top/">Website</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#expect-fast-change">Expect fast change</a> ·
  <a href="#open-problems">Open problems</a> ·
  <a href="docs/design-docs/index.md">Design docs</a> ·
  <a href="#license">Apache-2.0</a>
</p>

<p align="center">
  <img src="docs/assets/readme/home.png" alt="The ActSpace main window" width="920">
</p>

> The website and the documents linked from this page are in Chinese.

## What is ActSpace

**Act + Space = a space to run in.** Developers call it a harness: everything outside the model that the model runs on.

ActSpace is a local-first agent workbench that starts from a coding agent. Tools, context and behavior are all plugins, and every part can be swapped, so the same agent can grow into a different shape for a different problem.

It is working on three things:

| Direction | What it does | Status |
|---|---|---|
| Context engine | Plugins assemble what is sent to the model on every request, then disclose and compact it as the conversation grows. The context panel, the run trajectory, usage and cost are all visible. | Shipped |
| Harness self-evolution | An agent opens a branch in the plugin repository and adds, removes or edits its own tools and prompts. A change is checked and evaluated, goes live only after you approve it, and is rolled back if it breaks. | In progress |
| Actor and Space | In a scenario, an agent grows into a specialized Actor. For a bigger problem, a Space brings Actors together and you talk only to the coordinator agent. Members can run on this machine or on a server, and Claude Code and Codex can be members too. | In progress |

The desktop app (macOS, Windows, Linux) and the browser / PWA client connect to the same standalone service, which can also be installed on a Linux server. There is a one-shot command line as well. Data stays on your machine in `~/.actspace/`, and model requests go to the provider you configure. For features, see the [website docs](https://www.actspace.top/docs/), the [changelog](docs/releases/feature-release-notes.md) and the [roadmap](docs/roadmap.md).

## Expect fast change

I am building ActSpace alone, and it is still an exploration: I am trying to find the shape a harness will have in the future. So it moves fast, and breaking changes can happen.

One thing stayed with me from the article on how Codex was born: even when an approach had become what everyone agreed on, Codex did not hold on to it, and did what it believed was right instead. To me, today's [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) feels a bit like that agreed-on approach: it is the shape people accept, and ActSpace has learned a lot from it. But if it is not the best shape for the harness of the future, I will tear mine down and rebuild it.

To avoid disrupting people who already use ActSpace, I put a [tag](https://github.com/WakeUp-Jin/actspace-agent/tags) on the last commit before every big change. If you do not like the new shape, fork from that tag, keep iterating your own way, and build a harness core that is yours.

## Getting started

**Download.** Pick the package for your system on the [Releases](https://github.com/WakeUp-Jin/actspace-agent/releases) page: a portable ZIP for Windows x64, a DMG for macOS (Apple silicon and Intel), or a tar.gz for Linux x64. The Windows package is unsigned and the macOS package is ad-hoc signed and not notarized, so the system may warn you on first launch. Verify the download with `SHA256SUMS`. Each release's notes say how to start the app on each system. Then add a connection under Settings › Models and start a conversation.

**Run from source.** You need Node.js 22 and the pnpm version the repository pins:

```sh
git clone https://github.com/WakeUp-Jin/actspace-agent.git
cd actspace-agent
pnpm install
pnpm dev:log
```

For updating and backing up the Windows portable build, the home directory and credentials in development, the command line, checks and packaging, see [Installation and local development](docs/GETTING_STARTED.md).

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/assets/readme/tool-permission2.png" width="100%" alt="Tool calls and an approval request"><br><sub>Tool calls and approvals</sub></td>
    <td align="center"><img src="docs/assets/readme/usage2.png" width="100%" alt="Usage statistics"><br><sub>Usage and cache statistics</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/assets/readme/context-controle.png" width="100%" alt="The context panel"><br><sub>A request's context, broken down</sub></td>
    <td align="center"><img src="docs/assets/readme/review3.png" width="100%" alt="Review"><br><sub>Review</sub></td>
  </tr>
</table>

## Open problems

Part of ActSpace is my field report on building agent applications: the problems I ran into, what I thought, how I solved them, and what I still cannot solve. The parts I have worked out are in [`docs/learnings/`](docs/learnings/README.md) (more than two hundred notes) and on the [blog](https://www.actspace.top/blog/). Below are the problems that still have no good answer, offered as research directions to anyone else building on large models.

- **How do you prove a change made the harness better?** Today Harbor runs tasks in containers and compares the old and new versions. The hard part is where the tasks come from: I do not know how to build a task set that represents each agent's own scenario. It is also expensive: one measured evaluation that included public tasks ran 26 trials and used about 88 million tokens. ([Evaluation framework](docs/design-docs/自进化的方案设计/评估-V2-框架.md))
- **How do you find problems in real use?** On a schedule, the Harness engineer (an agent) reads one agent's past sessions, metrics and improvement history, and decides for itself what counts as a problem. Every step exists, but no improvement has yet gone all the way from a real session to going live. ([Finding problems](docs/design-docs/自进化的方案设计/V4-03-自我改进-发现问题.md))
- **How does self-improvement become recursive?** The final goal is recursive self-improvement, but I cannot yet say what "recursive" means here or what would produce it. My only idea so far is to give the engineer an experience library: what was changed before, why, and whether it helped. ([Self-improvement overview](docs/design-docs/自进化的方案设计/V4-01-自我改进-总纲.md))
- **How small can the kernel be?** What gets installed on a server is a small default set of plugins (the seed), which then grows through self-evolution. What should be given up front and what should be left for the model to grow is unsettled. [FreeHand](https://github.com/microsoft/FreeHand) gives an extreme answer: one `bash` tool and a runtime description of about 200 words. ([Seed agent and the "hand"](docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md))
- **What keeps coordination in check when several agents work together?** "Delegate more, do less yourself" is only written in the coordinator's prompt, and the model often does the work itself. Two agents can message each other without stopping. Agents update task status on the shared board themselves, so the board can drift from reality. ([Things to watch](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md), L7, L12, L24)
- **How does a long-running agent remember things?** A work log that grows too long is compacted, and compaction loses detail. A Space and its coordinator have no memory, only one work log that gets compacted. The memory module is still on the roadmap. ([Things to watch](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md), L19, L20; [Context compaction](docs/design-docs/上下文管理引擎设计/agent-context-compaction.md))
- **What do you do about instructions hidden in outside content?** Messages from Feishu, email and GitHub enter the agent's context. There are three lines of defense today: filtering, marking the content as external, and keeping approvals as strict as before. They are defenses, not guarantees. ([Things to watch](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md), L13; [Subscriptions](docs/design-docs/多智能体协作/agent-space-V1-06-订阅.md))

If you are working on one of these, come and talk in [Issues](https://github.com/WakeUp-Jin/actspace-agent/issues) or [Discussions](https://github.com/WakeUp-Jin/actspace-agent/discussions).

## Architecture

```text
desktop / web -> Host protocol -> agent-host -> agent-service
CLI run -> headless -> agent-service
agent-service -> domain packages -> shared
runtime --(Host capability)--> browser-bridge
```

The repository is a single `pnpm workspace`: `apps/` holds the desktop app, the command line, the web / PWA client and the website; `packages/<capability>/<package>` are plugin packages whose lifecycle Cordis manages; `browser-bridge/` is a separate Go program and Chrome extension.

- [Architecture overview](docs/ARCHITECTURE.md)
- [Package map](packages/README.md)
- [Design doc index](docs/design-docs/index.md)
- [Agent Host setup and connection](docs/design-docs/agent-plugin-runtime/agent-host-guide.md)
- [Documentation map](docs/README.md)
- [Contributing](CONTRIBUTING.md)

## A few words

<p align="center">
  <img src="docs/assets/readme/space-people.png" alt="ActSpace" width="100%">
</p>

I like many of the agent products out there, and I also want a space of my own that I can keep building the way I think it should be: one that gives the model clear context, reliable tools and execution boundaries that can be verified.

However the app changes, ActSpace will try to stay **simple and clean, with context and cost under control**.

<hr/>

<p align="center">「不诱于誉，不恐于诽，率道而行，端然正己。」<br><sub>Not lured by praise, not cowed by slander: follow the Way, and keep yourself upright. (Xunzi)</sub></p>

## Acknowledgements

- [A Practical Guide to Context Engineering](https://github.com/WakeUp-Jin/Practical-Guide-to-Context-Engineering)
- [agent-harness-dev](https://github.com/WakeUp-Jin/agent-harness-dev)
- [code-develop-harness-init](https://github.com/WakeUp-Jin/code-develop-harness-init)
- [The Linux.Do community](https://linux.do/latest)

## License

ActSpace is licensed under the [Apache License 2.0](LICENSE). Commercial use, modification and distribution are allowed; when you distribute it, keep the license, the copyright notice and the attribution in [NOTICE](NOTICE).
