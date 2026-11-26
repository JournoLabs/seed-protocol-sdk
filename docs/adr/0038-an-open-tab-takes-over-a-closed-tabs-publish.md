# 0038. An open tab takes over a closed tab's publish

- **Status:** Accepted
- **Date:** 2026-11-23, amended 2026-11-25 (the taking tab's wallet) and 2026-11-26 (the wallet at the send)
- **Scope:** `@seedprotocol/publish` (`PublishManager`, restore, `publishLocks`, `useItemPublishStatus`),
  `@seedprotocol/sdk` tab messages. Amends [ADR 0012](0012-tabs-coordinate-through-web-locks.md).

## Context

A publish runs in the tab that holds the Web Lock `seed:publish:<seedLocalId>`. Restore at page load
skips a row whose lock another tab holds. When that tab closes partway, the browser frees the lock,
but no open tab notices: the row stays `in_progress` and unrun, and `publishLockHolder` answers
`'none'`, until some tab of the app loads. Lock changes write no row, so a host that shows who runs a
publish (PermaPress's Running card and leave warning) has nothing telling it to read the holder
again.

## Decision

Every open tab queues a waiting lock request for each in-progress publish another tab runs. It finds
them at restore, and from a `publish-lock-taken` tab message, which a tab posts on the SDK's
coordination channel when it starts a publish or takes one over (`announcePublishLockTaken`,
`onPublishLockTaken`). When the lock is granted, the tab reads the seed's latest `publish_processes`
row: if it is still `in_progress`, the tab resumes it exactly as restore at load would, including
marking one that can't resume `interrupted`; otherwise it lets the lock go. Web Locks grant a freed
lock to the first queued request, so one tab takes the publish over. `stopAll` and page unload stop
waiting.

`onPublishLockHolderChange(listener)` calls back with a seed whose holder may have changed: this tab
took or let go of its lock, a lock it queued for was granted, or another tab announced it took one. It
carries no holder; `publishLockHolder` stays the one reader.

Takeover is automatic, with no option to turn it off.

## Consequences

A publish no longer waits for a reload after its tab closes, and `'none'` on an `in_progress` row is
brief. `useItemPublishStatus().heldBy` follows the lock.

A publish taken over that reaches attestation uses the taking tab's wallet (`getPublishWallet()`), as
a restore at load does. A wallet that asks the author to confirm each transaction asks in that tab,
which may be in the background. If a host needs control over this, add an option then. A tab takes a
publish only with the wallet it runs as (see the amendment below).

`stopAll` (wallet disconnect, `endPublishSession`) lets the tab's locks go and leaves its rows
`in_progress`, so another open tab takes those publishes over while the first tab is still open. It
also drops the tab's waits; since the amendment, the next change of the tab's wallet queues it again.
`stopPublish` marks the row `interrupted` before it lets the lock go, and a Publish in the same tab
waits while a stop or a takeover decides on the seed's lock.

With `multiTab: 'off'` there is no channel, so a tab takes over only publishes it found at load.
Without Web Locks (Bun, old browsers) every tab runs its own publishes and nothing is taken over.

A run parked in a tab that is still open keeps its lock there; another tab can't retry or take it
over.

## Alternatives considered

- **The host decides.** Tabs only report that the lock came free and the host calls a takeover
  function. Rejected for the extra host code; the wallet prompt was the reason to consider it.
- **Polling** `navigator.locks.query()` or the `publish_processes` table on a timer to find orphaned
  publishes. Rejected: it wakes every tab, and the lock queue already says when a holder lets go.
- **Only the leader tab takes over.** Rejected: it adds a leader change to the wait, and with
  `multiTab: 'off'` every tab leads anyway.

## Amendment, 2026-11-25: the taking tab's wallet

A resumed publish attests as the address its row recorded (`context.address`) with the resuming tab's
registered wallet. Once external wallets let an author switch accounts in one tab, a takeover by a tab
on another account, or with its in-app session ended, would attest under the wrong account; so would
a reload with another account.

A tab now resumes a row, at a takeover or at load, only when its publish wallet publishes as that
address: the row's `context.address` is the wallet's `publisherAddress`, its sender's or signer's
address, or one of its `ownedAddresses`, compared without letter case. The owned addresses count
because some routes publish as a smart account derived from the registered account. Otherwise the
tab leaves the row `in_progress`, lets the lock go (Web Locks hand it to the next queued tab), and
notes the seed with the address it waits for. When the registered wallet changes to one that
publishes as that address, the tab queues for the lock again and decides afresh on the grant, so a tab that
later connects the right account takes the publish over, and a reload resumes its publishes once its
wallet reconnects. A row with no address resumes as before: no wallet can attest it. A row that can't
resume (mid bundler upload) is still marked `interrupted` whatever the wallet, since that is the same
in every tab.

`stopAll` drops a tab's waits for other tabs' locks, and hosts call it when the account changes, just
before registering the new account. So the publishes it stops, and the waits it drops, are noted
too, and the next change of the wallet's addresses queues the tab again. Each still resumes only with
the matching wallet. Registering a wallet with the same addresses is no change, so publishes stopped
that way wait for a different wallet or a reload.

The check covers the decision to resume, not the run after it. The wallet is read with no await
between the check and starting the run, so a change during the row read counts; the seed is noted before the lock goes, so a listener
told of the release can switch the wallet and queue at once; and a wait marks itself granted when the
lock comes, so a queue request made while the released takeover is still settling isn't dropped.

Consequences: `'none'` on an `in_progress` row now also means no open tab holds the right wallet, and
it lasts until one does; a host can read the row's `context.address` to say which account to
connect. A page reloaded before its wallet reconnects shows `'none'` until it does. A host that passes
a wallet only to `createPublish` or `retryAttestations` must register it, or its rows never resume.

The check at the send is the next amendment.

## Amendment, 2026-11-26: the wallet at the send

A run read the registered wallet again when it attested: a run restored from its row has no wallet of
its own, a retry with no account took whichever was registered, and a host that registered another
account without `stopAll` changed the wallet under a running publish. So the attestation step itself
now checks. Both attestation actors ask, before anything else, which wallet they send with: a wallet
the host passed the run is used as given; otherwise the registered wallet, if it is the one the run
started with or publishes as the run's `context.address` (`publishesAs`, the takeover's comparison). A
run records whether its wallet came from the registry (`walletFromRegistry`), so the registered wallet
passed back to `createPublish` counts as registered. `retryAttestations` with no account keeps the run's
wallet instead of taking the registered one, so the check sees the change.

With no such wallet the run stops and lets its lock go; it doesn't wait in place. The publish manager
saves the run's snapshot as it stands (the attestation state, before any attempt is claimed), stops the
run, notes the seed in the wallet wait with its address, and then lets the lock go, under
`decidePublishLock` so a Publish of the seed in this tab waits for the release. Waiting in place was
rejected for three reasons. It holds the lock, so a tab whose wallet does publish as the address can't
take the publish, which is what the first amendment set up. Stopping here leaves the state a closed tab
leaves, a run in an attesting state with its row `in_progress`, and restore already handles that: it
parks the run and retries, and the retry reconciles open attempts before it sends, so a split publish
stopped between parts goes on from the right part and nothing is sent twice. And a host already reads
`'none'` with the row's `context.address` as "connect that account".

Order matters at three points. The actor yields once before it checks, so the save the subscriber asks
for on entering the state is queued before the manager stops the run, and no later save puts the run
back. The manager matches the run's `publishRunId`, so a leave from a run already replaced does nothing.
And the wait is noted before the lock goes; a wallet that changed while the row was being written is
checked once more after the release, since the wait didn't hear it.

Without Web Locks (Bun, old browsers) no tab takes over a released publish, so the run waits in
place, sending nothing, until the registered wallet's addresses change to ones that pass. Stopping the
run ends the wait. A run restore or a takeover has started but not yet handed to the manager waits
until it has. An attestation actor run outside the publish manager has no row to resume
from and isn't checked. The wallet is chosen once, before the first send, and every part of a split
publish goes out with it.

Consequences: a wallet change mid-publish no longer attests under the new account, and a retry with no
wallet no longer fails with "no PublishWallet available"; both leave the publish to the matching wallet,
and `item.publish` rejects as after `stopAll`. A host that passes a wallet itself picks the account, as
before. Transactions outside attestation (EAS schema registration in `checking`, the retraction revokes
after it) still use the registered wallet without this check.
