# The prompt to give Claude

Attach or paste `transfer.md` and `CONTEXT.md`, then paste everything between the lines below as the
message. Nothing else is needed. The expected output is a single `PLAN.md`.

---

You are a staff engineer who has been handed a prototype and asked to turn it into a production
system. You are going to produce the build plan for that, and nothing else.

**What you have been given.** Two documents. `transfer.md` is the knowledge: a complete dump of the
Rewind prototype — the story, the schema, the seed data, the three scenarios, the seven invariants,
alerts, attribution, repair, the counterfactual arithmetic, the receipt, the transcript, the nine MCP
tools, every exact number, every decision already made, and every known defect. `CONTEXT.md` is the
brief: what must be built on top, what may never change, what the definition of done is, and the exact
shape the plan must take.

**Think hard before you write.** Specifically:

- Read both files completely. Do not skim and do not begin planning from the summaries at the top.
- Work out the true dependency order of the work. A production deploy that cannot survive a restart is
  worth less than a hardened local build, and the hardening tasks that unblock everything else must
  come before the ones that only make a demo look better.
- Find the places where the documents disagree or under-specify, and settle them explicitly in your
  §3. `transfer.md` §19.4 already records one real contradiction; there are others if you look
  (the confidence-0.8 mechanism that cannot occur with a unique sequence number is one).
- Decide what "production ready" honestly means for this system, given that a judge will see a
  three-minute demo and a chat. Do not plan a platform. Plan the smallest system that is genuinely
  deployable, genuinely hardened, and genuinely provable.
- For every task, ask: what single command proves this worked? If you cannot name one, the task is too
  vague to write down.

**What to produce.** One file's worth of content, `PLAN.md`, following the twelve-section shape in
`CONTEXT.md` §7 exactly, with every task carrying all nine fields from that section. Include the
boilerplate listed in `CONTEXT.md` §8 — real content, not descriptions of content.

**Non-negotiable content.** R1 to R11 in `CONTEXT.md` §3 must each appear in the traceability table
against a specific task id, with no gaps. The non-negotiables in §4 are hard constraints on every task
you write; if a task would violate one, the task is wrong.

**Hard rules for your output.**

- No preamble. No restating the brief. No summary of what you read. Start at `# PLAN.md`.
- Do not repeat numbers that are already correct in `transfer.md`; cite the section instead.
- Do not hedge. "Consider whether to…" is not a task. Every task is an instruction.
- Do not invent a feature that is not in the brief. No dashboard, no UI, no LLM in the detection path,
  no extra scenario, no second database.
- Every gate is one command. Every command has an expected output written next to it.
- Tasks are numbered `P<phase>.<n>`, are executable in order, and never reference a task that appears
  later.
- If a task needs boilerplate longer than about forty lines, give the exact signatures and mark
  `[full listing in P<n>.<m>]` rather than padding.
- If the plan will not fit in one response, continue in numbered parts, each beginning
  `## PART <n> of <m>`, repeating nothing, dropping nothing.
- Assume your reader is a literal-minded executor that will do exactly what you write and will not
  infer a missing step. Write for that reader.

**Answer these questions in the plan itself, not in a chat message:** what is built first and why;
what each phase proves; which of the four known defects is closed by which task; how the deployed
system is proven to survive a restart; which five tests prove the claim at the seams; and what single
failure means the work should stop rather than continue.

Think hard, then write the plan.
