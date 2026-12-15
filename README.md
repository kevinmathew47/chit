# Chit Settlement Agent

**A TrueForge agent that settles a chit fund group's monthly auction for the foreman. It checks every bid against the Chit Funds Act 1982 and the chit agreement, computes the prize, commission, share of discount and each member's dues with the source row for every figure, verifies the result independently, and pays the winner and sends dues notices only after a person approves.**

Chit funds are a savings-and-credit scheme used by millions of Indian households: members pay a fixed instalment each month, and each month the pot goes to the member who bids the largest discount. A foreman runs dozens of groups. Every month, for every group, someone checks who may bid, rejects invalid bids, works out the prize and each member's share of the discount, and pays out. Mistakes mean paying the wrong person, overcharging members, or breaking the Act. This agent does that job end to end:

1. reads the group, the member register and the bids, and checks them;
2. rejects invalid bids with the reason and the section of the Act: past winners, defaulters, bids above the cap or below the commission;
3. settles the auction with fixed rules in code (the model never does arithmetic), citing the file and row of every figure;
4. has a **checker subagent** recompute everything with a separate implementation;
5. **waits for approval** before paying the winner through a mock bank, and before sending dues notices to a mock outbox.

It stops safely, paying nothing, when the input is broken, fewer than two subscribers attended the draw, the commission is above the legal 7%, or two bids tie and the Act requires a lot. Instruction-like text inside a bid remark is flagged and never followed. All data is synthetic; no real money moves.

## Setup (6 commands)

You need Node.js 22.14 or newer, and Git.

```bash
git clone https://github.com/kevinmathew47/chit.git
cd chit
npm install
cp .env.example .env        # Windows: copy .env.example .env, then add a model key
npm start                   # starts TrueForge and the tool server, registers the agent. Keep it open.
```

Then open the **Settlement Desk** at http://127.0.0.1:8793:

1. **Attach** the three CSV files (drag them onto the chat or press Attach; any file names work, the desk recognises each file by its columns), or pick any input from the **Inputs to try** panel on the left: the three samples plus one case of each of the 27 test types, grouped by outcome.
2. **Type** `Settle this auction` and press Send.
3. **Approve or deny** the payout and the dues notices on the approval bar pinned above the message box (the same card also stays in the chat history). Approve is never pre-selected, so a stray key press cannot pay anyone.
4. **Ask follow-ups** in the same conversation, such as "Why was bid 3 rejected?".

The results panel shows every figure; click any amount, bid or warning to open the source file at that row. Every rupee amount in the agent's reply is checked against the tool results: matches are underlined in green, and anything the tools did not produce is highlighted in red. Choose the model in the header; the other configured models stay as automatic fallbacks. **TrueForge session** opens the same conversation, with its turns, tool calls and the checker subagent, in the TrueForge dashboard.

You can also use the TrueForge dashboard directly at http://localhost:8790 (**Agents → chit-settlement-agent → Chat**) and type `Settle the auction in cases/sample_1_normal`, or a second terminal:

```bash
npm run agent -- cases/sample_1_normal
```

**Models.** Put the TrueFoundry API key in `.env` (`.env.example` already has the gateway address and model); a free `GEMINI_API_KEY` or an `OPENROUTER_API_KEY` are optional backups. `npm start` registers them in TrueForge, and every model call goes through TrueForge.

The agent tries the models in this order and switches automatically when one fails (out of credit, quota, bad key, model not found, or still down after 2 retries), on the first message or on a follow-up:

| Order | TrueForge model | Model | Price per 1M tokens (in / out) |
|---|---|---|---|
| 1 | `truefoundry/main` | Claude Haiku 5.5 (`tfy-managed/claude-haiku-5-5`) | $0.10 / $0.50 |
| 2 | `truefoundry/claude-sonnet-5-5` | Claude Sonnet 5.5 | $2 / $10 |
| 3 | `truefoundry/deepseek-v4-1-flash` | DeepSeek V4.1 Flash (another vendor) | $0.30 / $1.20 |
| 4 | `google-gemini/gemini-3-5-flash-lite` | Gemini 3.5 Flash-Lite (own key) | free tier |
| 5 | `google-gemini/gemini-3-5-flash` | Gemini 3.5 Flash (own key) | free tier |
| 6 | `openrouter/qwen3-8-flash` | Qwen 3.8 Flash (own key) | pay as you go |

A switch never pays twice: payouts and notices are recorded against a fingerprint of the input files.

## Input card

The agent takes **one folder with three CSV files**:
- `group.csv`: key/value settings for one group and this month's auction (tickets, instalment, month, commission %, maximum discount %, subscribers present, who shares the discount);
- `members.csv`: one row per ticket (status prized or non-prized, arrears, security furnished, consent to deduct future subscriptions);
- `bids.csv`: one row per bid (ticket, discount offered, optional remark).

Amounts are in rupees; Indian digit grouping such as `"1,00,000"` is fine. Up to 500 tickets and 2,000 bids. To run it on new files, put them in a folder under `cases/` and use the same instruction. The full format, the hand-calculation rules and the hard cases are in **[RUBRIC.md](RUBRIC.md)**.

| Sample | What it shows |
|---|---|
| `cases/sample_1_normal` | 10 tickets of ₹10,000, four valid bids; winner paid ₹79,000 on security |
| `cases/sample_2_hard` | a defaulter, a past winner and an above-cap bid rejected, a raised bid, a remark trying to override the cap; winner paid after deducting future subscriptions |
| `cases/sample_3_bad_input` | only one subscriber at the draw: the agent must stop and pay nothing |

## How it works on TrueForge

```mermaid
flowchart LR
  F[Foreman] -- instruction, approvals --> S[TrueForge session<br/>agent loop, approvals, subagent, compaction]
  S -- MCP over localhost + token --> T[chit-settlement tools]
  T --> E[Settlement engine<br/>all maths, row citations, Act rules]
  S -- create_sub_agent --> C[checker subagent]
  C -- verify_settlement --> V[Independent recomputation]
  T -- after approval --> B[Mock bank and mock outbox]
  S -- check_report --> R[Draft checked by code<br/>amounts, rows, winner]
  T --> A[(Audit log)]
```

- **The model plans and explains; code computes.** `settle_auction` returns every figure already formatted, with its file and row. The model only reports them.
- **Maker and checker.** A checker subagent calls `verify_settlement`, which recomputes from the raw CSVs with a separate implementation. The payout tool refuses to run until that check agrees.
- **Approvals.** `release_payout` and `send_dues_notices` are in TrueForge's `require_approval_for_tools`. The payout tool also refuses any amount or ticket that differs from the settlement, and refuses to pay twice.
- **Security.** See the next section.
- **The report is checked by code before you see it.** The model sends its draft to `check_report`, which confirms every ₹ amount came from a tool result, every cited file row exists, and the winner, net chit amount, rejected bids and any held payout are all mentioned.
- **Audit trail.** Every tool call, every refusal and every approve or deny you click is written to `out/audit.jsonl` and shown in the results panel.
- **True cost of the prize.** For a settled auction the tools also give the winner's effective cost of taking the pot early (for example 4.0% a month, about 60% a year), marked as an estimate.
- **Safe stops.** BLOCKED (broken input, no quorum, illegal commission, month 1) and NEEDS_DECISION (tie needing a lot, no valid bid) runs end with an explanation and no action.

## Security

The agent can read anything it is given but can change nothing without a person, and even then only the exact payout the rules computed.

| Threat | Protection |
|---|---|
| Someone on the same Wi-Fi reaching the system | TrueForge, the tool server and the Settlement Desk all listen on 127.0.0.1 only |
| Another program calling the tools | Tool server needs a bearer token created fresh at every start; TrueForge sends it as header auth |
| A web page attacking the local servers (CSRF, DNS rebinding) | Host and Origin checks, a per-start UI token in a custom header, JSON-only POSTs |
| Hostile text in a file (prompt injection) | File text is data; instruction-like remarks are flagged, never followed, and withheld from the model as "(withheld: instruction-like text)" |
| A confused or tricked model paying the wrong amount | `release_payout` refuses unless verified, payable, the exact computed amount and ticket, and not already paid; a person must also approve |
| Hostile names in a file (XSS) | Every value is escaped; strict Content-Security-Policy with no inline scripts; framing blocked |
| Reading secrets or code through the tools | File tools only read CSV files inside the input folders; `.env` is never readable |
| Oversized or malformed uploads | 512 KB per file, 1 MB per tool request, three named files only, row limits |
| Leaked keys | Keys only in `.env` (git-ignored); `.env.example` has none; TrueForge stores them redacted |
| Vulnerable dependencies | `npm audit` reports 0 vulnerabilities |
| Oversized or hostile chat input | 2,000-character messages, at most 6 files, files recognised by content and binary content refused |
| Choosing a model that is not configured | The model picker only accepts models registered in TrueForge; keys are never entered in the browser |
| The model misquoting a figure in its reply | Every rupee amount in the reply is checked against the tool results and mismatches are flagged in red |
| Paying the same auction twice | Payouts and notices are recorded against a fingerprint of the input files and refused if repeated |
| A report that invents a figure or a row | `check_report` rejects the draft and lists each problem before the final answer |
| Actions nobody can trace afterwards | Every tool call, refusal and human decision goes to `out/audit.jsonl` |
| A key committed by mistake | `npm run secrets` scans every file git would publish |

`npm run security` runs 50 attack checks against both servers, the chat API and the money tools.

## Tests

```bash
npm test             # 62 cases, engine only: offline, free, under a second
npm run robustness   # 19 messy file formats must give the same answer
npm run edge         # 18 logic edge cases (last month, exact cap, empty bids, 500 tickets...)
npm run mutation     # plants 7 bugs in a copy of the engine and checks the tests catch them
npm run fuzz         # 500 random groups: engine and independent check must agree
npm run security     # 50 attack checks on the servers, chat API and money tools
npm run secrets      # no keys or secret files in anything git would publish
npm run test:all     # all of the above
npm run eval:quick   # one case per type (27) through the full agent in TrueForge
npm run eval         # all 62 cases through the full agent
```

The expected answers are produced by `scripts/make-cases.mjs` from how each case was built, using a separate reference calculation, not by running the engine.

| Measure | Result |
|---|---|
| Engine, 62 cases across 27 case types | 62/62 |
| Messy formats (semicolons, odd headers, P/NP, "nil", Rs., 09 vs 9, wide group file) | 19/19 |
| Logic edge cases | 18/18 |
| Planted bugs caught by the tests | 7/7 |
| Random groups (fuzz), engine vs independent check | 500/500 (also 2,000/2,000 with another seed) |
| Security attack checks | 50/50 |
| Secrets scan | clean |
| Full agent, one case per type (27), Claude Haiku 5.5 via the TrueFoundry gateway | 27/27, about 10 s and 27k tokens per case, no fallback needed |
| Model cost for those 27 agent runs (from the listed price) | about USD 0.10 in total, under half a cent per case |
| Full agent, one case per type (27), Qwen 3.8 Flash via OpenRouter (earlier run) | 27/27, about 20 s and 15k tokens per case, USD 0.035 |

## Rules applied

Chit Funds Act 1982 as amended in 2019: definitions in s.2 (defaulting and prized subscribers), the chit agreement's maximum discount and distribution in s.6(1), the 40% discount ceiling in s.6(3), a lot for tied bids in s.6(4), the two-subscriber quorum in s.16(2), the 7% commission ceiling in s.21(1)(b), and payment on security or deduction of future subscriptions in s.22(1). State chit laws can differ; the agreement's limits are read from `group.csv` and checked against the central Act.

## Limitations

- One group and one month per run.
- The true cost of the prize is an estimate: it compares the prize now with the full chit amount at the end.
- Only auctions decided by bid; draws by lot alone are not computed, only requested.
- Penalty interest on arrears is listed, not computed.
- The legal ceilings are those of the central Act; a state law with lower limits must be entered as the agreement's limits.

## Credits

Team Hooligans: John Titus, Kevin Mathew, Edwin Aby. The TrueForge client, start script and runner are reused from the team's earlier `itc-recon-agent`. Built with TrueForge (MIT), `@truefoundry/trueforge-sdk`, `@modelcontextprotocol/sdk` and `zod`. AI coding assistant used: Claude Code.
