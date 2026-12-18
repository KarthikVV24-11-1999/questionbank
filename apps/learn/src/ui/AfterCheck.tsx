import type { JSX } from "react";
import { ContentRenderer } from "@questionbank/content-renderer";
import type { SlotCheckDto, SlotSolutionDto } from "../api/schemas.js";
import type { SittableSlot } from "../package/types.js";
import { TOKENS } from "../tokens.js";
import type { PracticeLinks } from "./practice-links.js";
import { useRemote } from "./use-remote.js";

/**
 * What a learner is shown once a question is checked (Track P, P-2; UX-ARCHITECTURE §4 moment 2 and §7): how it came out, in words that name the thing and do not judge the person (§15), then the
 * solution in the order that moment needs — why the option *they* chose is tempting, the method, and the rest folded away.
 *
 * **What is not there is said, not hidden.** A question with no solution says so plainly; one whose solution cannot be fetched says that, and that opening the question again asks again. A solution
 * with nothing on the learner's own option starts at the method.
 */
const body = (value: unknown) =>
  value as Parameters<typeof ContentRenderer>[0]["body"];

export const HEADLINES: Readonly<Record<SlotCheckDto["outcome"], string>> = {
  correct: "That is right.",
  incorrect: "That's a common trap.",
  unattempted: "You asked to see the answer without giving one.",
  indeterminate: "This one is marked when the run is scored.",
};

export function AfterCheck({
  slot,
  check,
  practice,
}: {
  readonly slot: SittableSlot;
  readonly check: SlotCheckDto;
  readonly practice: PracticeLinks;
}): JSX.Element {
  return (
    <section
      aria-label="After checking"
      style={{ padding: TOKENS.spaceMedium }}
    >
      <p role="status">
        <strong>{HEADLINES[check.outcome]}</strong>
      </p>
      <Explanation slot={slot} check={check} practice={practice} />
    </section>
  );
}

function Explanation({
  slot,
  check,
  practice,
}: {
  readonly slot: SittableSlot;
  readonly check: SlotCheckDto;
  readonly practice: PracticeLinks;
}): JSX.Element {
  const remote = useRemote(() => practice.solution(slot.slotId));
  if (remote.status === "loading")
    return <p role="status">Loading the explanation…</p>;
  if (remote.status === "failed")
    return (
      <p role="note">
        We could not load the explanation just now. Open this question again to
        ask again.
      </p>
    );
  if (remote.value === null)
    return <p>There is no worked solution for this question yet.</p>;
  return <Solution solution={remote.value} slot={slot} check={check} />;
}

const chosenOptions = (answer: SlotCheckDto["answer"]): Set<string> =>
  new Set(
    Array.isArray(answer)
      ? answer.map(String)
      : answer === null
        ? []
        : [String(answer)],
  );

function Solution({
  solution,
  slot,
  check,
}: {
  readonly solution: SlotSolutionDto;
  readonly slot: SittableSlot;
  readonly check: SlotCheckDto;
}): JSX.Element {
  const mine = chosenOptions(check.answer);
  const analyses = solution.sections
    .filter((section) => section.kind === "why_wrong")
    .flatMap((section) => section.analyses ?? []);
  const onMyOptions = analyses.filter((analysis) =>
    mine.has(analysis.optionId),
  );
  const onOthers = analyses.filter((analysis) => !mine.has(analysis.optionId));
  const methods = solution.sections.filter(
    (section) => section.kind === "method",
  );
  const alternates = solution.sections.filter(
    (section) => section.kind === "alternate",
  );
  const optionBody = (optionId: string): unknown =>
    slot.item.options?.find((option) => option.optionId === optionId)?.body;
  const folded = onOthers.length > 0 || alternates.length > 0;

  return (
    <div>
      {onMyOptions.length === 0 ? null : (
        <section aria-label="Why the option you chose is tempting">
          <h3>Why the option you chose is tempting</h3>
          {onMyOptions.map((analysis) => (
            <div key={analysis.optionId}>
              <ContentRenderer
                body={body(analysis.explanation)}
                surface="offline"
              />
            </div>
          ))}
        </section>
      )}
      {methods.map((section, index) => (
        <section key={`method-${index}`} aria-label="The method">
          <h3>{section.label ?? "The method"}</h3>
          <Steps steps={section.steps ?? []} />
        </section>
      ))}
      {!folded ? null : (
        <details>
          <summary>Other options and other approaches</summary>
          {onOthers.map((analysis) => (
            <div key={analysis.optionId}>
              <p>
                <strong>Another option:</strong>
              </p>
              {optionBody(analysis.optionId) === undefined ? null : (
                <ContentRenderer
                  body={body(optionBody(analysis.optionId))}
                  surface="offline"
                />
              )}
              <ContentRenderer
                body={body(analysis.explanation)}
                surface="offline"
              />
            </div>
          ))}
          {alternates.map((section, index) => (
            <section key={`alternate-${index}`}>
              <h3>{section.label ?? "Another approach"}</h3>
              {section.applicabilityNote === undefined ? null : (
                <p>{section.applicabilityNote}</p>
              )}
              <Steps steps={section.steps ?? []} />
            </section>
          ))}
        </details>
      )}
    </div>
  );
}

function Steps({
  steps,
}: {
  readonly steps: NonNullable<SlotSolutionDto["sections"][number]["steps"]>;
}): JSX.Element {
  return (
    <ol>
      {[...steps]
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((step) => (
          <li key={step.ordinal}>
            <ContentRenderer body={body(step.body)} surface="offline" />
          </li>
        ))}
    </ol>
  );
}
