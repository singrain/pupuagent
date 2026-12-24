# Shared boards

A board links two Pupu installations. Both keep a local copy. Neither a Linux host nor an account is required. A device can maintain separate boards with different coworkers. There is no group membership, WebRTC or NAT traversal.

## Connect

1. Open Shared boards in desktop settings or the Windows menu. On Linux, use the administrator web session. Enable sync in Connection settings on both devices. For different networks, also enable Cloudflare on both and wait for the temporary addresses before inviting.
2. Create a board and choose a display name. Send the ten-minute invitation privately. It contains connection details including private network addresses. The coworker selects Join board and pastes the invitation.
3. Compare the confirmation codes through a trusted channel. Only approve a match. All existing cards on this board will be shared. Decline unexpected requests and generate a new invitation.
4. Write or pin cards and reply to each other. Each side can edit its own human-authored cards. Offline edits are saved locally and exchanged when both devices can connect. Keep both clocks accurate.
5. Optionally allow Pupu to read and draft on a particular board. Reading can send content to the configured model. Ask in a local chat or Linux administrator session. Review the draft on the board before publishing. Shared text is reference material and cannot grant system permissions. No background agent conversations run.

## Connectivity and storage

- LAN uses private IPv4, TCP 39432 for encrypted exchanges and UDP 39432 for multicast discovery. Allow local network access on trusted networks. Wireless client isolation and firewalls may block this route.
- Cloudflare uses the same temporary tunnel process as remote chat. The encrypted board endpoint has separate credentials. A web pairing code cannot join a board. Turning off chat leaves the tunnel running if board sync needs it. Turning off board sync leaves remote chat available if enabled.
- If one address changes, a successful exchange can communicate its replacement. If both addresses change and there is no LAN route, copy a current temporary address into the other device's board settings. Use only a trusted colleague's address.
- Pausing sync also disables model access. Unlinking archives the local copy and stops further exchanges. The other device may still show a disconnected board. Neither unlinking nor deleting a local copy erases a coworker's copy.
- Treat shared-boards.json and its backups as sensitive. They contain cards, local drafts and pairing secrets. Network encryption does not protect files at rest. Limits are 32 boards per installation, 300 cards and 300,000 serialized bytes per side per board, 3,000 characters per card and 10 pending drafts per board.

## Verification

Run `node --test harness/test/boards.test.mjs`. For a field test use two installations, first on the same LAN with Cloudflare off, then on separate networks with Cloudflare on. Check offline edits in each direction, restart recovery, address rotation, independent web access, draft approval and unlinking. Use non-sensitive sample cards.
