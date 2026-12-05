"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { askBookkeeper, confirmTellAlfa, tellAlfa } from "@/actions/bookkeeper";
import { Button } from "@/components/ui/button";
import { FieldError, Label, Textarea } from "@/components/ui/form";
import type { Proposal } from "@/lib/bookkeeper/tell";

const EXAMPLES = [
  "What did we spend on software in the last quarter?",
  "Who are our biggest clients this year?",
  "Which invoices are overdue?",
];
const VAT_EXAMPLE = "How much VAT do we owe this quarter so far?";
const TELL_EXAMPLES = [
  "Invoice Acme Ltd £1,200 for March's consultancy",
  "I paid £45 for train tickets to the client yesterday with my own card",
  "New client: Bright Bakery, orders@brightbakery.co.uk",
];

type Mode = "ask" | "tell";

type CardState =
  | { kind: "waiting" }
  | { kind: "creating" }
  | { kind: "created"; href: string; message: string }
  | { kind: "failed"; error: string };

type Entry =
  | { kind: "answer"; question: string; answer: string; sources: string[] }
  | {
      kind: "tell";
      id: number;
      text: string;
      message: string;
      proposals: Array<Proposal & { key: number; state: CardState }>;
    };

export function AskBox({
  remaining,
  vatRegistered,
  initialQuestion = "",
  canTell = false,
}: {
  remaining: number;
  vatRegistered: boolean;
  /** A question to start with, such as one about a figure; it waits for the person to ask it. */
  initialQuestion?: string;
  /** Whether the person can add records, so can tell Alfa about things to record. */
  canTell?: boolean;
}) {
  const examples = vatRegistered
    ? [...EXAMPLES.slice(0, 2), VAT_EXAMPLE, ...EXAMPLES.slice(2)]
    : EXAMPLES;
  const [mode, setMode] = useState<Mode>("ask");
  const [text, setText] = useState(initialQuestion.slice(0, 500));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [used, setUsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const nextId = useRef(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const left = Math.max(0, remaining - used);
  const telling = mode === "tell" && canTell;

  function send(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return;
    setError(null);
    startTransition(async () => {
      if (telling) {
        const result = await tellAlfa(trimmed);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setUsed((n) => n + 1);
        const id = nextId.current++;
        setEntries((prev) => [
          {
            kind: "tell",
            id,
            text: trimmed,
            message: result.message,
            proposals: result.proposals.map((p, i) => ({ ...p, key: i, state: { kind: "waiting" } })),
          },
          ...prev,
        ]);
      } else {
        const result = await askBookkeeper(trimmed);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setUsed((n) => n + 1);
        setEntries((prev) => [
          { kind: "answer", question: trimmed, answer: result.answer, sources: result.sources },
          ...prev,
        ]);
      }
      setText("");
    });
  }

  function setCard(entryId: number, key: number, state: CardState | null) {
    setEntries((prev) =>
      prev.map((e) =>
        e.kind === "tell" && e.id === entryId
          ? {
              ...e,
              proposals: state
                ? e.proposals.map((p) => (p.key === key ? { ...p, state } : p))
                : e.proposals.filter((p) => p.key !== key),
            }
          : e,
      ),
    );
  }

  async function create(entryId: number, proposal: Proposal & { key: number }) {
    setCard(entryId, proposal.key, { kind: "creating" });
    try {
      const result = await confirmTellAlfa({ tool: proposal.tool, input: proposal.input });
      setCard(
        entryId,
        proposal.key,
        result.ok
          ? { kind: "created", href: result.href, message: result.message }
          : { kind: "failed", error: result.error },
      );
    } catch {
      setCard(entryId, proposal.key, {
        kind: "failed",
        error: "Couldn't reach Alfa. Check whether it was created before trying again.",
      });
    }
  }

  function change(entryId: number, key: number, original: string) {
    setCard(entryId, key, null);
    setMode("tell");
    setText(original);
    box.current?.focus();
  }

  const shownExamples = telling ? TELL_EXAMPLES : examples;

  return (
    <div className="space-y-4">
      {canTell ? (
        <div role="group" aria-label="What you want to do" className="flex gap-2">
          {(
            [
              ["ask", "Ask a question"],
              ["tell", "Tell Alfa"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => {
                setMode(value);
                setError(null);
              }}
              className={
                mode === value
                  ? "rounded-full border border-navy bg-navy px-3 py-1 text-sm text-white"
                  : "rounded-full border border-border bg-surface px-3 py-1 text-sm hover:bg-wash"
              }
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <Label htmlFor="question">
          {telling ? "Tell Alfa what happened" : "Ask about your books"}
        </Label>
        {telling ? (
          <p className="text-sm text-muted">
            Alfa shows you what it would record. Nothing is made until you press Create draft.
          </p>
        ) : null}
        <Textarea
          id="question"
          ref={box}
          rows={2}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          placeholder={telling ? TELL_EXAMPLES[0] : EXAMPLES[0]}
          disabled={pending}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending || !text.trim()}>
            {pending ? (telling ? "Working it out…" : "Looking it up…") : telling ? "Tell Alfa" : "Ask"}
          </Button>
          <span className="text-xs text-muted">{left} AI questions left today</span>
        </div>
        <FieldError>{error}</FieldError>
      </form>

      {entries.length === 0 ? (
        <div className="flex flex-wrap gap-2">
          {shownExamples.map((ex) => (
            <button
              key={ex}
              type="button"
              disabled={pending}
              onClick={() => (telling ? setText(ex) : send(ex))}
              className="rounded-full border border-border bg-surface px-3 py-1 text-sm hover:bg-wash"
            >
              {ex}
            </button>
          ))}
        </div>
      ) : (
        <ol className="space-y-4" aria-live="polite">
          {entries.map((entry, i) =>
            entry.kind === "answer" ? (
              <li key={`a-${i}`} className="rounded-xl border border-border bg-surface p-4">
                <p className="text-sm text-muted">{entry.question}</p>
                <p className="mt-2 whitespace-pre-wrap">{entry.answer}</p>
                {entry.sources.length > 0 ? (
                  <p className="mt-2 text-xs text-muted">Based on: {entry.sources.join("; ")}</p>
                ) : null}
              </li>
            ) : (
              <li key={`t-${entry.id}`} className="rounded-xl border border-border bg-surface p-4">
                <p className="text-sm text-muted">{entry.text}</p>
                <p className="mt-2 whitespace-pre-wrap">{entry.message}</p>
                {entry.proposals.length > 0 ? (
                  <ul className="mt-3 space-y-3">
                    {entry.proposals.map((p) => (
                      <ProposalCard
                        key={p.key}
                        proposal={p}
                        onCreate={() => create(entry.id, p)}
                        onChange={() => change(entry.id, p.key, entry.text)}
                        onCancel={() => setCard(entry.id, p.key, null)}
                      />
                    ))}
                  </ul>
                ) : null}
              </li>
            ),
          )}
        </ol>
      )}
    </div>
  );
}

function ProposalCard({
  proposal,
  onCreate,
  onChange,
  onCancel,
}: {
  proposal: Proposal & { state: CardState };
  onCreate: () => void;
  onChange: () => void;
  onCancel: () => void;
}) {
  const { state } = proposal;
  const busy = state.kind === "creating";
  return (
    <li className="rounded-lg border border-border p-3">
      <p className="font-medium">{proposal.title}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {proposal.fields.map((f, i) => (
          <div key={`${f.label}-${i}`} className="contents">
            <dt className="text-muted">{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {state.kind === "created" ? (
        <p className="mt-3 text-sm">
          {state.message}{" "}
          <Link href={state.href} className="underline">
            Open in Alfa
          </Link>
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={onCreate}>
              {busy ? "Creating…" : "Create draft"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={onChange}>
              Change
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
          {state.kind === "failed" ? <FieldError>{state.error}</FieldError> : null}
        </>
      )}
    </li>
  );
}
