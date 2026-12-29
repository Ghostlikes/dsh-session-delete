# Delete session

Adds **Delete session** to the bottom of a session's right-click / ellipsis menu in DeepSeek Harness.

Selecting it opens a confirmation dialog. After confirmation, the plugin permanently removes:

- the session's stored log;
- hidden subagent logs owned by that session;
- projection-cache entries for those sessions;
- attachment objects referenced only by the deleted sessions;
- the regenerable request-image cache;
- the session's archive, pin, and workspace membership records.

Attachment objects that are still referenced by another stored session are kept.

## Limitations

- A session that is active or still open in the running DSH process is refused. Switch to another session and try again; if DSH still reports it as open, restart DSH first. Archived and older, unopened sessions are normally cold and can be deleted immediately.
- Deletion is permanent and has no backup. The confirmation dialog is the only safety step.
- The action is intentionally available only to the local UI user through DSH's authenticated owner route. It is not exposed as an agent tool.
- Turning the plugin off removes the menu action. It does not restore deleted data.
