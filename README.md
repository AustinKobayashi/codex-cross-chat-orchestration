# Codex Cross-chat Orchestration

A local Codex plugin that groups user outcomes into work requests with specialist tasks and keeps questions and approvals on the tasks that need them.

Requires Node.js 24.18 or newer and Codex with plugin support. From the repository root, build and install locally.

```sh
npm ci
npm run build
npm test
codex plugin marketplace add .
codex plugin add team-inbox@persistent-team-local
```

Open a new chat, then ask "Set up a team for this project". Do not restart an app with active work just to reload tools.

See the [coordination skill](plugins/team-inbox/skills/persistent-team/SKILL.md) for setup, upgrades and team workflows. Grouped-task writes require fresh or reloaded 0.1.3 processes.

The local package includes an advisory orchestrator reminder on prompt submission. The user must review and trust its hook before it runs. See [reminder setup and limits](plugins/team-inbox/skills/persistent-team/SKILL.md#orchestrator-reminder).

Fork the repository and open a pull request to contribute. AustinKobayashi's approval is required before merging.
