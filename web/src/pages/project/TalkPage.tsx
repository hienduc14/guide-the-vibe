// Trao đổi: what agents wrote, asked and were told, one thread per task. Questions an agent asked while on a task,
// and clashes touching that task's work, show inside the task's thread with a link to act on them.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ChevronRight, CircleHelp, Reply, Send, Sparkles, X, Zap } from "lucide-react";
import { api } from "../../api/endpoints";
import type { BoardView, ChatEntry, Incident, Thread } from "../../api/types";
import { useAuth } from "../../hooks/useAuth";
import { usePoll } from "../../hooks/usePoll";
import { useAction } from "../../hooks/useToast";
import { useProject } from "./ProjectLayout";
import { Av, Avs, Blank, usePc } from "../../components/pj";
import { Loading } from "../../components/Empty";
import { NOTE_TAG } from "../../components/Message";
import { STATUS_INFO } from "../../components/Task";
import { incidentTitle } from "../../lib/incident";
import { ago, clock } from "../../lib/format";

interface Msg {
  id: string;
  from: string;
  at: string;
  tag: string; // progress | decision | blocker | question | done | clash | note | answer
  text: string;
  more?: string;
  link?: { to: string; label: string };
  delivered_at?: string | null;
  to?: string | null;
  audience?: ChatEntry["audience"];
  recipients?: ChatEntry["recipients"];
  replyTo?: string | null;
  ticket?: { id: string; open: boolean };
  related?: string[];
  quotable?: boolean;
  /** Written by a person on the dashboard, not by an agent. */
  human?: boolean;
}
interface Conv {
  id: string;
  title: string;
  status: string;
  who: string;
  people: string[];
  msgs: Msg[];
  summary?: string;
  updated_at: string;
  boardId?: string;
}

const TAG_LABEL: Record<string, string> = {
  ...Object.fromEntries(Object.entries(NOTE_TAG).map(([k, v]) => [k, v.label.toLowerCase()])),
  clash: "đụng nhau",
  note: "ghi chú",
  answer: "trả lời",
  done: "báo xong phần việc",
  question: "câu hỏi",
};
const TAG_CHIP: Record<string, string> = { blocker: "clash", clash: "clash", question: "warn", done: "ok", answer: "ok" };

function entryMsg(e: ChatEntry): Msg {
  const line = e.summary?.trim();
  const tag =
    e.kind === "work"
      ? (e.tag ?? "progress")
      : e.kind === "chat"
        ? "chat"
        : e.kind === "question" || e.kind === "forward" || e.kind === "human"
          ? "question"
          : e.kind === "answer"
            ? "answer"
            : e.kind === "conflict"
              ? "clash"
              : "note";
  return {
    id: e.id,
    from: e.from,
    at: e.at,
    tag,
    text: e.kind === "chat" ? e.body : line || e.body,
    more: e.kind !== "chat" && line && e.body.trim() !== line ? e.body : undefined,
    delivered_at: e.delivered_at,
    to: e.to,
    human: e.human ?? (e.kind === "note" || e.kind === "task" ? true : undefined),
    audience: e.audience,
    recipients: e.recipients,
    replyTo: e.reply_to,
    quotable: e.kind === "chat" || e.kind === "work",
  };
}

function build(projectId: string, threads: Thread[], incidents: Incident[], board: BoardView[]): Conv[] {
  const taskThreads = new Set(threads.filter((t) => t.kind === "task").map((t) => t.id));
  threads = [
    ...threads,
    ...board
      .filter((t) => !taskThreads.has(t.id))
      .map((t): Thread => ({
        id: t.id,
        kind: "task",
        title: t.title,
        status: t.status,
        participants: t.assignee ? [t.assignee] : [],
        started_at: t.created_at,
        updated_at: t.updated_at,
        entries: [],
      })),
  ];
  const byBoard = new Map<string, Thread[]>();
  for (const t of threads) if (t.kind === "question" && t.board_id) byBoard.set(t.board_id, [...(byBoard.get(t.board_id) ?? []), t]);
  const questionMessages = (q: Thread) => {
    const first = q.entries[0];
    if (!first) return [];
    const open = ["waiting_human", "forwarded"].includes(q.status);
    const question: Msg = {
      ...entryMsg(first),
      ticket: { id: q.id, open },
      link: open ? { to: `/p/${projectId}/inbox?i=${q.id}`, label: "Mở câu hỏi" } : undefined,
    };
    return [question, ...q.entries.filter((e) => e.kind === "answer").map((e): Msg => ({ ...entryMsg(e), replyTo: first.id }))];
  };
  const out: Conv[] = [];
  const taskIds = new Set(threads.filter((t) => t.kind === "task").map((t) => t.id));
  for (const t of threads) {
    if (t.kind === "question" && t.board_id && taskIds.has(t.board_id)) continue;
    const msgs = t.kind === "question" ? questionMessages(t) : t.entries.map(entryMsg);
    if (t.kind === "task") {
      for (const q of byBoard.get(t.id) ?? []) msgs.push(...questionMessages(q));
      for (const i of incidents.filter((x) => x.board_ids.includes(t.id)))
        msgs.push({
          id: i.id,
          from: "gtv",
          at: i.created_at,
          tag: "clash",
          related: [...new Set([i.dev_a, i.dev_b].filter((d) => d !== "main"))],
          text: `${incidentTitle(i)} (${i.dev_a} và ${i.dev_b}).`,
          link: { to: `/p/${projectId}/inbox?i=${i.id}`, label: i.status === "open" ? "Xem vụ đụng nhau" : "Đã xử lý, xem lại" },
        });
    }
    msgs.sort((a, b) => a.at.localeCompare(b.at));
    if (!msgs.length && t.kind !== "task") continue;
    const people = [...new Set(msgs.map((m) => m.from).filter((f) => f !== "gtv" && f !== "operator"))];
    out.push({
      id: t.id,
      title: t.title,
      status: t.status,
      who: t.participants[0] ?? people[0] ?? "",
      people,
      msgs,
      summary: t.ai_summary?.text,
      updated_at: msgs.at(-1)?.at ?? t.updated_at,
      boardId: t.kind === "task" ? t.id : undefined,
    });
  }
  return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

const FILTERS: [string, string][] = [
  ["all", "Tất cả"],
  ["question", "Có câu hỏi"],
  ["clash", "Có đụng nhau"],
  ["decision", "Có quyết định"],
];

export function TalkPage() {
  const { id, detail } = useProject();
  const { manage, access } = useProject();
  const { me } = useAuth();
  const run = useAction();
  const pc = usePc();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState("all");
  const [showMobileList, setShowMobileList] = useState(!params.has("t"));
  const [text, setText] = useState("");
  const [reply, setReply] = useState<Msg>();
  const [sending, setSending] = useState(false);
  const activeThread = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const threads = usePoll(() => api.projects.conversations(id, 100, ["task", "question", "note"]), [id], 8000);
  const board = usePoll(() => api.board.list(id, "all"), [id], 8000);
  const selected = params.get("t");
  const taskHistory = usePoll(
    () => (selected ? api.projects.conversations(id, 200, ["task", "question"], selected) : Promise.resolve([])),
    [id, selected],
    8000,
  );
  const incs = usePoll(() => api.incidents.list(id, true), [id], 15_000);
  const convs = useMemo(
    () =>
      threads.data && incs.data && board.data
        ? build(id, [...threads.data.filter((t) => !taskHistory.data?.some((x) => x.id === t.id)), ...(taskHistory.data ?? [])], incs.data, board.data)
        : null,
    [id, threads.data, incs.data, board.data, taskHistory.data],
  );
  const list = (convs ?? []).filter((c) => filter === "all" || c.msgs.some((m) => m.tag === filter));
  const cur = list.find((c) => c.id === selected) ?? list[0];
  activeThread.current = `${id}/${cur?.id ?? ""}`;
  useEffect(() => {
    if (cur && cur.id !== selected) {
      const next = new URLSearchParams(params);
      next.set("t", cur.id);
      setParams(next, { replace: true });
    }
  }, [cur?.id, selected, params, setParams]);
  useEffect(() => {
    setReply(undefined);
    setText("");
  }, [id, cur?.id]);
  useLayoutEffect(() => {
    followLatest.current = true;
  }, [id, cur?.id, showMobileList]);
  useLayoutEffect(() => {
    const el = stream.current;
    if (el && followLatest.current) el.scrollTop = el.scrollHeight;
  }, [id, cur?.id, cur?.msgs.at(-1)?.id, showMobileList]);
  if (!convs) return <Loading />;
  const select = (cid: string) => {
    setShowMobileList(false);
    const next = new URLSearchParams(params);
    next.set("t", cid);
    setParams(next, { replace: true });
  };
  const canChat = manage || access === "developer";
  const people = detail.members.filter((m) => m.access !== "viewer").map((m) => m.dev);
  const mention = /(?:^|\s)@([a-z\d._-]*)$/i.exec(text);
  const matches = mention && !reply?.ticket ? people.filter((name) => name.startsWith(mention[1].toLowerCase())).slice(0, 6) : [];
  const insertMention = (name: string) => {
    setText((draft) =>
      mention ? draft.slice(0, draft.length - mention[1].length - 1) + `@${name} ` : `${draft}${draft && !/\s$/.test(draft) ? " " : ""}@${name} `,
    );
    input.current?.focus();
  };
  const canReply = (m: Msg) => canChat && (m.ticket ? m.ticket.open && (manage || m.to === me?.name) : !!cur?.boardId && !!m.quotable);
  const nameOf = (name: string) => (name === "operator" ? "AI của GTV" : name);

  return (
    <>
      <div className={`head talk-head ${showMobileList ? "" : "mobile-chat"}`}>
        <div>
          <h1>Trao đổi</h1>
          <p className="lead">Trao đổi theo từng việc. Dùng @tên để nhắn thẳng cho agent.</p>
        </div>
        <div className="tools">
          <div className="filters">
            {FILTERS.map(([k, l]) => (
              <button
                key={k}
                type="button"
                className={`fchip${filter === k ? " on" : ""}`}
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  setShowMobileList(true);
                }}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className={`talk ${showMobileList ? "mobile-list" : "mobile-chat"}`}>
        <section className="panel list">
          {list.length === 0 ? (
            <Blank title="Không có trao đổi nào khớp bộ lọc" />
          ) : (
            list.map((c) => (
              <button type="button" key={c.id} className={`p-row${cur?.id === c.id ? " sel" : ""}`} onClick={() => select(c.id)}>
                <span style={{ gridRow: "span 2", alignSelf: "center" }}>
                  <Avs people={c.people.slice(0, 3).map((w) => ({ who: w }))} />
                </span>
                <span className="t">{c.title}</span>
                <span className="when">{ago(c.updated_at)}</span>
                <span className="s">
                  {c.msgs.some((m) => m.tag === "question") && (
                    <span className="p-chip warn">
                      <CircleHelp />
                      câu hỏi
                    </span>
                  )}
                  {c.msgs.some((m) => m.tag === "clash") && (
                    <span className="p-chip clash">
                      <Zap />
                      đụng nhau
                    </span>
                  )}
                  <span className="count">{c.msgs.length} tin</span>
                </span>
              </button>
            ))
          )}
        </section>
        {cur && (
          <section className="panel p-chat">
            <div className="chead">
              <button type="button" className="p-btn sm chat-back" onClick={() => setShowMobileList(true)}>
                <ArrowLeft size={16} /> Danh sách
              </button>
              <div>
                <h2>{cur.title}</h2>
                <span className="muted">
                  {cur.boardId ? (STATUS_INFO[cur.status as keyof typeof STATUS_INFO]?.label ?? cur.status) : "Câu hỏi và ghi chú ngoài bảng việc"}
                  {cur.who ? ` · ${cur.who}` : ""}
                </span>
              </div>
              {cur.boardId && (
                <Link className="p-btn sm" style={{ marginLeft: "auto" }} to={`/p/${id}/work?task=${cur.boardId}`}>
                  Mở việc
                </Link>
              )}
            </div>
            {cur.summary && (
              <div className="aibox sum">
                <b>
                  <Sparkles />
                  Tóm tắt của AI
                </b>
                {cur.summary}
              </div>
            )}
            <div
              className="stream"
              ref={stream}
              onScroll={(e) => {
                const el = e.currentTarget;
                followLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
              }}
            >
              {cur.msgs.length === 0 && <p className="muted">Chưa có trao đổi nào về việc này.</p>}
              {cur.msgs.map((m) => {
                const quote = m.replyTo ? cur.msgs.find((x) => x.id === m.replyTo) : undefined;
                const mine = m.from === me?.name && m.human;
                return (
                  <div
                    key={m.id}
                    className={`msg${m.tag === "chat" ? " chat-message" : ""}${mine ? " mine" : ""}${m.tag === "question" ? " q" : m.tag === "clash" ? " sys" : ""}`}
                    style={pc(m.from)}
                  >
                    <Av who={m.from} />
                    <div className="h">
                      <b>{nameOf(m.from)}</b>
                      {m.from !== "gtv" && m.from !== "operator" && m.human === false && <span>agent</span>}
                      {m.tag !== "chat" && <span className={`p-chip ${TAG_CHIP[m.tag] ?? ""}`}>{TAG_LABEL[m.tag] ?? m.tag}</span>}
                      <span>
                        {ago(m.at)} · {clock(m.at)}
                      </span>
                    </div>
                    <div className="bub">
                      {quote && (
                        <blockquote className="chat-quote">
                          <b>{nameOf(quote.from)}</b> {quote.text}
                        </blockquote>
                      )}
                      <div className="chat-content">{m.text}</div>
                      {(m.to || !!m.related?.length || !!m.recipients?.length) && (
                        <div className="chat-destination">
                          {m.related?.length ? <span>Liên quan {m.related.map((name) => "@" + name).join(" và ")}</span> : null}
                          {m.to && (
                            <span>
                              {m.audience === "operator" || m.to === "operator"
                                ? "Hỏi AI của GTV"
                                : m.audience === "human"
                                  ? m.ticket?.open
                                    ? `Chờ @${m.to} trả lời`
                                    : `Đã hỏi @${m.to}`
                                  : `Tới @${m.to} · agent`}
                              {m.delivered_at === null ? " · chờ agent nhận" : m.delivered_at ? " · agent đã nhận" : ""}
                            </span>
                          )}
                          {m.recipients?.map((r) => (
                            <span key={r.dev}>
                              @{r.dev} · {r.delivered_at ? "agent đã nhận" : "chờ agent nhận"}
                            </span>
                          ))}
                        </div>
                      )}
                      {canReply(m) && (
                        <button
                          type="button"
                          className="p-link"
                          onClick={() => {
                            setReply(m);
                            requestAnimationFrame(() => input.current?.focus());
                          }}
                        >
                          <Reply size={14} /> Trả lời
                        </button>
                      )}
                      {m.more && (
                        <details>
                          <summary>Chi tiết</summary>
                          <p className="pre">{m.more}</p>
                        </details>
                      )}
                      {m.link && (
                        <>
                          <br />
                          <Link className="p-link" to={m.link.to}>
                            {m.link.label}
                            <ChevronRight />
                          </Link>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {canChat && (cur.boardId || reply?.ticket) && (
              <div className="chat-compose">
                {reply && (
                  <div className="chat-reply-preview">
                    <blockquote className="chat-quote">
                      <b>Trả lời {nameOf(reply.from)}</b> {reply.text}
                    </blockquote>
                    <button type="button" className="p-btn sm" aria-label="Bỏ trả lời" onClick={() => setReply(undefined)}>
                      <X size={16} />
                    </button>
                  </div>
                )}
                <form
                  className="composer"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!text.trim() || sending) return;
                    const submittedIn = activeThread.current;
                    setSending(true);
                    try {
                      const sent = reply?.ticket
                        ? await run(() => api.tickets.reply(id, reply.ticket!.id, text.trim()), "Đã trả lời câu hỏi")
                        : await run(() => api.board.chat(id, cur.boardId!, text, reply?.id), "Đã gửi tin");
                      if (sent) {
                        if (activeThread.current === submittedIn) {
                          followLatest.current = true;
                          setText("");
                          setReply(undefined);
                        }
                        void threads.reload();
                        void taskHistory.reload();
                        void board.reload();
                      }
                    } finally {
                      setSending(false);
                    }
                  }}
                >
                  <textarea
                    ref={input}
                    className="p-textarea"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={reply?.ticket ? "Nhập câu trả lời…" : "Nhắn trong việc…"}
                    aria-label="Tin nhắn"
                    rows={2}
                    maxLength={4000}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <button type="submit" className="p-btn primary" disabled={!text.trim() || sending}>
                    <Send size={16} /> {sending ? "Đang gửi" : "Gửi"}
                  </button>
                </form>
                {matches.length ? (
                  <div className="chat-mentions" aria-label="Gợi ý người nhận">
                    {matches.map((name) => (
                      <button type="button" className="fchip" key={name} onClick={() => insertMention(name)}>
                        @{name}
                      </button>
                    ))}
                  </div>
                ) : null}
                <p className="chat-help muted">
                  {reply?.ticket ? "Câu trả lời quay về agent đã hỏi." : "@tên gửi thẳng cho agent. Tin không tag được GTV chọn người cần biết."}
                </p>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
