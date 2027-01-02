# Changelog

Web has no version numbers of its own. Each Pentacle release names the Web commit it uses in `releases/web.commit` of the [service repository](https://github.com/HJK6/pentacle). Update Web together with the service.

## Unreleased

- A new chat that you leave without writing anything no longer stays in the thread list. One with unsent words, files or a recording in this browser stays. Needs the service of the same release.
- Atrium is a new choice in the Dashboards menu on windows at least 600 pixels wide. It shows each lane as a room with its agents, as a castle or a spaceship. Select a room to open its lane beside it.
- Give each machine its own icon in **Settings → Machines**. There are fifteen to choose from, ten of them new. The phone shows the same one. Needs a service that can store the choice.
- A thread you opened before shows everything at once: messages, objective, decisions, questions and the message box. Your reading place stays. A thread opened for the first time appears in one step instead of piece by piece.
- Comment on a design review where it matters: choose Comment, click a place on a screen and write. Your pins are listed beside the design, or below it in a narrow window, and Send feedback sends them all.
- After a daemon restart the page loads faster: it reads again only the lane on screen. Other lanes are read when you open them. An open question gets its lane and goal from the daemon; with an older daemon, a question deep inside a long lane shows its own title until you open that lane.
- Keep typing while a message is on its way. If several messages are refused, their text returns in the order you wrote it, ahead of what you typed since.
- Send clears the box right away, so you can type your next message.
- A message without files that couldn’t be sent stays in its chat as **Failed sending** when you reload. Reloading doesn’t send it again. Use the round arrow to send it again or the cross to remove it.
- After an agent change or a reload, a refused thread message without files returns to the right conversation, including the new agent’s message box.

- While a thread changes its agent, the row above the message box always shows how the change stands, also after a lost connection. If the answer is lost, Try again repeats exactly the same request with its prompt. If the change is refused, the reason stands there and your prompt is back in the picker.
- Your reading place in a thread stays when its agent changes, also when fewer messages load at first.

- Threads keep their normal previews during a private review hold. Send a message to resume the discussion.

- Every browser signed in to local Web now has Threads. Previously paired browsers keep their drafts. `unpair` retires only the old draft binding. To withdraw access, change the Web login secret and restart Web.
- Open Threads from any trusted device signed in to the configured Web operator account through Tailscale Serve. Each browser keeps its own drafts.
- Open the current Pentacle workspace at the root URL, with existing links, chat recovery, Questions, lanes, reports, Design and terminal access. The standalone Node host now uses a private configuration file and separate sign-in and daemon credentials.
- An open thread stays on screen when a read fails. A quiet note appears and the thread is read again by itself. Only a refusal, a removed or a combined thread empties it.
- Rename or delete a thread from its header. Delete moves the thread to the archive and keeps its history.
- Swap the model, account, effort or machine of an open thread. The thread, its history and your draft stay, and messages wait for the new agent.
- Send documents (PDF, text, CSV, Markdown, ZIP and 3D files) from a direct chat while the daemon offers it. Threads take images only.
- A decision that comes with a plan has a Read full plan row on its card. The plan opens over the chat, thread or list, and you answer beside it or on the card. The answer goes to exactly the plan you were shown: if the plan changed, nothing is sent and the card says so.
- A Cursor chat shows its plan and says when a turn failed, was interrupted or the session ended. New messages stay below the earlier ones.
- Atlas shows each item's own stage. Work that has started is never listed as Not started, and an item in progress without an agent says No agent assigned. Finished and dropped items show no hours left.
- The checks on an item's page agree with its progress bar. They cover the whole list and are sorted into passed, waived, tracked, parked and left. A finished item with open checks says how many are unverified. A list that is incomplete or cannot be read says so and shows no bar. With an older service the activity only says Checklist updated, and the short bar in a goal's list still shows that service's own count.
