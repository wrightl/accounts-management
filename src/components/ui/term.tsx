"use client";

import { useId } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { lowerFirst, plainWord, type PlainWord, type PlainWordId } from "@/lib/plain-words";

/**
 * Both words for one accounting term. CSS shows the formal one, or the plain
 * one when the person has turned on plain language, so this works in server
 * components and changes as soon as the preference does.
 */
export function TermWords({
  id,
  lower = false,
  short = false,
}: {
  id: PlainWordId;
  lower?: boolean;
  /** Use the short plain word, for tight spaces such as the sidebar. */
  short?: boolean;
}) {
  const word: PlainWord = plainWord(id);
  const shown = (text: string) => (lower ? lowerFirst(text) : text);
  const plain = short ? (word.short ?? word.plain) : word.plain;
  return (
    <>
      <span data-term-standard="">{shown(word.formal)}</span>
      <span data-term-plain="">{shown(plain)}</span>
    </>
  );
}

/**
 * An accounting term people can hover or focus to learn what it means. In
 * plain language mode it reads in everyday words and the tooltip gives the
 * formal word, so people still learn what their accountant calls it.
 *
 * Inside a link or button, use `<TermWords>`: a focusable term there would
 * put one control inside another.
 */
export function Term({ id, lower = false }: { id: PlainWordId; lower?: boolean }) {
  const tooltipId = useId();
  const word = plainWord(id);
  return (
    <Tooltip
      id={tooltipId}
      content={
        <>
          <span className="block font-medium">
            <span data-term-standard="">
              {word.formal}, or {lowerFirst(word.plain)}
            </span>
            <span data-term-plain="">Your accountant calls this: {word.formal}</span>
          </span>
          <span className="mt-1 block">{word.meaning}</span>
          <span className="mt-1 block text-muted">{word.why}</span>
        </>
      }
    >
      <span
        tabIndex={0}
        aria-describedby={tooltipId}
        className="cursor-help underline decoration-dotted decoration-muted underline-offset-2"
      >
        <TermWords id={id} lower={lower} />
      </span>
    </Tooltip>
  );
}
