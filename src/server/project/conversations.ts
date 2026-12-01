// Conversations between agents, the Operator and people, grouped into threads for the dashboard's chat view:
//   question  a gtv_ask ticket: the question, the Operator's routing, the teammate's answer
//   conflict  a detected clash: what gtv told each side, acknowledgements
//   task      a board task handed to someone, and notes sent about it
//   note      a message a lead sent from the dashboard
// Built from tickets, conflicts and the messages table (every message delivered into an agent).

import type { Engine } from "./engine.ts";
import type { BoardNote, Conflict, Level, Message, Ticket } from "../../shared/types.ts";
import { oneLine } from "../../shared/types.ts";
import { parseJson } from "../../shared/db.ts";
import { cachedSummaries } from "./summaries.ts";
import { incidents } from "./incidents.ts";

export interface ChatEntry {
  id: string;
  from: string; // a developer (their agent), "operator", "gtv", or a dashboard user
  to: string | null;
  at: string;
  kind: string; // question | forward | answer | human | conflict | ack | note | task | work | system
  body: string;
  /** One line for the bubble header; body is the detail behind it. */
  summary?: string;
  /** What a work note is about (progress, decision, blocker, question, done). */
  tag?: string | null;
  /** Messages delivered into an agent: when the agent received it (null = not yet). */
  delivered_at?: string | null;
  reply_to?: string | null;
  recipients?: { dev: string; delivered_at: string | null }[];
  human?: boolean;
  audience?: "agent" | "human" | "operator";
}

/** A brain summary of a thread or a day, cached in the summaries table. */
export interface AiSummary {
  text: string;
  detail: string[];
  at: string;
}

export interface Thread {
  id: string;
  kind: "question" | "conflict" | "task" | "note";
  title: string;
  status: string;
  level?: Level;
  participants: string[];
  started_at: string;
  updated_at: string;
  entries: ChatEntry[];
  /** Conflict threads: the facts, so the dashboard writes its own headline instead of gtv's sentence. */
  conflict?: { layer: string; kind: string; dev_a: string; dev_b: string; subject: string };
  /** Questions: the choices the asker offered, shown as buttons while a person has to decide. */
  options?: string[];
  /** Questions: the board task the asking session was working on. */
  board_id?: string;
  ai_summary?: AiSummary;
}

const strip = (body: string) => body.replace(/^\[gtv[^\]]*\]\s*/, "").replace(/\n\(conflict [^)]*\)$/, "");

function questionThread(t: Ticket, msgs: Message[], boardId?: string): Thread {
  const delivery = msgs.find((m) => m.kind === "ticket_question" && m.to_dev === t.to_dev);
  const entries: ChatEntry[] = [
    {
      id: `${t.id}:q`,
      from: t.from_dev,
      to: t.to_dev ?? "operator",
      at: t.created_at,
      kind: "question",
      audience: t.tier === 3 ? "human" : t.to_dev ? "agent" : "operator",
      delivered_at: t.tier === 2 && t.to_dev ? (delivery?.delivered_at ?? null) : undefined,
      human: false,
      body: t.question + (t.context ? `\n\n${t.context}` : ""),
      summary: oneLine(t.question, 160),
    },
  ];
  for (const m of msgs) {
    const kind = m.kind === "ticket_question" ? "forward" : m.kind === "human_request" ? "human" : m.kind === "ticket_answer" ? "answer" : "note";
    // The asker's own "forwarded to X" notice adds nothing to the thread.
    if (kind === "answer" && /^Question \S+ (was forwarded|is waiting)/.test(m.body)) continue;
    const body = strip(m.body)
      .replace(/\nAnswer with the gtv_reply tool[\s\S]*$/, "")
      .replace(/\nReply in a terminal:[\s\S]*$/, "")
      .replace(/\nOptions: .*$/m, "") // the choices are shown under the question
      .replace(/^Q: [\s\S]*?\nA: /, ""); // answers repeat the question: the thread already shows it
    // A question asked straight to a teammate is delivered word for word: the asker's bubble already says it.
    if (kind === "forward" && body.trim() === t.question.trim()) continue;
    entries.push({
      id: m.id,
      from: m.from_dev ?? "gtv",
      to: m.to_dev,
      at: m.created_at,
      kind,
      human: kind === "answer" ? t.answered_by?.endsWith(" (human)") : undefined,
      body,
      summary: oneLine(body, 160),
      delivered_at: m.delivered_at ?? null,
    });
  }
  // A synchronous answer (gtv_ask returned it directly) has no message: take it from the ticket.
  if (t.answer && (t.status === "answered" || t.status === "closed" || t.status === "expired") && !entries.some((e) => e.kind === "answer"))
    entries.push({
      id: `${t.id}:a`,
      from: t.answered_by?.replace(/'s agent$| \(human\)$/, "") ?? "operator",
      to: t.from_dev,
      at: t.updated_at,
      kind: "answer",
      human: t.answered_by?.endsWith(" (human)"),
      body: t.answer,
      summary: oneLine(t.answer, 160),
    });
  return finish({
    id: t.id,
    kind: "question",
    title: t.question.length > 90 ? `${t.question.slice(0, 89)}…` : t.question,
    status: t.status,
    participants: [],
    started_at: t.created_at,
    updated_at: t.updated_at,
    entries,
    options: t.options?.length ? t.options : undefined,
    board_id: boardId,
  });
}

function conflictThread(c: Conflict, msgs: Message[], acks: { ts: string; actor: string | null; type: string }[]): Thread {
  const entries: ChatEntry[] = [{ id: `${c.id}:d`, from: "gtv", to: null, at: c.created_at, kind: "conflict", body: c.message }];
  for (const m of msgs)
    entries.push({
      id: m.id,
      from: m.from_dev ?? "gtv",
      to: m.to_dev,
      at: m.created_at,
      kind: "conflict",
      body: strip(m.body),
      delivered_at: m.delivered_at ?? null,
    });
  for (const a of acks)
    entries.push({
      id: `${c.id}:${a.ts}`,
      from: a.actor ?? "?",
      to: null,
      at: a.ts,
      kind: "ack",
      body: a.type === "conflict_ack" ? "đã biết, đang phối hợp" : a.type === "conflict_dismiss" ? "bỏ qua conflict này" : "mở lại",
    });
  return finish({
    id: c.id,
    kind: "conflict",
    title: `${c.dev_a} ↔ ${c.dev_b}: ${c.subject}`,
    status: c.status,
    level: c.level,
    conflict: { layer: c.layer, kind: c.kind, dev_a: c.dev_a, dev_b: c.dev_b, subject: c.subject },
    participants: [c.dev_a, c.dev_b].filter((d) => d !== "main"),
    started_at: c.created_at,
    updated_at: c.updated_at,
    entries,
  });
}

function finish(t: Thread): Thread {
  t.entries.sort((a, b) => a.at.localeCompare(b.at));
  const people = new Set(t.participants);
  for (const e of t.entries) for (const p of [e.from, e.to]) if (p && p !== "gtv") people.add(p);
  t.participants = [...people];
  t.updated_at = t.entries.reduce((m, e) => (e.at > m ? e.at : m), t.updated_at);
  return t;
}

/** The board task each session was working on when it asked (its latest registration with a board item). */
function boardOfSession(engine: Engine): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of engine.db.all<{ session_id: string; board_id: string }>(
    `SELECT session_id, board_id FROM tasks WHERE board_id IS NOT NULL ORDER BY created_at`,
  ))
    out.set(r.session_id, r.board_id);
  return out;
}

/** The most recently active threads; `kinds` keeps only those thread kinds (before the limit is applied). */
export function conversations(engine: Engine, limit = 40, kinds?: string[], ref?: string): Thread[] {
  const db = engine.db;
  const byRef = new Map<string, Message[]>();
  const loose: Message[] = [];
  const boardOf = boardOfSession(engine);
  const tickets = engine.store.tickets().filter((t) => !ref || t.id === ref || (t.board_id ?? boardOf.get(t.from_session)) === ref);
  const targeted = ref ? JSON.stringify([ref, ...tickets.map((t) => t.id)]) : undefined;
  const rows = ref
    ? db.all<Message>(
        `SELECT * FROM messages WHERE ref_id IN (SELECT value FROM json_each(?)) OR
          ref_id IN (SELECT id FROM board_notes WHERE board_id = ? AND kind = 'chat') ORDER BY created_at DESC`,
        targeted!,
        ref,
      )
    : db.all<Message>(`SELECT * FROM messages ORDER BY created_at DESC LIMIT 2000`);
  for (const m of rows.reverse()) {
    if (m.ref_id) {
      const list = byRef.get(m.ref_id) ?? [];
      list.push(m);
      byRef.set(m.ref_id, list);
    } else loose.push(m);
  }
  const threads: Thread[] = [];
  for (const t of tickets) {
    threads.push(questionThread(t, byRef.get(t.id) ?? [], (t.board_id ?? boardOf.get(t.from_session)) || undefined));
    byRef.delete(t.id);
  }
  const acks = new Map<string, { ts: string; actor: string | null; type: string }[]>();
  for (const e of db.all<{ ts: string; actor: string | null; type: string; payload: string }>(
    `SELECT ts, actor, type, payload FROM event_log WHERE type IN ('conflict_ack','conflict_dismiss','conflict_reopen') ORDER BY id DESC LIMIT 500`,
  )) {
    const id = parseJson<{ id?: string }>(e.payload, {}).id;
    if (id) acks.set(id, [...(acks.get(id) ?? []), e]);
  }
  for (const c of engine.store.conflicts("all").slice(0, 150)) {
    const msgs = byRef.get(c.id) ?? [];
    byRef.delete(c.id);
    if (c.level === "info" && !msgs.length) continue; // info is never sent to agents: not a conversation
    threads.push(conflictThread(c, msgs, acks.get(c.id) ?? []));
  }
  // Work notes agents and people wrote on board items (gtv_log_work, finish summaries): part of that task's thread.
  const notesByItem = new Map<string, BoardNote[]>();
  for (const n of (ref
    ? db.all<BoardNote>(`SELECT * FROM board_notes WHERE kind IN ('note','chat') AND board_id = ? ORDER BY created_at DESC`, ref)
    : db.all<BoardNote>(`SELECT * FROM board_notes WHERE kind IN ('note','chat') ORDER BY created_at DESC LIMIT 400`)
  ).reverse()) {
    const list = notesByItem.get(n.board_id) ?? [];
    list.push(n);
    notesByItem.set(n.board_id, list);
  }
  const deliveries = new Map<string, Message[]>();
  for (const notes of notesByItem.values()) {
    for (const n of notes) {
      if (n.kind !== "chat") continue;
      const messages = byRef.get(n.id);
      if (messages) {
        deliveries.set(n.id, messages);
        byRef.delete(n.id);
      }
    }
  }
  // Board tasks handed out, and notes sent about something.
  for (const ref of new Set([...byRef.keys(), ...notesByItem.keys()])) {
    const msgs = byRef.get(ref) ?? [];
    const notes = notesByItem.get(ref) ?? [];
    const item = engine.board.get(ref);
    if (!item && (!msgs.length || ref.startsWith("bn_"))) continue; // chat inbox copies whose original is outside the recent list
    const entries: ChatEntry[] = [
      ...msgs.map((m) => {
        const body = strip(m.body);
        return {
          id: m.id,
          from: m.from_dev ?? "gtv",
          to: m.to_dev,
          at: m.created_at,
          kind: item ? "task" : "note",
          body,
          summary: oneLine(body, 160),
          delivered_at: m.delivered_at ?? null,
        };
      }),
      ...notes.map((n) => ({
        id: n.id,
        from: n.author,
        to: null,
        at: n.created_at,
        kind: n.kind === "chat" ? "chat" : "work",
        human: n.kind === "chat" ? true : undefined,
        reply_to: n.reply_to,
        recipients: n.kind === "chat" ? (deliveries.get(n.id) ?? []).map((m) => ({ dev: m.to_dev, delivered_at: m.delivered_at ?? null })) : undefined,
        body: n.body,
        summary: n.summary ?? oneLine(n.body, 160),
        tag: n.kind === "chat" ? undefined : (n.tag ?? "progress"),
      })),
    ];
    const times = entries.map((e) => e.at).sort();
    threads.push(
      finish({
        id: ref,
        kind: item ? "task" : "note",
        title: item ? item.title : `Ghi chú về ${ref}`,
        status: item?.status ?? "sent",
        participants: item?.assignee ? [item.assignee] : [],
        started_at: times[0],
        updated_at: times.at(-1)!,
        entries,
      }),
    );
  }
  // Notes from the dashboard without a subject: one thread per recipient.
  const notes = new Map<string, Message[]>();
  for (const m of loose.filter((x) => x.kind === "info" && x.from_dev && x.from_dev !== "gtv")) notes.set(m.to_dev, [...(notes.get(m.to_dev) ?? []), m]);
  for (const [dev, msgs] of notes)
    threads.push(
      finish({
        id: `note:${dev}`,
        kind: "note",
        title: `Ghi chú gửi ${dev}`,
        status: "sent",
        participants: [],
        started_at: msgs[0].created_at,
        updated_at: msgs.at(-1)!.created_at,
        entries: msgs.map((m) => ({
          id: m.id,
          from: m.from_dev!,
          to: m.to_dev,
          at: m.created_at,
          kind: "note",
          body: strip(m.body),
          delivered_at: m.delivered_at ?? null,
        })),
      }),
    );
  const out = threads
    .filter((t) => (!ref || t.id === ref || t.board_id === ref) && (!kinds?.length || kinds.includes(t.kind)))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, limit);
  const cached = cachedSummaries(
    db,
    out.map((t) => t.id),
  );
  for (const t of out) {
    const s = cached.get(t.id);
    if (s) t.ai_summary = s;
  }
  return out;
}

export interface AttentionItem {
  kind: "conflict" | "question" | "overdue" | "blocked" | "unassigned" | "stale";
  level: Level;
  title: string;
  detail: string;
  ref: string;
  at: string;
  /** Conflicts: the facts, so the dashboard writes a short headline instead of gtv's sentence. */
  conflict?: { kind: string; subject: string; dev_a: string; dev_b: string };
  /** Questions: who asked whom, and the board task the asker was on. */
  ticket?: { from_dev: string; to_dev: string | null; tier: number };
  board?: { id: string; title: string };
}

/** No session of in-progress work has been seen for this long: someone should check on it. */
const STALE_MS = 24 * 3600_000;

/** What a lead should look at now, most serious first. */
export function attention(engine: Engine): AttentionItem[] {
  const out: AttentionItem[] = [];
  // One item per incident (pair of people), not per conflict row.
  const listedConflicts = new Set<string>();
  for (const i of incidents(engine, "active"))
    if (i.status === "open" && (i.level === "high" || i.level === "critical")) {
      for (const e of i.evidence) listedConflicts.add(e.id);
      out.push({
        kind: "conflict",
        level: i.level,
        title: `${i.dev_a} ↔ ${i.dev_b}: ${i.headline.subject}`,
        detail: i.evidence[0]?.message ?? "",
        ref: i.id,
        at: i.updated_at,
        conflict: { kind: i.headline.kind, subject: i.headline.subject, dev_a: i.dev_a, dev_b: i.dev_b },
      });
    }
  const boardOf = boardOfSession(engine);
  const boardRef = (ticket: Ticket) => {
    const b = ticket.board_id ?? boardOf.get(ticket.from_session);
    const item = b ? engine.board.get(b) : undefined;
    return item ? { id: item.id, title: item.title } : undefined;
  };
  for (const t of engine.store.tickets({ status: ["waiting_human"] }))
    out.push({
      kind: "question",
      level: "high",
      title: `${t.from_dev} cần ${t.to_dev ?? "một người"} quyết định`,
      detail: t.forwarded_question ?? t.question,
      ref: t.id,
      at: t.updated_at,
      ticket: { from_dev: t.from_dev, to_dev: t.to_dev ?? null, tier: t.tier },
      board: boardRef(t),
    });
  const stale = Date.now() - 15 * 60_000;
  for (const t of engine.store.tickets({ status: ["forwarded"] }))
    if (Date.parse(t.updated_at) < stale)
      out.push({
        kind: "question",
        level: "warning",
        title: `${t.to_dev} chưa trả lời ${t.from_dev}`,
        detail: t.forwarded_question ?? t.question,
        ref: t.id,
        at: t.updated_at,
        ticket: { from_dev: t.from_dev, to_dev: t.to_dev ?? null, tier: t.tier },
        board: boardRef(t),
      });
  const askedAbout = new Set(out.filter((a) => a.kind === "question" && a.board).map((a) => a.board!.id));
  for (const b of engine.board.list({ open: true })) {
    // Work blocked only by an incident or a question already listed above would repeat it: list the task when nothing else does.
    const explained = b.conflicts.some((c) => listedConflicts.has(c.id)) || (b.waiting.length > 0 && askedAbout.has(b.id));
    if (b.blocked && (b.status === "blocked" || !explained))
      out.push({
        kind: "blocked",
        level: "high",
        title: `Việc bị chặn: ${b.title}`,
        detail: b.conflicts[0]?.message ?? (b.waiting.length ? `Chờ ${b.waiting[0].to_dev ?? "một người"} trả lời` : "Đánh dấu bị chặn"),
        ref: b.id,
        at: b.updated_at,
      });
    if (b.overdue)
      out.push({
        kind: "overdue",
        level: b.priority === "urgent" || b.priority === "high" ? "high" : "warning",
        title: `Quá hạn: ${b.title}`,
        detail: `Hạn ${b.due_date}${b.assignee ? ` · ${b.assignee}` : " · chưa giao"}`,
        ref: b.id,
        at: b.updated_at,
      });
    if (!b.assignee && b.status === "todo" && (b.priority === "urgent" || b.priority === "high"))
      out.push({
        kind: "unassigned",
        level: "warning",
        title: `Chưa ai nhận: ${b.title}`,
        detail: `Ưu tiên ${b.priority === "urgent" ? "khẩn" : "cao"}`,
        ref: b.id,
        at: b.updated_at,
      });
    if (b.status === "in_progress" && b.work.every((w) => w.session_status !== "active")) {
      const seen = [b.updated_at, ...b.work.map((w) => w.last_seen ?? "")].reduce((m, x) => (x > m ? x : m), "");
      if (Date.now() - Date.parse(seen) > STALE_MS)
        out.push({
          kind: "stale",
          level: "warning",
          title: `Im lặng: ${b.title}`,
          detail: `${b.assignee ?? "Chưa giao"} · không agent nào chạy từ ${seen.slice(0, 10)}`,
          ref: b.id,
          at: seen,
        });
    }
  }
  const rank: Record<Level, number> = { critical: 3, high: 2, warning: 1, info: 0 };
  return out.sort((a, b) => rank[b.level] - rank[a.level] || b.at.localeCompare(a.at));
}
