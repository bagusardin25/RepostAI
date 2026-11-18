"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  addDirectorRule,
  deleteDirectorRule,
  getDirector,
  getDirectorCalls,
  getDirectorHistory,
  getDirectorMemory,
  sendDirectorMessage,
  type DirectorCall,
  type DirectorMessage,
  type DirectorStatus,
  type MemoryRule,
  type MemoryVersion,
  type StyleMemoryView,
} from "@frontend/lib/api";
import { formatRelative, platformLabel } from "@frontend/lib/format";
import { PageHeader } from "@frontend/components/page-header";
import { useToast } from "@frontend/components/toast";
import { IconChevronRight, IconRefresh } from "@frontend/components/icons";

// Direction: an extension of RepostAI's studio look (warm paper / studio black, one tally-orange accent,
// IBM Plex). This page is a quiet control room: status first, then what the Director remembers, then the
// conversation and the call log. Colour only for status (ok / warn / bad) and the one primary action per form.

const RULE_SCOPES = ["moment", "hook", "caption", "hashtags", "pacing", "subtitles", "look", "audio", "other"] as const;
const RULE_PLATFORMS: MemoryRule["platform"][] = ["all", "tiktok", "instagram", "x"];
const TASK_LABEL: Record<string, string> = {
  planPack: "Plan the pack",
  writeDrafts: "Write the drafts",
  planEdits: "Plan the edits",
  distillStyle: "Update style memory",
  writeFollowUp: "Follow-up note",
  chatReply: "Chat reply",
};
// While a chat reply is pending, history is polled every 3 s, for at most this long.
const REPLY_POLL_MS = 3000;
const REPLY_WAIT_MS = 3 * 60 * 1000;

function formatTokens(value: number) {
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function cacheShare(call: Pick<DirectorCall, "cacheReadTokens" | "cacheCreationTokens" | "inputTokens">) {
  const total = call.cacheReadTokens + call.cacheCreationTokens + call.inputTokens;
  return total > 0 ? Math.round((call.cacheReadTokens / total) * 100) : 0;
}

function scopeLabel(scope: string) {
  return scope.charAt(0).toUpperCase() + scope.slice(1);
}

export default function DirectorPage() {
  const toast = useToast();
  const [status, setStatus] = useState<DirectorStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [memory, setMemory] = useState<StyleMemoryView | null>(null);
  const [versions, setVersions] = useState<MemoryVersion[]>([]);
  const [messages, setMessages] = useState<DirectorMessage[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [calls, setCalls] = useState<DirectorCall[] | null>(null);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await getDirector();
      setStatus(next);
      setStatusError(null);
      setMemory((current) => current ?? next.memory);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not load the Director");
    }
  }, []);

  const loadMemory = useCallback(async () => {
    try {
      const next = await getDirectorMemory();
      setMemory(next.memory);
      setVersions(next.versions);
    } catch {
      // The status call carries the memory too; the page keeps that copy.
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const next = await getDirectorHistory(50);
      setMessages(next.messages);
      setHistoryError(null);
      return next.messages;
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Could not load the conversation");
      return null;
    }
  }, []);

  const loadCalls = useCallback(async () => {
    try {
      setCalls((await getDirectorCalls(20)).calls);
    } catch {
      setCalls([]);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadMemory();
    void loadHistory();
    void loadCalls();
  }, [loadStatus, loadMemory, loadHistory, loadCalls]);

  // Poll the history while the last message is the creator's and no reply has come yet.
  useEffect(() => {
    if (waitingSince === null) return;
    const timer = window.setInterval(async () => {
      const next = await loadHistory();
      const last = next?.at(-1);
      const replied = last && last.role !== "user";
      if (replied || Date.now() - waitingSince > REPLY_WAIT_MS) {
        setWaitingSince(null);
        void loadCalls();
        void loadStatus();
      }
    }, REPLY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waitingSince, loadHistory, loadCalls, loadStatus]);

  const configured = Boolean(status?.configured);

  return (
    <div className="space-y-8 max-w-3xl mx-auto min-w-0">
      <PageHeader
        kicker="Director"
        title="The editor behind the cuts"
        lede="It picks three moments, chooses an edit style for each clip and plans the cuts, zooms and captions. You review, copy and post them yourself."
        actions={
          <Link href="/desk" className="btn btn-ghost btn-sm">
            Back to desk
          </Link>
        }
      />

      <StatusPanel status={status} error={statusError} onRefresh={() => void loadStatus()} />

      <MemoryPanel
        memory={memory}
        versions={versions}
        onMemory={(next) => {
          setMemory(next);
          void loadMemory();
        }}
        toastError={(message) => toast.error(message)}
        toastSuccess={(message) => toast.success(message)}
      />

      <Conversation
        configured={configured}
        statusKnown={status !== null}
        messages={messages}
        error={historyError}
        waiting={waitingSince !== null}
        onSend={async (text) => {
          await sendDirectorMessage(text);
          await loadHistory();
          setWaitingSince(Date.now());
        }}
      />

      <div>
        <details className="disclosure panel">
          <summary className="px-1 py-[1.125rem]">
            <span className="flex items-center gap-2 min-w-0">
              <IconChevronRight className="disclosure-chevron h-3.5 w-3.5 text-[var(--fg-muted)]" aria-hidden="true" />
              <span>
                <span className="section-title block">Rules it always follows</span>
                <span className="text-xs text-[var(--fg-muted)]">Fixed in the app; your style memory adds to them</span>
              </span>
            </span>
          </summary>
          <div className="px-1 pb-6 border-t border-[var(--border)] pt-5">
            {status ? (
              <ul className="grid gap-2 sm:grid-cols-2 text-xs text-[var(--fg-muted)]">
                {status.tenets.map((tenet) => (
                  <li key={tenet} className="cell p-3 leading-relaxed">
                    {tenet}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[var(--fg-muted)]">{statusError ? "Could not load the rules." : "Loading…"}</p>
            )}
          </div>
        </details>

        <details className="disclosure panel">
          <summary className="px-1 py-[1.125rem]">
            <span className="flex items-center gap-2 min-w-0">
              <IconChevronRight className="disclosure-chevron h-3.5 w-3.5 text-[var(--fg-muted)]" aria-hidden="true" />
              <span>
                <span className="section-title block">Recent calls</span>
                <span className="text-xs text-[var(--fg-muted)]">
                  {calls === null
                    ? "Loading…"
                    : calls.length === 0
                      ? "No calls to Claude yet"
                      : `${calls.length} most recent · tokens, cache share and time`}
                </span>
              </span>
            </span>
          </summary>
          <div className="px-1 pb-6 border-t border-[var(--border)] pt-5 space-y-3">
            {status ? (
              <p className="text-xs text-[var(--fg-muted)]">
                Last 24 hours: {status.usage24h.calls} calls · {formatTokens(status.usage24h.inputTokens)} in ·{" "}
                {formatTokens(status.usage24h.outputTokens)} out · {Math.round(status.usage24h.cacheHitRatio * 100)}% read
                from cache
              </p>
            ) : null}
            {calls && calls.length > 0 ? (
              <ul className="space-y-2">
                {calls.map((call) => (
                  <li key={call.id} className="cell p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-[var(--fg)]">{TASK_LABEL[call.task] ?? call.task}</span>
                      <span className={`pill ${call.ok ? "pill-ok" : "pill-bad"}`}>
                        {call.ok ? "OK" : call.errorKind ? `Failed: ${call.errorKind}` : "Failed"}
                      </span>
                    </div>
                    <p className="timecode text-[11px] text-[var(--fg-muted)] break-words">
                      {formatTokens(call.inputTokens)} in · {formatTokens(call.outputTokens)} out · {cacheShare(call)}% from
                      cache · {(call.ms / 1000).toFixed(1)} s{call.stopReason ? ` · ${call.stopReason}` : ""}
                      {call.effort ? ` · effort ${call.effort}` : ""} · {formatRelative(call.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : calls ? (
              <p className="text-xs text-[var(--fg-muted)]">
                {configured
                  ? "Calls appear here once a pack runs or you send a message."
                  : "Nothing is sent to Claude while it is not configured."}
              </p>
            ) : null}
          </div>
        </details>
      </div>
    </div>
  );
}

function StatusPanel({
  status,
  error,
  onRefresh,
}: {
  status: DirectorStatus | null;
  error: string | null;
  onRefresh: () => void;
}) {
  const checking = !status && !error;
  const tone = !status ? "pill-warn" : status.configured && status.ok ? "pill-ok" : status.configured ? "pill-bad" : "pill-warn";
  const label = !status ? "Offline" : status.configured ? (status.ok ? "Connected" : "Error") : "Not configured";

  return (
    <section className="panel p-5 sm:p-6 space-y-4" aria-busy={checking} aria-labelledby="director-status-title">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <p className="timecode text-[11px] text-[var(--fg-muted)]">Status</p>
          <h2 id="director-status-title" className="section-title">
            {checking
              ? "Checking the Director…"
              : error
                ? "Can't reach the RepostAI server"
                : status?.configured
                  ? status.ok
                    ? "Ready to plan packs"
                    : "Claude answered with an error"
                  : "Claude is not configured"}
          </h2>
          <p className="text-xs text-[var(--fg-muted)] leading-relaxed max-w-lg">
            {error
              ? error
              : status && !status.configured
                ? "Packs still work: the moments come from alternative processing and every clip is edited by the chosen skill, without AI. Set ANTHROPIC_API_KEY on the server to turn the Director on."
                : "Style is taught from Approve, Save & approve, Reject and re-edits on the desk. You do not need this page to review clips."}
          </p>
        </div>
        {checking ? (
          <span className="skel h-6 w-24 rounded-full" aria-hidden="true" />
        ) : (
          <div className="flex items-center gap-2">
            <span className={`pill ${tone}`}>{label}</span>
            <button type="button" className="icon-btn" onClick={onRefresh} aria-label="Check the status again">
              <IconRefresh className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {status?.configured && status.error ? (
        <p className="text-xs text-bad" role="alert">
          {status.error}
        </p>
      ) : null}
      {status ? (
        <dl className="grid gap-2 grid-cols-2 sm:grid-cols-4 text-xs">
          <div className="cell p-3 min-w-0">
            <dt className="text-[var(--fg-muted)]">Model</dt>
            <dd className="text-[var(--fg)] break-words">{status.model}</dd>
          </div>
          <div className="cell p-3">
            <dt className="text-[var(--fg-muted)]">Refusal fallback</dt>
            <dd className="text-[var(--fg)]">{status.fallbacks ? "On" : "Off"}</dd>
          </div>
          <div className="cell p-3">
            <dt className="text-[var(--fg-muted)]">Effort: plan / edit</dt>
            <dd className="text-[var(--fg)]">
              {status.efforts.plan} / {status.efforts.edit}
            </dd>
          </div>
          <div className="cell p-3">
            <dt className="text-[var(--fg-muted)]">Calls, last 24 h</dt>
            <dd className="text-[var(--fg)]">{status.usage24h.calls}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

function MemoryPanel({
  memory,
  versions,
  onMemory,
  toastError,
  toastSuccess,
}: {
  memory: StyleMemoryView | null;
  versions: MemoryVersion[];
  onMemory: (memory: StyleMemoryView) => void;
  toastError: (message: string) => void;
  toastSuccess: (message: string) => void;
}) {
  const textId = useId();
  const kindId = useId();
  const platformId = useId();
  const scopeId = useId();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryRule["kind"]>("keep");
  const [platform, setPlatform] = useState<MemoryRule["platform"]>("all");
  const [scope, setScope] = useState<string>("hook");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setFormError("Write the rule first, for example “Start on the claim, no greeting”.");
      return;
    }
    setAdding(true);
    setFormError(null);
    try {
      const { memory: next } = await addDirectorRule({ text: trimmed, kind, platform, scope });
      onMemory(next);
      setText("");
      toastSuccess("Rule added. The next pack follows it.");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not add the rule");
    } finally {
      setAdding(false);
    }
  }

  async function remove(rule: MemoryRule) {
    setRemoving(rule.id);
    try {
      const { memory: next } = await deleteDirectorRule(rule.id);
      onMemory(next);
      toastSuccess("Rule removed");
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not remove the rule");
    } finally {
      setRemoving(null);
    }
  }

  return (
    <section className="panel p-5 sm:p-6 space-y-5" aria-labelledby="memory-title">
      <div className="space-y-1">
        <p className="timecode text-[11px] text-[var(--fg-muted)]">
          Style memory{memory && memory.version > 0 ? ` · version ${memory.version}` : ""}
          {memory?.updatedAt ? ` · updated ${formatRelative(memory.updatedAt)}` : ""}
          {versions.length > 1 ? ` · ${versions.length} versions` : ""}
        </p>
        <h2 id="memory-title" className="section-title">
          What it remembers about your style
        </h2>
        <p className="text-xs text-[var(--fg-muted)] leading-relaxed max-w-xl">
          {memory?.summary ||
            "Built from your reviews and re-edits. With Claude configured, it is rewritten after reviews; you can add or remove rules yourself at any time."}
        </p>
      </div>

      {memory && memory.changes.length > 0 ? (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-[var(--fg)]">For the next pack</h3>
          <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--fg-muted)] leading-relaxed">
            {memory.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-2">
        <h3 className="text-xs font-semibold text-[var(--fg)]">Rules</h3>
        {!memory ? (
          <p className="text-xs text-[var(--fg-muted)]">Loading…</p>
        ) : memory.rules.length === 0 ? (
          <p className="text-xs text-[var(--fg-muted)]">No rules yet. Review a pack, or add one below.</p>
        ) : (
          <ul className="space-y-2">
            {memory.rules.map((rule) => (
              <li key={rule.id} className="cell p-3 flex items-start justify-between gap-3 text-xs">
                <div className="min-w-0 space-y-1">
                  <p className="text-[var(--fg)] leading-relaxed break-words">
                    <span className={`font-semibold ${rule.kind === "avoid" ? "text-bad" : "text-ok"}`}>
                      {rule.kind === "avoid" ? "Avoid: " : "Keep: "}
                    </span>
                    {rule.text}
                  </p>
                  <p className="timecode text-[11px] text-[var(--fg-muted)]">
                    {rule.platform === "all" ? "All platforms" : platformLabel(rule.platform)} · {scopeLabel(rule.scope)} ·{" "}
                    {rule.source === "manual" ? "added by you" : `seen ${rule.evidence}×`}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet btn-xs btn-danger-quiet shrink-0"
                  disabled={removing === rule.id}
                  onClick={() => void remove(rule)}
                  aria-label={`Remove rule: ${rule.text}`}
                >
                  {removing === rule.id ? "Removing…" : "Remove"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form onSubmit={add} className="space-y-3 border-t border-[var(--border)] pt-4" noValidate>
        <h3 className="text-xs font-semibold text-[var(--fg)]">Add a rule</h3>
        <div className="space-y-1">
          <label htmlFor={textId} className="text-xs font-medium text-[var(--fg)]">
            Rule
          </label>
          <input
            id={textId}
            className="field text-sm"
            value={text}
            maxLength={140}
            onChange={(event) => {
              setText(event.target.value);
              setFormError(null);
            }}
            placeholder="Start on the claim, no greeting"
            aria-invalid={formError ? "true" : undefined}
            aria-describedby={formError ? `${textId}-error` : undefined}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor={kindId} className="text-xs font-medium text-[var(--fg)]">
              Keep or avoid
            </label>
            <select id={kindId} className="field text-sm" value={kind} onChange={(e) => setKind(e.target.value as MemoryRule["kind"])}>
              <option value="keep">Keep doing this</option>
              <option value="avoid">Avoid this</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={platformId} className="text-xs font-medium text-[var(--fg)]">
              Platform
            </label>
            <select
              id={platformId}
              className="field text-sm"
              value={platform}
              onChange={(e) => setPlatform(e.target.value as MemoryRule["platform"])}
            >
              {RULE_PLATFORMS.map((value) => (
                <option key={value} value={value}>
                  {value === "all" ? "All platforms" : platformLabel(value)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={scopeId} className="text-xs font-medium text-[var(--fg)]">
              About
            </label>
            <select id={scopeId} className="field text-sm" value={scope} onChange={(e) => setScope(e.target.value)}>
              {RULE_SCOPES.map((value) => (
                <option key={value} value={value}>
                  {scopeLabel(value)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {formError ? (
          <p id={`${textId}-error`} className="text-xs text-bad" role="alert">
            {formError}
          </p>
        ) : null}
        <button type="submit" className="btn btn-ghost btn-sm" disabled={adding}>
          {adding ? "Adding…" : "Add rule"}
        </button>
      </form>

      {memory && memory.skillPreferences.length > 0 ? (
        <div className="space-y-2 border-t border-[var(--border)] pt-4">
          <h3 className="text-xs font-semibold text-[var(--fg)]">Skill preferences</h3>
          <ul className="space-y-1.5 text-xs text-[var(--fg-muted)]">
            {memory.skillPreferences.map((pref) => (
              <li key={`${pref.skillId}-${pref.platform}`} className="leading-relaxed">
                <span className="font-medium text-[var(--fg)]">{pref.skillId}</span>
                {" · "}
                {pref.platform === "all" ? "all platforms" : platformLabel(pref.platform)}
                {" · "}
                {pref.weight > 0 ? "preferred" : pref.weight < 0 ? "avoided" : "neutral"}
                {pref.reason ? `: ${pref.reason}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Conversation({
  configured,
  statusKnown,
  messages,
  error,
  waiting,
  onSend,
}: {
  configured: boolean;
  statusKnown: boolean;
  messages: DirectorMessage[] | null;
  error: string | null;
  waiting: boolean;
  onSend: (text: string) => Promise<void>;
}) {
  const inputId = useId();
  const hintId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages?.length, waiting]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setSendError(null);
    try {
      await onSend(text);
      setDraft("");
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send the message");
    } finally {
      setSending(false);
    }
  }

  const disabled = !configured || sending || waiting;

  return (
    <section className="panel overflow-hidden" aria-labelledby="conversation-title">
      <div className="px-5 pt-5 sm:px-6 sm:pt-6 pb-3 space-y-1">
        <h2 id="conversation-title" className="section-title">
          Conversation
        </h2>
        <p className="text-xs text-[var(--fg-muted)]">
          Ask about a pack or tell it what to change next time. Pack notes and memory updates show here too.
        </p>
      </div>
      <div ref={listRef} className="max-h-[28rem] overflow-y-auto border-t border-[var(--border)] p-4 space-y-3" aria-live="polite">
        {error ? (
          <p className="text-xs text-bad" role="alert">
            {error}
          </p>
        ) : messages === null ? (
          <p className="text-xs text-[var(--fg-muted)]">Loading the conversation…</p>
        ) : messages.length === 0 ? (
          <p className="text-xs text-[var(--fg-muted)]">No messages yet. Run a pack or send a note below.</p>
        ) : (
          messages.map((message) => <MessageRow key={message.id} message={message} />)
        )}
        {waiting ? (
          <div className="cell px-3 py-2.5 text-xs text-[var(--fg-muted)] flex items-center gap-2 w-fit" role="status">
            <span className="timecode text-[10px]">Director is replying</span>
            <span className="flex items-center gap-1" aria-hidden="true">
              <span className="typing-dot" />
              <span className="typing-dot" />
              <span className="typing-dot" />
            </span>
          </div>
        ) : null}
      </div>
      <form className="border-t border-[var(--border)] p-3 space-y-2" onSubmit={submit}>
        <label htmlFor={inputId} className="sr-only">
          Message to the Director
        </label>
        <div className="flex gap-2">
          <input
            id={inputId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={configured ? "Message the Director" : "Chat needs Claude"}
            className="field flex-1 min-w-0 text-sm"
            disabled={disabled}
            aria-describedby={!configured && statusKnown ? hintId : undefined}
          />
          <button type="submit" className="btn btn-primary btn-sm shrink-0" disabled={disabled || !draft.trim()}>
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
        {!configured && statusKnown ? (
          <p id={hintId} className="text-[11px] text-[var(--fg-muted)]">
            Claude is not configured, so the Director cannot reply. Set ANTHROPIC_API_KEY on the server.
          </p>
        ) : null}
        {sendError ? (
          <p className="text-xs text-bad" role="alert">
            {sendError}
          </p>
        ) : null}
      </form>
    </section>
  );
}

function MessageRow({ message }: { message: DirectorMessage }) {
  if (message.role === "event") {
    return (
      <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
        <span className="timecode text-[10px] mr-1.5">{formatRelative(message.createdAt)}</span>
        {message.text}
        {message.jobId ? (
          <>
            {" "}
            <Link href={`/jobs/${message.jobId}`} className="underline underline-offset-4 hover:text-[var(--fg)]">
              Open pack
            </Link>
          </>
        ) : null}
      </p>
    );
  }
  const fromDirector = message.role === "director";
  return (
    <article
      className={`cell px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
        fromDirector ? "" : "border-[var(--border-strong)] sm:ml-10"
      }`}
    >
      <p className="timecode text-[10px] text-[var(--fg-muted)] mb-1">
        {fromDirector ? (message.kind === "follow_up" ? "Director · pack note" : "Director") : "You"} ·{" "}
        {formatRelative(message.createdAt)}
      </p>
      <span className="text-[var(--fg)]">{message.text}</span>
      {message.error ? <p className="mt-1 text-bad">{message.error}</p> : null}
      {message.jobId && fromDirector ? (
        <p className="mt-1">
          <Link href={`/jobs/${message.jobId}`} className="underline underline-offset-4 text-[var(--fg-muted)] hover:text-[var(--fg)]">
            Open pack
          </Link>
        </p>
      ) : null}
    </article>
  );
}
