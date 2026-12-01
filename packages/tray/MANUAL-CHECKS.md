# Tray manual checks

Run on macOS and on Windows, on a TR-4a build with Plexus running and signed in.

UX-tray-11 (notifications):

1. Draft an action that needs approval. Within 10 seconds "Approval needed" appears with a Review button and no Approve button.
2. Click Review. The approval window opens on that action.
3. Draft 3 more approvals within 10 seconds. One "3 approvals needed" shows; clicking it opens the Needs you submenu.
4. Windows: left-click the icon (dashboard opens); right-click it (menu opens).
5. Approve in the window. It closes and "Sent: <summary>" appears.

UX-tray-12 (keyboard and screen reader; VoiceOver or Narrator on):
6. Focus the icon. It reads the status line.
7. Open the menu by keyboard. Each item reads in words ("Error: ...").
8. Approval window, Tab from the content: note, Open in dashboard, Reject, Approve and send.
9. Proposal window, Tab: diffs, Open in dashboard, Reject, Apply.
10. Switch the OS between light and dark. Both windows follow and stay readable.
