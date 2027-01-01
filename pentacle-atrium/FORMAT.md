# Display snapshots, version 1

Use a plain JSON object. Each connected snapshot replaces the whole scene.

```json
{
  "v": 1,
  "connected": true,
  "lanes": [{"id": "1", "title": "Workshop", "state": "active"}],
  "agents": [
    {"id": "a", "lane": "1", "role": "worker", "state": "working"},
    {"id": "b", "lane": null, "role": "advisor", "state": "idle"}
  ]
}
```

- Both arrays are required. Empty arrays clear the display. IDs are opaque
  nonempty strings, unique within each array. Keep one ID per agent incarnation.
- Lane titles are display text. Lane state is active, paused or blocked.
  Remove a lane by omitting it. Agent lane is the matching ID or null.
  Null and unmatched lanes place agents in Commons.
- A lane may have an `icon` to choose its room, one of chip, cube, server,
  building, globe, film, columns, key, phone, moon, briefcase, leaf, map,
  compass or book. Otherwise the ID decides.
- Role is desk, advisor, lane_lead, thread_lead, reader, planner, helper,
  worker or unknown. State is working, idle, waiting, limited, stopped or
  unknown. Use a single effective role and state per agent. Set `thread` to
  true on an agent that leads a thread beside another role.
- Silence means unchanged. Send `{"v":1,"connected":false}` when your
  source goes offline. Resume with a full snapshot. Invalid or duplicate
  identities, a lane title that is not text or another version count as
  offline. The rooms stay and every agent shows as unknown.
- Only send information intended for display. Avoid names, conversations,
  question text and credentials. This format is independent of transport.
