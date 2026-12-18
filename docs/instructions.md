# Take-home task — filing a diagnosis into SmartCare

## Background

We integrate with legacy EHR systems by using the same private, undocumented web APIs that the EHR's own web application uses. There is no vendor API and no documentation. This task gives you a small taste of that work, against a real EHR.

In production, our integrations share a session with a clinician who is using SmartCare at the same time. Keep that in mind as you identify where it could cause problems for your script. Describe what you found and any ideas for dealing with it in your findings document. You don't have to solve it in code.

SmartCare is a behavioural-health EHR, a large ASP.NET application built over many years. You have a login to a training environment that holds no real patient data. Everything in it is test data, and you are free to create documents in it.

## What you have

- [SmartCare training environment](https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain)
- Sandbox credentials are provided separately in the original handout.
- On your first sign-in, SmartCare may ask you to set up security questions. Choose whatever questions and answers you like, but keep a note of your answers because SmartCare will ask them again regularly.
- The scratch client is `14815`. It's yours to explore and experiment on in any way you like.
- The clients your script is run against are A (`14824`), B (`14838`), C (`14873`), and D (`14840`).

## The task

Write a script, in JavaScript or TypeScript, that records a diagnosis update for a client in SmartCare.

Given an input file like the one below, your script should leave the client with an **In Progress** (unsigned) Diagnosis Document recording those diagnoses, exactly as if a clinician had entered them through SmartCare's screens.

```json
{
  "clientId": "<id>",
  "diagnoses": [
    { "icd10": "F33.1", "type": "Primary", "severity": "Medium" },
    { "icd10": "F41.1", "type": "Additional" },
    { "icd10": "Z59.00", "type": "Provisional" }
  ]
}
```

### Requirements

1. Write a script that talks to SmartCare over HTTP, using the same requests its web application makes. It can run in Node, using a session you take from your browser, or in the browser itself (for example, from the developer console or as a userscript). Either is fine. Say in your README why you chose it. The filing itself must not drive the user interface (no clicking through screens with Playwright, Selenium or similar).
2. Handle the session. If the session is missing, expired or replaced, the script must detect it and stop safely.
3. Never sign or complete a document. Signing is a clinician's act. Leave everything In Progress.
4. Running the script twice must not create a second document.
5. Decide for yourself whether it worked. Don't trust SmartCare's success or failure responses for anything your script does. Set your own criteria for success and failure, check them against what SmartCare actually holds, and have the script report its own status. Every run must end in a status your script chose deliberately, including when something happens that you did not anticipate.
6. Leave a document a clinician could sign. The document your script leaves must be one a clinician could sign without having to correct it first.
7. Fail safely. When the script cannot do the job correctly, it should stop without leaving wrong or partial data behind, and say clearly why.
8. Survive interruption. Your script must recover correctly whatever point it is interrupted at. Interrupt it, then run it again with a corrected input (for example, with one diagnosis removed). SmartCare should end up holding exactly the corrected diagnoses, and be left as a clinician using it would expect. In your findings document, list the points where an interruption would leave SmartCare in a different state, and show recovery from as many of them as you can.

Run your script against clients A, B, C and D, using the input above for each. For client D, also add `{ "icd10": "F99.99", "type": "Additional" }` to the list.

Some clients already have diagnoses or documents. Where the right behaviour is not obvious, decide what a careful integration should do, and explain your choice in your findings document.

You may use the SmartCare user interface freely to look around, and to create test data on your scratch client. If you need more clients than the scratch one, you are welcome to create them. Please send us a list of any clients you create.

## What to send us

- Your code, with a short README explaining how to run it.
- A list of any clients you created, if you created any.
- A short findings document covering the following points.
  - What happened for each of clients A to D, and why.
  - The quirks and surprises you found in how SmartCare behaves, and what you think should be done about each. Mark each point as **verified** (you tested it) or **inferred** (a reasonable belief you have not tested).
  - Where sharing a session with a clinician could cause problems, and your ideas for each.
  - What you would do next with more time.

## Priorities

If you don't get to everything, this is what matters most.

1. **Must** — client A works, the result is confirmed, and a re-run creates no duplicate.
2. **Should** — clients B, C and D, and the interruption test.
3. **Could** — anything else you discover about how SmartCare behaves.

We would rather see less, done carefully, than everything done roughly.

## Time

We expect this to take around 2–4 hours. You are welcome to split it across several sittings, or to spend longer if that suits you. We do not track or assess how long you spend.

We would be grateful if you could send your work back to us by **Thursday 17 December**.

## Afterwards

Once we have looked at your work, we'll arrange a call to talk through your findings and your script, and to hear your ideas.

## Presentation preparation

Use the [slide outline and live sandbox screenshots](smartcare-presentation-notes.md#slide-outline-for-the-live-batch-demo) when preparing the walkthrough. The outline connects the batch queue, correction workflow, and API report to the assignment's filing and readback requirements.

The [take-home JSON examples](../examples/smartcare/README.md) include the training inputs, simulated form variations, and invalid batch examples with their expected outcomes.
