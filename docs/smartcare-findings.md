# SmartCare findings

I used the assigned scratch chart `14815`. I created no new clients for this submission.

## A–D · verified in training

- **A** — Filed and reopened unsigned draft `346639` to verify all three diagnoses. The same input returned the same ID with zero writes.
- **B** — SmartCare copied the existing diagnosis into the draft, triggering a duplicate-order warning. I removed the copy, filed `346620`, and confirmed the chart diagnosis stayed put.
- **C** — I reviewed the Flag Alert, filed unsigned draft `346621`, and confirmed document `611` stayed signed.
- **D** — No exact catalog match for `F99.99`. I rejected the file and confirmed there was no new draft or pending edit. A separate live retry with corrected JSON filed unsigned draft `346642`, and readback verified the three remaining rows.

## What surprised me

- **Verified in training.** `F33.1` returned 12 catalog matches, and Documents hid older drafts by default. I check every code, **All Dates**, and **Unsaved Changes** before writing.
- **Verified in training.** SmartCare saved a scratch draft before reporting a validation error. I dropped save responses and retried with corrected inputs when I could identify my own work. A live refile returned the pending editor when I asked for the saved draft, so I stopped for review.
- **Verified in training.** Three catalog lookups took 0.19 seconds one at a time and 1.09 seconds in parallel. I kept them sequential. **Inferred.** SmartCare may run requests one at a time within a session.
- **Verified in training.** B’s file on A’s chart sent zero requests. The runner stays inside the approved sandbox and skips the account-wide pending list. **Verified in simulation.** It rejects wrong-clinic responses even when IDs match. Cross-clinic access in SmartCare itself remains unverified.
- **Verified in training and simulation.** The queue loads a JSON list and files one client at a time after chart review. The live batch verified A, B, and C and surfaced D's catalog error before correction. The simulator verified a 13-client batch covering every supported type and severity combination and one catalog miss. [Take-home inputs](../examples/smartcare/README.md)

## Sharing a session

I considered a headless browser because it had worked for me with other EMRs. **Verified in training.** A second tab in the same browser profile showed an active-session warning. The same account could sign in from a separate profile. I kept filing in the clinician’s open tab so they could review the chart and draft there.

**Verified in training.** I opened the same draft in two profiles. The second save silently overwrote the first, and the version stayed at `1`. An expired session returned HTTP 200 with `SessionExpired`, which the runner treats as a stop. **Inferred.** Switching charts or starting an edit mid-run can also interfere.

My panel asks for chart confirmation, blocks clicks and typing in that tab during filing, and shows the result and draft ID. In the simulator I tested that conflicts stop filing and keep both inputs for review. I’d ask the clinician to pause work on that chart until the unsigned draft is ready.
