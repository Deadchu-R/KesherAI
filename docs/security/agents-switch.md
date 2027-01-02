# Review: the unattended agents' switch (02.01)

**This is a review by another agent, not by a person.** The reviewer did not write the code under review. Tested on Linux
against a built kesherd, with made-up data and programs only; Windows was type-checked (`x86_64-pc-windows-gnu`) and not
run.

Reviewed: the routes `/api/work/lead/note` and `/api/work/resume` (`port/work_cards.rs`) and their rules in
`guard_rules/agents.rs`, the calls `lead.lastSeen`, `lead.wake` and `resume.area`, the app's side
(`kesherd-resume.ts`, `kesherd-lead.ts`) and `x-kesher-by` on the work switch's requests.

**Verdict: pass, with the fixes below.** Open points are kept outside the repository.

## Who can call
- The routes need kesherd's bearer token on loopback, and a request with a browser `Origin` is refused.
- They answer only a request that names itself `pc`. The app writes that header itself; a caller's headers are not passed
  on. A paired phone or a guest has no route to them: the app's own routes (`/api/resume`) check the caller first and say
  in the body whether the request came from this computer.
- A data folder other than the app's is refused, and each route declines while its part is not handed over.

## What the app accepts from kesherd
- `resume.area`: only while the card is kesherd's. Continue and drop only for the request the app itself is waiting on,
  each item once, and "on this computer" is the app's own answer. Only whole card items reach the page.
- `lead.wake`: only while the lead session is kesherd's, a bounded prompt in which no key or token is found, not while a
  lead showed life lately, and only with the owner's `taskInbox.leadAutoResume`.
- `lead.lastSeen`: answers one time stamp.

## Fixed here (each with a test)
- The app took continue and drop from `resume.area` without a request of its own (`kesherd-resume.test.ts`,
  `kesherd-switch.test.ts`).
- A lead's start asked by kesherd had the owner's switch as its only check in the app (`kesherd-lead.test.ts`).
- A life sign later than now in the note's request now counts as now (`work/lead_hosts_tests.rs`).
- The card list from kesherd reached the page unfiltered (`kesherd-resume.test.ts`).
- The settings card offers a group only when what it depends on can be turned on (`rust-groups.test.ts`).
