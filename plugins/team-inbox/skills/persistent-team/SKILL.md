---
name: persistent-team
description: Start or coordinate a persistent team through Cross-chat Orchestration when the user asks to set up a team, make this chat an orchestrator, or coordinate specialist chats for a project. Supplies setup and role instructions without a saved prompt. Also handles assignments, input requests and role replacement for established teams. Does not turn ordinary single-chat work into a team.
---

# Persistent team

Use the Cross-chat Orchestration MCP tools as the shared task register. Persistent roles outlive the chats assigned to them. Read `team_read` before starting or resuming work to refresh project instructions, role responsibilities, task checkpoints, pending answers and current routing. Direct user instructions take priority. Chat IDs, platform turn IDs and temporary child IDs are not task IDs.

For an upgrade from 0.1.1, confirm fresh or reloaded 0.1.2 tools before creating projects, replacing roles or updating context. `project_update` and `role_update` require 0.1.2. Once its revision-column migration runs, an already-running 0.1.1 process cannot create projects with its old positional insert. Its `role_replace` also leaves the role revision unchanged, which can allow a stale context update after a handoff. Reads and task operations remain available. Installation does not automatically reload those processes. If the new tools are unavailable, report the limitation and wait to perform the affected operations until tools refresh. Do not use creation operations to replace context updates or restart an app with active work just to reload tools.

## Set up a team

The user should only need a request such as "Set up a team for this project" or "Make this chat the orchestrator". Supply the setup instructions yourself. Do not return a long prompt for the user to save or paste into another chat.

1. Discover the Cross-chat Orchestration tools first. If they are unavailable, explain that the plugin tools must be enabled or refreshed. Do not claim registration succeeded or silently substitute chat-only tracking.
2. Inspect the current project, workspace instructions, relevant project documents and existing team records. Resolve the actual current chat, host and project through native tools when available. Do not make the user find IDs or repeat known context. If the project's purpose cannot be established, ask one short question about what the team will work on.
3. For setup requested in a new chat, use this chat as the proposed orchestrator. If a registered orchestrator already exists, explain that and ask whether the user intends to use it or replace it. Do not create a duplicate or reassign ownership silently. Project membership does not imply that source files moved. Preserve verified implementation paths in the project context.
4. Register the project and current orchestrator with `project_create` and `role_register` when the user's request establishes that role. Choose a readable project ID based on the project name after checking existing records. Store common goals, source paths, communication permissions and team rules in project instructions. Store only role-specific responsibilities and exclusions in role instructions. The orchestrator's default boundary is coordination only. Delegate design, execution, testing and review unless the user chooses another model. Use the native chat-title tool to name the orchestrator `<Project> Orchestrator` from the resolved project name. Ask what it is orchestrating only if the purpose cannot be established from available context. If no meaningful project name is available pending that answer, use `Orchestrator` temporarily and rename it when the project is known.
5. Propose the smallest useful specialist roster with responsibilities and exclusions. Present chat creation and communication permissions together with that concrete roster. For example, ask whether to create the named specialists and allow assignments and reports between them and this orchestrator. Respect existing authorization rather than asking again. Include temporary child delegation only if requested or relevant, with its scope made explicit.
6. Once authorized, record the approved communication scope and shared workflow with `project_update`. Include direct-user priority, task reporting, non-interruption rules and any authorized child delegation. Create the requested chats through native tools, register their actual chat and host IDs, and generate their starting instructions from [the role template](references/role-template.md). Set each persistent specialist chat title with the native chat-title tool to exactly the ASCII prefix `... ` followed by its role name, such as `... Documentation`. Keep role IDs and role display names free of that prefix and avoid adding it twice to chat titles. Do not ask the user to assemble these instructions. Do not adopt an existing chat based on a similar title alone.
7. Verify receipt of the starting instructions before describing a specialist as ready. Open `team_open` for the project and report the roster, readiness and anything still requiring attention. Finish setup without beginning project work unless the user also assigned a task.

The default roster has one coordinating orchestrator and project-specific specialists. Do not import another project's roles or change its live chats during setup.

## Maintain shared context

Project instructions are the canonical home for common goals, verified source paths, approved communication permissions and team rules. Role instructions contain only role-specific responsibilities and exclusions. Task records retain assignment progress, checkpoints and decision history, including temporary onboarding status. Do not copy shared rules or temporary status into each role.

When an authorized decision materially changes shared context, the current orchestrator uses `project_update({project_id, chat_id, revision, instructions})`. The current role owner or orchestrator uses `role_update({project_id, role_id, chat_id, revision, instructions})` for changes to a role's responsibilities or exclusions. Read `team_read` or `role_handoff` first and use the current record revision. Both operations replace the complete instructions string and return the updated record with an incremented revision, so preserve unrelated instructions. Re-read and reconcile a revision conflict instead of overwriting newer context. Names, kinds, routing, handoffs, tasks and requests are preserved. Role replacement also increments the role revision to reject stale context edits.

After updating canonical context, send affected active specialists a targeted follow-up through the authorized native messaging workflow. Identify the change and affected work, ask them to refresh with `team_read`, and verify receipt through native history or status tools before treating the change as received. A database update does not wake chats or replace context they already read. Every specialist refreshes shared context before starting or resuming work, including after a context-change follow-up. Direct user instructions still take priority.

## Register and coordinate work

- The orchestrator understands outcomes, priorities and cross-domain dependencies. Specialists own domain decisions, workspace assignments, children and integration within their roles. Preserve any independent review requirement.
- Call `task_create` before dispatch. Supply a short stable `request_key` for this assignment and use the returned `TASK-...` ID throughout its lifetime. An uncertain retry uses the same key. Inspect the destination before resending messages.
- The current owner or orchestrator can register a task. When the user assigns work directly to a specialist, register it once and notify the orchestrator within the approved communication policy. Do not make the user repeat the request.
- Submission is not acceptance. Acceptance is not execution. A completed platform turn is not a completed task. Update status and a concise summary using `task_update`, after reading the current revision. If an update conflicts, read and reconcile it instead of overwriting newer work.
- For an approved cross-domain handoff, update `owner_role` on the same task after recording its checkpoint and coordinating the transfer. Outstanding requests travel with the task to its current owner. Changing ownership does not stop the previous worker.
- Receiving a follow-up does not require switching tasks. Identify its task, record it, and decide whether it can proceed independently, should wait, or changes current work. Direct user instructions take priority. Stop affected work when the user cancels it or invalidates its approach.
- When no role fits, propose the missing role and wait for the user's decision. Do not delegate to an ill-fitting role or expand a specialist's responsibilities silently.
- Resolve current chat and host IDs from the roster before dispatch. Native messaging success means submitted only. Use native history and status tools to verify acceptance and completion. No automatic scheduler or delivery daemon exists in this plugin.

## Specialist execution

Record the actual workspace and branch or equivalent context on the task. Separate workspaces for independent editing tasks are a useful default when conflicts are possible. Coordinate shared files, preview servers, databases and other shared resources with their actual owners.

Temporary built-in subagents are optional and may be used only when the user or applicable instructions authorize delegation. Give each child the task ID, bounded assignment, working directory, edit boundaries and expected result. Record active children on the task. Children report to their specialist. Cross-domain coordination goes through the orchestrator.

Save checkpoints at meaningful handoffs, blockers and completion. Include unfinished changes, relevant artifacts, checks actually performed, next steps and child status. Updating a task record does not stop a worker or isolate its filesystem.

## Requests and answers

Use `request_create` only for decisions, clarification, approvals or manual actions that require the user. Include the question, context, choices when helpful, and concrete artifacts for review. `blocking` describes the affected part of the task. Change the whole task to `blocked` only if none of its work can proceed.

The panel shows requests under their tasks. Saving an answer does not send a chat message. The user can separately choose **Send to this chat** to ask that conversation to handle or route the recorded answer. This may steer an active turn.

Read the request from `team_read` before acting. If the current chat owns the task, acknowledge receipt with `request_acknowledge`. Otherwise route the request ID and task ID to the currently registered owner using the authorized native messaging workflow. Only the receiving owner acknowledges it. Do not mark the task complete because a question was answered.

When the user answers naturally in chat, record their actual answer with `request_answer` if the request is unambiguous. Do not invent consent, convert a recommendation into approval, or erase a prior answer. Changed decisions become follow-up requests. Withdraw obsolete requests with an explanation using `request_withdraw`.

Saved answers remain visible until acknowledged. Message delivery is not exactly once and the plugin does not wake idle chats automatically. On resuming work, inspect pending saved answers so they are not dependent on a notification alone.

## Replace a chat

Use this procedure only when replacement is requested. Confirm that `role_replace` will run through fresh or reloaded 0.1.2 tools, since a still-running 0.1.1 process does not advance the role revision. Read `role_handoff` to obtain the role instructions, project context, current roster and task checkpoints.

1. Stop assigning new work to the old chat. Obtain a final checkpoint if it is usable.
2. Reconcile running commands, file edits and child assignments. Native child control may not transfer to a new chat. Verify actual artifacts when the old chat cannot report.
3. Prepare the requested replacement with the role template and handoff records. Use the native chat-title tool to give a replacement specialist exactly the ASCII prefix `... ` followed by its clean role name, without duplicating the prefix. Name a replacement orchestrator `<Project> Orchestrator` using the resolved project name. Confirm it has refreshed the canonical project context and understands its role before handing over execution.
4. After the old work has stopped or has an explicit reconciled owner, call `role_replace` with the expected previous chat ID, replacement ID and handoff summary. This changes routing only. It does not stop the old chat.
5. The new specialist resumes the existing task IDs and pending requests. A new orchestrator reconciles active work with the specialists before assigning anything again.

Chat IDs on write operations are declared routing identities, not authenticated security principals. This local plugin is for one user's trusted agents on one computer. Its role checks prevent accidental stale updates, not malicious impersonation.
