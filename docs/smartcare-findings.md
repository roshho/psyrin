# SmartCare findings

I used scratch chart `14815`. No new clients.

## A–D · verified in training

- **A** — Filed unsigned draft `346639` and reopened it to check all three diagnoses. The same input returned the same ID with zero writes.
- **B** — SmartCare copied the chart diagnosis into the draft and warned about duplicate order. I removed the draft copy and filed `346620`. The chart diagnosis stayed put.
- **C** — Reviewed the Flag Alert and filed unsigned draft `346621`. Document `611` stayed signed.
- **D** — `F99.99` had no exact match, so filing stopped before writing. I removed it and verified the three remaining rows in unsigned draft `346642`.

## What I saw in training

- `F33.1` gave me 12 matches, and Documents hid older drafts. I check every code, **All Dates**, and **Unsaved Changes** before writing.
- SmartCare saved a draft before reporting a validation error. I dropped save responses and retried with corrected rows when I could identify my draft or autosave. Once I asked for the saved draft and got the pending edit, so I stopped for review.
- Three catalog lookups took 0.19 seconds in sequence and 1.09 seconds in parallel. I kept them sequential. SmartCare may queue requests within a session (**inferred**).
- B’s JSON on A’s chart sent zero requests. I stick to the approved chart and skip the account-wide pending list. The simulator rejected wrong-clinic responses with matching IDs. Cross-clinic access in SmartCare is unverified.

The queue takes a JSON list and files one reviewed chart at a time. I tested A–D live and 13 cases in simulation covering all types and severities and one catalog miss. [JSON inputs](#json-submission-inputs)

## Sharing a session

I considered going headless because it had worked with other EMRs. In training, a second tab in the same profile showed an active-session warning. Two separate profiles could sign in with the same account and edit the same draft. The second save silently overwrote the first at version `1`. An expired session returned HTTP 200 with `SessionExpired`, which the runner treats as a stop.

I kept the panel in the clinician’s tab. It asks them to confirm the chart, blocks clicks and typing during filing, and shows the result and draft ID. In simulation, a conflict stopped filing and kept both inputs. I’d ask the clinician to pause edits until the unsigned draft is ready. A chart switch or new edit could interfere (**inferred**).

## JSON submission inputs

Open and review the matching chart before filing a training input. Use the 13-client batch with the local test fixture.

<details>
<summary>A–D training batch. A–C verify and D reports a catalog miss (training-batch.json)</summary>

```json
{
  "clients": [
    {
      "clientId": "14824",
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Medium"
        },
        {
          "icd10": "F41.1",
          "type": "Additional"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional"
        }
      ]
    },
    {
      "clientId": "14840",
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Medium"
        },
        {
          "icd10": "F41.1",
          "type": "Additional"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional"
        },
        {
          "icd10": "F99.99",
          "type": "Additional"
        }
      ]
    },
    {
      "clientId": "14838",
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Medium"
        },
        {
          "icd10": "F41.1",
          "type": "Additional"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional"
        }
      ]
    },
    {
      "clientId": "14873",
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Medium"
        },
        {
          "icd10": "F41.1",
          "type": "Additional"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional"
        }
      ]
    }
  ]
}
```

</details>

<details>
<summary>Corrected D input. The remaining three diagnoses file unsigned (training-client-d-corrected.json)</summary>

```json
{
  "clientId": "14840",
  "diagnoses": [
    {
      "icd10": "F33.1",
      "type": "Primary",
      "severity": "Medium"
    },
    {
      "icd10": "F41.1",
      "type": "Additional"
    },
    {
      "icd10": "Z59.00",
      "type": "Provisional"
    }
  ]
}
```

</details>

<details>
<summary>Local 13-client simulation. Twelve file and one reports a catalog miss (simulated-variations.json)</summary>

```json
{
  "clients": [
    {
      "clientId": "14824",
      "encounter": {
        "reference": "SYNTHETIC-14824",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary"
        }
      ]
    },
    {
      "clientId": "50201",
      "encounter": {
        "reference": "SYNTHETIC-50201",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        }
      ]
    },
    {
      "clientId": "50202",
      "encounter": {
        "reference": "SYNTHETIC-50202",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": " f33.1 ",
          "type": " Primary ",
          "severity": "Medium"
        }
      ]
    },
    {
      "clientId": "50203",
      "encounter": {
        "reference": "SYNTHETIC-50203",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "High"
        }
      ]
    },
    {
      "clientId": "50204",
      "encounter": {
        "reference": "SYNTHETIC-50204",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "F41.1",
          "type": "Additional"
        }
      ]
    },
    {
      "clientId": "50212",
      "diagnoses": [
        {
          "icd10": "F99.99",
          "type": "Primary"
        }
      ]
    },
    {
      "clientId": "50205",
      "encounter": {
        "reference": "SYNTHETIC-50205",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "F41.1",
          "type": "Additional",
          "severity": "Low"
        }
      ]
    },
    {
      "clientId": "50206",
      "encounter": {
        "reference": "SYNTHETIC-50206",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": " f33.1 ",
          "type": " Primary ",
          "severity": "Low"
        },
        {
          "icd10": "F41.1",
          "type": "Additional",
          "severity": "Medium"
        }
      ]
    },
    {
      "clientId": "50207",
      "encounter": {
        "reference": "SYNTHETIC-50207",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "F41.1",
          "type": "Additional",
          "severity": "High"
        }
      ]
    },
    {
      "clientId": "50208",
      "encounter": {
        "reference": "SYNTHETIC-50208",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional",
          "severity": ""
        }
      ]
    },
    {
      "clientId": "50209",
      "encounter": {
        "reference": "SYNTHETIC-50209",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional",
          "severity": "Low"
        }
      ]
    },
    {
      "clientId": "50210",
      "encounter": {
        "reference": "SYNTHETIC-50210",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": " f33.1 ",
          "type": " Primary ",
          "severity": "Low"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional",
          "severity": "Medium"
        }
      ]
    },
    {
      "clientId": "50211",
      "encounter": {
        "reference": "SYNTHETIC-50211",
        "notes": "Local test data"
      },
      "diagnoses": [
        {
          "icd10": "F33.1",
          "type": "Primary",
          "severity": "Low"
        },
        {
          "icd10": "Z59.00",
          "type": "Provisional",
          "severity": "High"
        }
      ]
    }
  ]
}
```

</details>

### Rejected uploads

Each block is a separate upload. The panel rejects the entire input before queueing any client.

<details>
<summary>Empty batch (rejected/empty-batch.json)</summary>

```json
[]
```

</details>

<details>
<summary>Duplicate client ID (rejected/duplicate-client.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  }
]
```

</details>

<details>
<summary>Numeric client ID (rejected/numeric-client.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": 14838,
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  }
]
```

</details>

<details>
<summary>Empty diagnosis list (rejected/empty-diagnoses.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": "14838",
    "diagnoses": []
  }
]
```

</details>

<details>
<summary>Invalid ICD-10 format (rejected/invalid-code-format.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": "14838",
    "diagnoses": [
      {
        "icd10": "invalid",
        "type": "Primary"
      }
    ]
  }
]
```

</details>

<details>
<summary>Unsupported diagnosis type (rejected/invalid-type.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": "14838",
    "diagnoses": [
      {
        "icd10": "F41.1",
        "type": "Secondary"
      }
    ]
  }
]
```

</details>

<details>
<summary>Unsupported severity (rejected/invalid-severity.json)</summary>

```json
[
  {
    "clientId": "14824",
    "diagnoses": [
      {
        "icd10": "F33.1",
        "type": "Primary",
        "severity": "Medium"
      },
      {
        "icd10": "F41.1",
        "type": "Additional"
      },
      {
        "icd10": "Z59.00",
        "type": "Provisional"
      }
    ]
  },
  {
    "clientId": "14838",
    "diagnoses": [
      {
        "icd10": "F41.1",
        "type": "Primary",
        "severity": "Critical"
      }
    ]
  }
]
```

</details>
