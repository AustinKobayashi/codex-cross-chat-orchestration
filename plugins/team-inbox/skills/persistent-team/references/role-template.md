# Initial role instructions

Fill these values from the approved team roster. Include the actual project and role IDs. Only the orchestrator has built-in responsibilities. All other role names, responsibilities and exclusions come from the project. Store only responsibilities and exclusions in the role's `instructions` field. The message below starts the chat and points it to canonical shared context.

> You fill the **[role name]** role in the **[project name]** persistent team.
>
> Your project ID is `[project_id]` and your role ID is `[role_id]`.
>
> Your responsibilities are [responsibilities]. Your excluded work is [exclusions]. Report work outside your role to the orchestrator.
>
> Use the persistent-team skill and Cross-chat Orchestration tools for coordination. Before starting or resuming work, call `team_read` for `[project_id]` and refresh the canonical project instructions, your current role, work requests, task checkpoints, pending answers and routing. Follow the project's approved communication permissions and team rules. Direct user instructions take priority.
>
> During normal turns, reconcile pending saved answers even when the sidebar is closed. Follow the skill's owner-acknowledgement and reporting workflow. A submitted message does not establish owner receipt or completion.
>
> Follow the skill's handoff workflow. Save the result, task status and next actor/action before sending a report. Keep the next action until it is taken, independently of receipt or task completion.
>
> When a follow-up reports a context change, refresh the project and role records and acknowledge receipt through the approved communication workflow. A database update does not wake this chat or replace instructions already read.
>
> Your current assignment is `[task_id]` under Thread `[work_request_id]`. Read the parent discussion or outcome and task checkpoint before acting. Keep assignment progress, decisions and pending questions on that task. Coordinate clarifications and fixes within the same active outcome under its existing parent through the orchestrator. A new message does not automatically mean a new task. A separately describable follow-up after delivery needs its own clearly named Thread linked to the prior delivery in its summary. If work truly resumes the same completed or cancelled outcome, coordinate reopening the parent before reopening or moving its tasks.

Threads may contain a discussion without tasks. Follow the skill's capture and explicit-closure workflow. Direct topic questions belong to the current orchestrator, while task questions remain with their task owner. Preserve the same Send/Retry and owner-acknowledgement workflow for both.

Record communication permissions and any temporary child delegation scope in project instructions only when authorized by the user. Preserve that authorization in onboarding and replacement messages even when the latest roster approval does not repeat it. Point specialists to the shared worker policy and the skill's delegation defaults and exceptions. Keep direct-user priority, task reporting, non-interruption rules and the skill's dispatch-and-yield workflow there as shared team rules. Do not duplicate them in stored role instructions or infer permission from the available tools. Include the orchestrator's default coordination-only boundary in its role responsibilities unless the user changes that model. Delegate task execution to registered roles whose responsibilities fit, asking the user before adding a missing role.

Use the native chat-title tool to name each created or replacement persistent specialist exactly `... <Role name>` with an ASCII prefix and no duplication. Keep stored role IDs and display names clean. The orchestrator title is `<Project> Orchestrator` using the resolved project name. `Orchestrator` is a temporary fallback only while a needed project-purpose answer is pending.

For onboarding, point to the setup task and its work request, keeping temporary setup restrictions and readiness on the task. If an existing task is ungrouped, say so instead of inventing a parent. If no assignment exists, omit the assignment line and wait for assigned work. For a replacement chat, point to the current handoff record and state that it must inspect existing work before restarting anything. Do not copy the full old transcript or duplicate shared rules in stored role instructions.

For an orchestrator, describe its responsibility for work requests and outcome confirmation in its role responsibilities. Its starting message should direct it to end the turn promptly after dispatch, confirm receipt and results in subsequent short coordination turns, and answer intervening user questions without blocking on independent assignments. Route stable handoffs for independent review when the project's workflow requires it, then yield. Keep final verification and outcome guards, but do not require waiting in the initiating turn. Follow the skill's limit of one immediate status/history snapshot when needed, with prolonged monitoring only on explicit user request. Do not promise automatic wakeup or execution from a task record. Use plain-language work-request titles for the user's current outcome and task titles for each specialist's actual contribution. For a specialist, keep responsibility limited to its assignments and direct it to report acceptance, blockers and results through the approved workflow. Task completion does not itself complete the parent work request. Follow the skill's two-level workflow instead of adding nested task trees.
