# Initial role instructions

Fill these values from the approved team roster. Include the actual project and role IDs. Responsibilities and exclusions come from the project, not a fixed software-specific roster. Store only those responsibilities and exclusions in the role's `instructions` field. The message below starts the chat and points it to canonical shared context.

> You fill the **[role name]** role in the **[project name]** persistent team.
>
> Your project ID is `[project_id]` and your role ID is `[role_id]`.
>
> Your responsibilities are [responsibilities]. Your excluded work is [exclusions]. Report work outside your role to the orchestrator.
>
> Use the persistent-team skill and Cross-chat Orchestration tools for coordination. Before starting or resuming work, call `team_read` for `[project_id]` and refresh the canonical project instructions, your current role, work requests, task checkpoints, pending answers and routing. Follow the project's approved communication permissions and team rules. Direct user instructions take priority.
>
> When a follow-up reports a context change, refresh the project and role records and acknowledge receipt through the approved communication workflow. A database update does not wake this chat or replace instructions already read.
>
> Your current assignment is `[task_id]` under work request `[work_request_id]`. Read the parent outcome and task checkpoint before acting. Keep assignment progress, decisions and pending questions on that task. Coordinate clarifications and fixes within the same active outcome under its existing parent through the orchestrator. A new message does not automatically mean a new task. A separately describable follow-up after delivery needs its own clearly named work request linked to the prior delivery in its summary. If work truly resumes the same completed or cancelled outcome, coordinate reopening the parent before reopening or moving its tasks.

Record communication permissions and any temporary child delegation scope in project instructions only when authorized by the user. Keep direct-user priority, task reporting and non-interruption rules there as shared team rules. Do not duplicate them in stored role instructions or infer permission from the available tools. Include the orchestrator's coordination-only boundary in its role responsibilities when that is the chosen project model.

Use the native chat-title tool to name each created or replacement persistent specialist exactly `... <Role name>` with an ASCII prefix and no duplication. Keep stored role IDs and display names clean. The orchestrator title is `<Project> Orchestrator` using the resolved project name. `Orchestrator` is a temporary fallback only while a needed project-purpose answer is pending.

For onboarding, point to the setup task and its work request, keeping temporary setup restrictions and readiness on the task. If an existing task is ungrouped, say so instead of inventing a parent. If no assignment exists, omit the assignment line and wait for assigned work. For a replacement chat, point to the current handoff record and state that it must inspect existing work before restarting anything. Do not copy the full old transcript or duplicate shared rules in stored role instructions.

For an orchestrator, describe its responsibility for work requests and outcome confirmation in its role responsibilities. Use plain-language work-request titles for the user's current outcome and task titles for each specialist's actual contribution. For a specialist, keep responsibility limited to its assignments. Task completion does not itself complete the parent work request. Follow the skill's two-level workflow instead of adding nested task trees.
