---
kind: article
order: 4
title: Data and Retention
description: What Bloop keeps, where it is stored, how long each kind of data lasts, and who can see it.
published: 2026-11-25
:::preview
---

A data protection officer asks three questions about any tool: what does it keep, where, and for how long. This article answers them for Bloop in one place. The [Privacy Notice](/privacy) is the binding text; this is the reader-facing explanation.

## What Bloop Keeps {#keeps}

Bloop keeps little. The table covers the main kinds of data. [The Privacy Notice](/privacy#retention) has every kind, Accounts, reports and Bloop's own logs included.

Caption: What Bloop keeps, where, and for how long

| Data | Where | Kept |
| --- | --- | --- |
| A presenter's Library: files and links, and the copies Bloop makes or fetches to show them | Cloudflare R2 and D1, EU | Until the presenter deletes them, then {{retention.trash}} in the Trash unless deleted from there sooner. All of it goes with the Account: {{retention.deleteGrace}} after the presenter asks, or {{retention.inactiveGrace}} after a warning email when the Account is unused for 12 months |
| A Guest File's bytes | Cloudflare R2, EU | Deleted when its session ends, or when its phone is disconnected before it opens files. A storage rule deletes any guest file left behind, within about 2 days |
| A copy of a file kept as evidence, for example after a report | Cloudflare R2, EU | 14 days, or 1 year in the cases [the Privacy Notice](/privacy#5.5) lists |
| A Guest File's record: name, type, size, times | Cloudflare D1, EU | 30 days after the file is deleted |
| Session and access records | Cloudflare D1, EU | {{retention.audit}}. In the Demo, {{retention.demo}} |
| Usage counts, with no names | Cloudflare D1, EU | {{retention.metrics}}, then daily totals for 2 years |
| Codes, links and pairing secrets | The Screen's own Durable Object, EU | Until the session ends, is canceled or times out |
| Failed code attempts, as a hash of the address | Cloudflare Durable Object, EU | 10 minutes |
| Counts for daily limits, under an account number or a hash of the address or network | Cloudflare Durable Object, EU | Until the end of the following day |
| Cloudflare's request logs | Cloudflare | Off on the live site. If they are turned on, they record each request's details, including your IP address, and keep them at most 7 days |
| Waitlist answers | Tally, and Cloudflare D1, EU | Until you ask for deletion, or the waitlist closes; once you are invited or dismissed, 90 days after that |
| Emails to <{{email}}> | Apple iCloud Mail | 2 years after the last message in a thread |
:::
:::open
datePending: true
---

A data protection officer asks three questions about any tool: what does it keep, where, and for how long. This article explains how Bloop answers them. The [Privacy Notice](/privacy) is the binding text, and it holds every period in one table: [How Long Bloop Keeps It](/privacy#retention).

## What Bloop Keeps {#keeps}

Bloop keeps four kinds of data:

- **A presenter's Library:** the files a logged-in presenter uploads, and the copies Bloop makes to show them. They stay until the presenter deletes them.
- **Guest Files:** a file sent from a phone that is not logged in. It is kept only for the session it was sent to. Such a phone can also send web links, whose addresses go when that session ends, unless one was reported.
- **Copies kept as evidence:** of a file that was reported, or that Bloop held, disabled or took down. They last 14 days, or 1 year in the cases [the Privacy Notice](/privacy#5.5) lists, even if the file or the Account is deleted.
- **Records:** invites, sign-ins, sessions, reports and usage counts. Each kind is deleted on its own fixed clock.

Bloop does not connect to any other file service, so it holds nothing from one. The Screen is never given an account; [How Bloop Works](/articles/how-bloop-works#gets) says what it gets.
:::

## What a Record Holds {#records}

Approvals and ends are recorded: which items, which Screen and when, and whose Account, if one was used. A record holds no file contents, no tokens, no session links and no IP addresses; an IP address is turned into a keyed hash and the address itself is never stored. The name of a file or a saved link is part of the record, which is why records are deleted on a fixed clock and why a person can ask for theirs to be erased.

## Where It Is Stored {#where}

:::preview
Bloop runs on Cloudflare. Its database and guest file storage are held in Cloudflare's EU jurisdiction, and session state lives in Durable Objects in the same jurisdiction. Cloudflare is a US company, and each request is handled at the Cloudflare data center nearest the person making it. For that reason Bloop says "stored in the EU" and never "UK only".

## How Deletion Runs {#deletion}

A guest file has three layers, so one failure does not leave a file behind:

1. It is deleted when the session ends, whether someone ends it or it ends by itself, or when its phone is disconnected before it opens files.
2. An hourly sweep deletes any guest file older than about {{session.max}} whose session is over.
3. A storage rule on the bucket deletes every guest file within about 2 days, even in a session that is still open.

A copy kept as evidence is apart from these and has [its own period](/privacy#5.5).

Records go on a fixed clock: a daily job removes each kind of data when its period ends. The periods are configuration, not code, so changing one means changing a setting, never rewriting the job.

:::
:::open
Bloop runs on Cloudflare. Its database, Library files and Guest Files are held in Cloudflare's EU jurisdiction, and files are converted there. Cloudflare is a US company, and each request is handled at the Cloudflare data center nearest the person making it. For that reason Bloop says "stored in the EU" and never "UK only".

A few things are kept outside the EU: Bloop's own logs (Bloop puts no IP address and no URL in them), the converter's program image, and what Tally, Apple and Anthropic handle. [The Privacy Notice](/privacy#8.1) has the list and the legal safeguards.

## A File's Life {#library}

1. **Kept.** A file stays in the Library until its owner deletes it, within the limits in [the Terms](/terms#library).
2. **Trash.** A deleted file goes to the Trash first, where its owner can restore it. When the Trash period ends, or the owner empties it, the file and its copies are deleted for good. Only a file Bloop holds as evidence waits until its evidence copy is made ([how that works](/privacy#5.5)).
3. **Unused Account.** An Account nobody logs in to gets a warning email, and is deleted unless its owner logs in before the deadline in that email.
4. **Deleted Account.** Deleting an Account takes effect after a short grace period. To cancel, its owner logs in before then and chooses Cancel Deletion, unless the address is blocked. After it, Bloop deletes the Library and the Account, and sends one email to say it is done. [The Privacy Notice](/privacy#5.4) lists what goes and the little that stays.

Before leaving, a presenter can download every original file and a data file with Export in Settings.

## How Deletion Runs {#deletion}

A Guest File has three layers, so one failure does not leave a file behind:

1. It is deleted when the session ends, whether someone ends it or it ends by itself, or when its phone is disconnected before it opens files.
2. An hourly sweep deletes any guest file older than about {{session.max}} whose session is over.
3. A storage rule on the bucket deletes every guest file after a day, even in a session that is still open, though it can run a little late ([how long](/privacy#retention)).

A copy kept as evidence is apart from these and has [its own period](/privacy#5.5).

Records go on a fixed clock: a daily job removes each kind of data when its period ends. The periods are configuration, not code, so changing one means changing a setting, never rewriting the job.

The database keeps a short restore history for recovering from a fault, so a deleted record lingers there until the history rolls past it. Files are never in that history: once a file is deleted for good, its owner cannot get it back. [The Privacy Notice](/privacy#5.2) gives the period.

## Who Can See It {#access}

The person who runs Bloop can technically open any stored file, because files are encrypted at rest but not end to end: Bloop's server must read them to convert and show them. Bloop's admin tools never show a file's name or open its contents. They can keep a copy as evidence and, after a report, disable a file, and they record every action with its reason. A report sent from a Screen can hold a link's address, and the admin tools show it. [The Privacy Notice](/privacy#access) has the full rule.

:::
## Roles {#roles}

Today Bloop is the controller of the personal data it holds, run by one named individual. Under an agreement with a university, Bloop would act on the university's instructions for staff use and for guest uploads on its rooms. No such agreement exists yet. If you need one, or a data protection impact assessment, write to <{{email}}>.

## Asking for Your Data {#asking}

:::preview
A person can ask to see, correct, restrict, move or erase their data, or to object, by writing to <{{email}}>. Bloop replies within one month. The [Privacy Notice](/privacy#rights) has the full list of rights and how to complain to the ICO.
:::
:::open
A presenter can export or delete their own data in Settings at any time. Anyone can ask to see, correct, restrict, move or erase their data, or to object, by writing to <{{email}}>. [The Privacy Notice](/privacy#rights) has the full list of rights, the reply time, and how to complain to the ICO.
:::
