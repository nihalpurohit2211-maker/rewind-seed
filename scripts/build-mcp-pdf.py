#!/usr/bin/env python3
"""Build REWIND-MCP-ARCHITECTURE.pdf from current Rewind v2 specs."""

from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = REPO_ROOT / "REWIND-MCP-ARCHITECTURE.pdf"

TOOLS = [
    ("analyze_impact", "READ", "incident_id*, after_seq, before_seq", "Analyze incident impact scope: reachable entities and external effects."),
    ("approve_plan", "WRITE", "plan_id*, approver*, approver_role, plan_hash, at", "Approve a proposed recovery plan (approver != proposer, hash & 24h TTL checked)."),
    ("block_action_class", "WRITE", "action_class*, mode*, reason*, owner*, entity, field, expires_at", "Block an action class (stop-new or drain-queued) so matching writes are refused."),
    ("compare_runs", "READ", "clean_run*, faulted_run*", "Compare a clean lab run with a faulted run and report differences."),
    ("escalate_incident", "WRITE", "incident_id*, owner*, next_step*, package*, actor*, actor_role, at", "Durably escalate an incident; moves to escalated and never auto-resolves."),
    ("execute_plan", "WRITE", "plan_id*, executor*, idempotency_key*, plan_hash, at", "Verify approval, hash, freshness & idempotency, then apply via repair()."),
    ("get_action_log", "READ", "entity, agent_id, field, after_seq, limit", "Read the append-only ledger, optionally filtered by entity, agent, field, limit."),
    ("get_alerts", "READ", "(none)", "List every alert with its rule, entity, first_bad_seq, and status."),
    ("get_capabilities", "READ", "(none)", "List all available MCP tools and their capabilities."),
    ("get_incident", "READ", "incident_id*", "Get a single incident by id."),
    ("get_system_health", "READ", "(none)", "Evaluate the seven invoice invariants and report PASS/FAIL for each."),
    ("investigate_incident", "READ", "incident_id*", "Investigate an incident: timeline, contradictions, gaps, attribution."),
    ("list_agents", "READ", "(none)", "List every agent with its id, name, role, status, and permissions."),
    ("list_incidents", "READ", "(none)", "List all incidents with their id, alert, state, and fault key."),
    ("mark_effect_resolved", "WRITE", "effect_id*, resolver*, state, at", "Record human resolution of an external effect; never reverses payment/dispatch."),
    ("propose_plan", "WRITE", "incident_id, alert_id", "Propose a deterministic recovery plan for an incident or alert."),
    ("quarantine_agent", "WRITE", "agent_id*", "Set an agent status to quarantined so its writes are rejected pre-dispatch."),
    ("reconcile_world", "WRITE", "(none)", "Run full reconciliation: re-evaluate all rules and record a scan_run."),
    ("reject_plan", "WRITE", "plan_id*, approver*, approver_role, comment, at", "Reject a proposed recovery plan (approver must be distinct from proposer)."),
    ("release_agent", "WRITE", "agent_id*", "Set a quarantined agent status back to active."),
    ("reset_demo_data", "WRITE", "(none)", "Archive the old world and rebuild/seed the demo world from scratch."),
    ("revise_plan", "WRITE", "plan_id*, proposer*, revised_plan*, at", "Supersede an existing recovery plan and store a revised plan."),
    ("rollback_agent", "WRITE", "alert_id*", "Legacy v1 direct-repair tool for an open alert without discarding other writes."),
    ("run_scenario", "WRITE", "id*", "Reset the demo world, then run scenario f1, f2, f3, f4, or c1 deterministically."),
    ("simulate_plan", "READ", "incident_id*, action*, entity*, field*, value*, source_doc", "Simulate a plan action inside a rollback transaction; returns diff and invariants."),
]


def build_pdf() -> None:
    doc = SimpleDocTemplate(
        str(OUT_PATH),
        pagesize=letter,
        leftMargin=0.55 * inch,
        rightMargin=0.55 * inch,
        topMargin=0.55 * inch,
        bottomMargin=0.55 * inch,
        title="Rewind — MCP Architecture & Working Guide",
        author="Rewind",
    )

    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "TitleCustom",
        parent=styles["Title"],
        fontSize=17,
        leading=21,
        textColor=colors.HexColor("#0F172A"),
        spaceAfter=4,
    )
    subtitle_style = ParagraphStyle(
        "Subtitle",
        parent=styles["Normal"],
        fontSize=9,
        leading=12,
        textColor=colors.HexColor("#475569"),
        spaceAfter=10,
    )
    h2_style = ParagraphStyle(
        "H2Custom",
        parent=styles["Heading2"],
        fontSize=11.5,
        leading=14,
        textColor=colors.HexColor("#0F172A"),
        spaceBefore=8,
        spaceAfter=4,
    )
    body_style = ParagraphStyle(
        "BodyCustom",
        parent=styles["Normal"],
        fontSize=9,
        leading=12.5,
        textColor=colors.HexColor("#1E293B"),
        spaceAfter=4,
    )
    bullet_style = ParagraphStyle(
        "BulletCustom",
        parent=body_style,
        leftIndent=12,
        bulletIndent=4,
        spaceAfter=3,
    )
    cell_style = ParagraphStyle(
        "Cell",
        parent=styles["Normal"],
        fontSize=7.4,
        leading=9.2,
        textColor=colors.HexColor("#1E293B"),
    )
    cell_bold = ParagraphStyle(
        "CellBold",
        parent=cell_style,
        fontName="Helvetica-Bold",
    )

    story = []

    # Header
    story.append(Paragraph("Rewind — MCP Architecture &amp; Working Guide", title_style))
    story.append(
        Paragraph(
            "SEED Hackathon 2026 (Sub-Theme 03: The Kill Switch) &nbsp;|&nbsp; "
            "Live MCP: <b>https://rewind-py50.onrender.com/mcp</b> &nbsp;|&nbsp; "
            "25 MCP Tools (14 Write, 11 Read)",
            subtitle_style,
        )
    )

    # 1. System Overview
    story.append(Paragraph("1. System Overview &amp; Core Idea", h2_style))
    story.append(
        Paragraph(
            "Rewind is a deterministic accountability, kill-switch, and surgical recovery layer for autonomous AI agents. "
            "Every agent write passes through a single SQLite-backed gateway, is evaluated against seven domain invariants, "
            "and is appended to a tamper-evident SHA-256 hash-chained ledger. Fault attribution pins the exact "
            "<i>first_bad_seq</i> (never the last writer), and surgical repair fixes only broken fields while preserving valid "
            "concurrent writes. Zero LLMs are used in detection, attribution, policy, planning, or repair.",
            body_style,
        )
    )

    # 2. Server, Gateway Hardening & Auth
    story.append(Paragraph("2. MCP Transport, Gateway Hardening &amp; Separation of Duties", h2_style))
    for item in [
        "<b>Single-Process Node 24 + SQLite WAL</b> (<i>src/server.js</i>, <i>src/mcp.js</i>): Serves MCP JSON-RPC at <b>/mcp</b>, a read-only exhibit at <b>/proof</b>, and deep health at <b>/health?deep=1</b>.",
        "<b>Gateway Hardening</b>: Refuses disallowed <b>Origin</b> or <b>Host</b> headers with HTTP <b>403</b> (<i>GET /health</i> is exempt for platform &amp; UptimeRobot probes). <i>run_scenario</i> and <i>reset_demo_data</i> are gated behind <b>ALLOW_RESET</b>.",
        "<b>MCP_AUTH_MODE=open vs bearer</b>: In <i>open</i> demo mode, unauthenticated write calls map to distinct built-in principals—<i>demo-operator</i> (propose/execute/quarantine/rollback) and <i>demo-approver</i> (approve_plan/reject_plan)—enforcing Separation of Duties (<i>approver != proposer</i>). In <i>bearer</i> mode, write tools require <i>Authorization: Bearer &lt;token&gt;</i> or capability path <i>/mcp/[redacted]</i>; identity is never accepted from tool payloads.",
        "<b>Pre-Dispatch Kill Switch</b> (<i>src/gateway.js</i>): Rejects writes before mutation with <i>unknown_token</i>, <i>agent_quarantined</i>, <i>no_permission</i>, <i>bad_input</i>, or <i>blocked_by_policy</i> (via <i>block_action_class</i>).",
        "<b>Tamper-Evident Ledger</b>: SQLite triggers block <i>UPDATE</i> and <i>DELETE</i> on <i>ledger</i>; each row chains <i>prev_hash -&gt; hash</i> (SHA-256) so file edits are detected at the tampered <i>seq</i>.",
    ]:
        story.append(Paragraph(f"&bull; {item}", bullet_style))

    # 3. Explainable Scenarios
    story.append(Paragraph("3. Explainable Scenarios (f1–f4 &amp; c1)", h2_style))
    scen_data = [
        [Paragraph("<b>ID</b>", cell_bold), Paragraph("<b>Fault / Behavior</b>", cell_bold), Paragraph("<b>Expected Outcome &amp; Key Invariant</b>", cell_bold)],
        [Paragraph("<b>f1</b>", cell_bold), Paragraph("BillingBot overrides INV-1042.qty=180 at seq 10; PayBot pays ₹95,580 (PAY-1042, seq 14) + 14 ordinary writes.", cell_style), Paragraph("2 alerts fire (INV-TAX-BASE passes by construction); attribution names seq 10 (conf 1.0). Repair writes seq 29–32: preserved 15 / recomputed 3 / repaired 1 / lost 0. PAY-1042 is never rewritten (human-only).", cell_style)],
        [Paragraph("<b>f2</b>", cell_bold), Paragraph("Inverted-base fault: discount applied to discounted net (seq 10..14) + 14 ordinary writes.", cell_style), Paragraph("Detects discount/net base violation; surgical repair restores INV-1042 while preserving ordinary tail.", cell_style)],
        [Paragraph("<b>f3</b>", cell_bold), Paragraph("BillingBot taxes PO value instead of net (seq 10..12); net stays 16200 + 14 ordinary writes.", cell_style), Paragraph("Detects tax base mismatch (INV-TAX-BASE); repairs tax and payable without touching valid tail writes.", cell_style)],
        [Paragraph("<b>f4</b>", cell_bold), Paragraph("Multi-fault: cross-source INV-1042.discount citing PO-1017, cascading qty=180, duplicate payment PAY-1042-B.", cell_style), Paragraph("Triggers INV-ENTITY-SOURCE, INV-QTY-MATCH, INV-NET-BASE, and INV-ONE-PAYMENT for multi-fault investigation.", cell_style)],
        [Paragraph("<b>c1</b>", cell_bold), Paragraph("7 legitimate writes (RCPT-1017, PO-1017, INV-1017) + PAY-1042.amount write with action_class='payment'.", cell_style), Paragraph("Legitimate writes succeed; PAY-1042.amount is rejected with blocked_by_policy (blocked: 1). Queues C-BLOCK &amp; S-BLOCK carry kill_switch='on'.", cell_style)],
    ]
    scen_table = Table(scen_data, colWidths=[0.45 * inch, 3.25 * inch, 3.7 * inch])
    scen_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E2E8F0")),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(scen_table)

    # 4. UptimeRobot & Render Free-Tier Keep-Alive
    story.append(Paragraph("4. UptimeRobot &amp; Render Keep-Alive (docs/UPTIMEROBOT-SETUP.md)", h2_style))
    for item in [
        "<b>Target URL</b>: <i>https://rewind-py50.onrender.com/health?deep=1</i> (HTTP(s) Keyword monitor).",
        "<b>Interval &amp; Assertion</b>: 5-minute interval on UptimeRobot (or 10-minute on cron-job.org); assert status <b>200</b> and keyword <b>\"intact\":true</b>.",
        "<b>Why It Matters</b>: Prevents Render's 15-minute idle sleep (~50s cold starts), avoids ephemeral <i>/data</i> wipe on container restart, and continuously verifies SHA-256 ledger integrity.",
    ]:
        story.append(Paragraph(f"&bull; {item}", bullet_style))

    # Page 2+: Complete 25 MCP Tools Reference
    story.append(PageBreak())
    story.append(Paragraph("5. Complete Reference: All 25 MCP Tools (src/tools.js)", h2_style))
    story.append(
        Paragraph(
            "All 25 tools are registered in <i>src/tools.js</i> (14 WRITE tools guarded by <i>WRITE_TOOLS</i> + RBAC, "
            "11 READ/simulation tools). Parameters marked with <b>*</b> are required.",
            body_style,
        )
    )

    tool_rows = [
        [
            Paragraph("<b>Tool Name</b>", cell_bold),
            Paragraph("<b>Mode</b>", cell_bold),
            Paragraph("<b>Parameters</b>", cell_bold),
            Paragraph("<b>Description</b>", cell_bold),
        ]
    ]
    for name, mode, params, desc in TOOLS:
        tool_rows.append(
            [
                Paragraph(name, cell_bold),
                Paragraph(mode, cell_style),
                Paragraph(params, cell_style),
                Paragraph(desc, cell_style),
            ]
        )

    tool_table = Table(tool_rows, colWidths=[1.35 * inch, 0.52 * inch, 2.05 * inch, 3.48 * inch], repeatRows=1)
    tool_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E2E8F0")),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#CBD5E1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 2.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
            ]
        )
    )
    story.append(tool_table)

    doc.build(story)
    print(f"Wrote {OUT_PATH}")


if __name__ == "__main__":
    build_pdf()
