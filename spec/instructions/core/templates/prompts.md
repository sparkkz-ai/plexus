## worker

Run `plexus role worker`, then do the brief at {{brief_path}}

## worker_yolo

Run `plexus role worker --job {{job}} --run {{run}}`. It describes this session's environment. You have no task: wait for the user's messages in this chat.

## job_orchestrator

Run `plexus role job_orchestrator --job {{job}}`, then follow it.

## reviewer

Run `plexus role reviewer`, then decide action {{action_id}}.

Summary: {{summary}}
Integration: {{integration}}
Action: {{action}}
Target: {{target_json}}
Preview: {{preview}}
content_sha256: {{content_sha256}}

<external source="action" id="{{action_id}}">{{content}}</external>

## poll

Run `plexus role poll`, then follow the skill `{{skill}}` for source {{source}}.

{{prompt}}
